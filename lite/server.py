#!/usr/bin/env python3
"""PocketCode Lite: a small phone-first code editor served from this device.

Standard library only, so it starts in a second and needs a few megabytes of memory.
It edits files under one projects folder, runs them (Python, JavaScript, shell, SQL on SQLite),
streams their output to the page, and installs Python packages.

Usage:  python3 server.py [--port 8081] [--root ~/projects]

It listens on 127.0.0.1 only. The editor and its API need a key (a token) that is made once and
kept in a file only you can read (~/.local/state/pocketcode/token); `pocketcode url` prints the
address with the key. Other apps on the phone can reach the port but not run code without the key.
Requests from web pages on other origins (other sites, and your own pages on the preview port)
are refused even with the key.
"""

import argparse
import codecs
import errno
import hashlib
import hmac
import html
import json
import math
import mimetypes
import os
import queue
import re
import secrets
import select
import shlex
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import warnings
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = os.path.dirname(os.path.realpath(__file__))
WEB = os.path.join(HERE, "web")


def installed_version():
    """'<commit> <date>' of this PocketCode: the VERSION file the installer writes next to this
    file, or git when running from the source folder, or "" when neither says."""
    try:
        with open(os.path.join(HERE, "VERSION"), encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        pass
    try:
        found = subprocess.run(["git", "-C", os.path.dirname(HERE), "log", "-1", "--format=%h %cs"],
                               capture_output=True, text=True, timeout=5)
        return found.stdout.strip() if found.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


POCKETCODE_VERSION = installed_version()
IS_TERMUX = "TERMUX_VERSION" in os.environ or os.path.isdir("/data/data/com.termux/files/usr")
if IS_TERMUX and not os.path.isdir(os.environ.get("TMPDIR", "")):
    # Android has no /tmp. Without TMPDIR (possible when the app starts PocketCode), backups,
    # clang and the user's own programs would have nowhere to put temporary files.
    _termux_tmp = os.path.join(os.environ.get("PREFIX") or "/data/data/com.termux/files/usr", "tmp")
    os.makedirs(_termux_tmp, exist_ok=True)
    os.environ["TMPDIR"] = _termux_tmp
    tempfile.tempdir = _termux_tmp
MAX_FILE = 2 * 1024 * 1024  # largest file the editor opens or saves
MAX_UPLOAD = 8 * 1024 * 1024  # largest file imported from the phone
MAX_OUTPUT = 400_000  # characters of output kept per run
MAX_ROWS = 500  # rows shown per SQL result
SQL_SECONDS = 20  # longest a .sql file may run
SKIP_NAMES = {"__pycache__", "node_modules", ".git"}

ROOT = ""
PORT = 8081
PREVIEW_PORT = 8082
STATE_DIR = os.environ.get("POCKETCODE_STATE") or os.path.join(os.path.expanduser("~"), ".local", "state", "pocketcode")

# Added to HTML pages shown from the preview port: the page reloads itself after a save.
RELOAD_SNIPPET = (
    b"\n<script>(function(){var v=null;function wait(){fetch('/__pocketcode/version?seen='+(v===null?'':v))"
    b".then(function(r){return r.json()}).then(function(d){if(v!==null&&d.version!==v){location.reload();return}"
    b"v=d.version;wait()}).catch(function(){setTimeout(wait,3000)})}wait()})();</script>\n"
)


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def safe_path(relative):
    """Absolute path of a path inside the projects folder. Refuses anything outside it."""
    relative = (relative or "").replace("\\", "/").lstrip("/")
    full = os.path.realpath(os.path.join(ROOT, relative))
    if full != ROOT and not full.startswith(ROOT + os.sep):
        raise ApiError("That path is outside the projects folder.", 403)
    return full


def rel(full):
    return os.path.relpath(full, ROOT).replace(os.sep, "/")


# ----------------------------------------------------------------------------- the key

# Everything on 8081 except /healthz, the sign-in page and the page's static files needs the key.
# The key is made once and kept, so open tabs and home-screen icons keep working after a restart.
# The PocketCode app cannot read Termux's files: it makes its own key and registers it by running
# "pocketcode lite --app-token KEY" through Termux, which adds it to APP_TOKENS_FILE.
TOKEN = ""
# Earlier versions kept the key in this cookie. Browsers send cookies for 127.0.0.1 to every port,
# so a cookie could leak the key to another program's server: it is no longer accepted, and any
# answer to a request that still carries it expires it (for all ports at once).
OLD_COOKIE = "pocketcode_token"
# The editor page keeps the key in its own storage (localStorage of http://127.0.0.1:8081, which
# no other port can read) and sends it as the X-PocketCode-Token header.
STORE_KEY_PAGE = (
    "<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer><title>PocketCode</title>"
    "<script>try{localStorage.setItem('pocketcode-key',%s)}catch(e){}"
    "location.replace('/'+location.hash)</script>"
)
TOKEN_SHAPE = re.compile(r"^[A-Za-z0-9_-]{32,128}$")
TICKET_SECONDS = 300   # a download link handed to the phone's browser works this long
_app_tokens = {"stamp": None, "tokens": ()}
_app_tokens_lock = threading.Lock()


def token_path():
    return os.path.join(STATE_DIR, "token")


def app_tokens_path():
    return os.path.join(STATE_DIR, "app-tokens")


def load_token():
    """The key from the token file, made (readable by this user only) when there is none yet."""
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    path = token_path()
    try:
        with open(path, encoding="utf-8") as handle:
            token = handle.read().strip()
        if TOKEN_SHAPE.match(token):
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
            return token
    except OSError:
        pass
    token = secrets.token_urlsafe(32)
    handle, temporary = tempfile.mkstemp(prefix=".token-", dir=STATE_DIR)   # mkstemp: mode 0600
    with os.fdopen(handle, "w") as out:
        out.write(token + "\n")
    os.replace(temporary, path)
    return token


def app_tokens():
    """Keys the PocketCode app registered. Read again whenever the file changes."""
    path = app_tokens_path()
    try:
        stamp = os.stat(path)
        stamp = (stamp.st_mtime_ns, stamp.st_size, stamp.st_ino)
    except OSError:
        return ()
    with _app_tokens_lock:
        if _app_tokens["stamp"] != stamp:
            try:
                with open(path, encoding="utf-8") as handle:
                    found = tuple(line.strip() for line in handle if TOKEN_SHAPE.match(line.strip()))
            except OSError:
                found = ()
            _app_tokens.update(stamp=stamp, tokens=found[-5:])
        return _app_tokens["tokens"]


def token_ok(value):
    if not value or not TOKEN or not TOKEN_SHAPE.match(value):
        return False
    good = hmac.compare_digest(value, TOKEN)
    for other in app_tokens():
        good = hmac.compare_digest(value, other) or good
    return good


def app_proofs(challenge):
    """Lets the app check that the server on 8081 is the real one before it sends its key or shows
    the page its clipboard: only a server that knows the app's key can compute this."""
    return [hmac.new(t.encode(), challenge.encode(), hashlib.sha256).hexdigest() for t in app_tokens()]


def make_ticket(path, now=None):
    expires = int((now or time.time()) + TICKET_SECONDS)
    signature = hmac.new(TOKEN.encode(), ("%s\0%d" % (path, expires)).encode("utf-8", "surrogateescape"), hashlib.sha256).hexdigest()[:32]
    return "%d.%s" % (expires, signature)


def ticket_ok(path, ticket):
    """A download link from /api/ticket: bound to one address, and only for a few minutes."""
    expires, _, signature = (ticket or "").partition(".")
    if not TOKEN or not expires.isdigit() or int(expires) < time.time():
        return False
    good = hmac.new(TOKEN.encode(), ("%s\0%s" % (path, expires)).encode("utf-8", "surrogateescape"), hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(signature, good)


# ----------------------------------------------------------------------------- processes


IDLE_SECONDS = 300   # a run whose output nobody asked for this long is stopped
REAP_EVERY = 15


class WakeLock:
    """Termux's wake lock, held only while something runs, so a long run is not paused when the
    screen goes off, and the phone can sleep when nothing runs. Does nothing where the
    termux-wake-lock command does not exist. One thread runs the commands in order."""

    def __init__(self):
        self.count = 0
        self.lock = threading.Lock()
        self.jobs = None

    def _worker(self):
        while True:
            command = self.jobs.get()
            try:
                subprocess.run([command], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            except (OSError, subprocess.SubprocessError):
                pass

    def change(self, step):
        with self.lock:
            self.count += step
            if not ((step > 0 and self.count == 1) or (step < 0 and self.count == 0)):
                return
            command = which("termux-wake-lock" if step > 0 else "termux-wake-unlock")
            if not command:
                return
            if self.jobs is None:
                self.jobs = queue.Queue()
                threading.Thread(target=self._worker, daemon=True).start()
            self.jobs.put(command)


WAKE = WakeLock()


# git log, git diff, man... would stop at "Press RETURN" in a pager the output panel cannot drive.
NO_PAGER = {"PAGER": "cat", "GIT_PAGER": "cat"}


class Proc:
    """A running command whose output the page reads in pieces."""

    def __init__(self, argv, cwd, title, env=None, terminal=False, idle_limit=True):
        self.title = title
        self.idle_limit = idle_limit
        self.out = ""
        self.dropped = 0
        self.done = False
        self.code = None
        self.cond = threading.Condition()
        self.started = time.time()
        self.last_read = self.started
        self.master = None
        self.io_lock = threading.Lock()
        self.typed = queue.Queue()   # input on its way to the program (None: end of input)
        self.typist = None
        self.drained = threading.Event()
        self.stopped = False   # by Stop, or because nobody watched
        full_env = dict(os.environ)
        full_env.update({"PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "FORCE_COLOR": "0", "NO_COLOR": "1",
                         "TERM": "dumb", "PYTHON_BASIC_REPL": "1", "PYTHON_COLORS": "0"}, **NO_PAGER)
        # A NODE_OPTIONS left over from the old full IDE (or the shell) must not leak into programs.
        full_env.pop("NODE_OPTIONS", None)
        if env:
            full_env.update(env)
        slave = None
        if terminal:
            # A real terminal, like running the program by hand: C programs show their prompts
            # before waiting for input, Node programs can end, and "End input" (Ctrl+D) works.
            try:
                import pty
                import termios

                self.master, slave = pty.openpty()
                attrs = termios.tcgetattr(slave)
                attrs[1] &= ~termios.ONLCR   # keep "\n" as it is
                attrs[3] &= ~termios.ECHO    # the page shows what was typed itself
                termios.tcsetattr(slave, termios.TCSANOW, attrs)
                os.set_blocking(self.master, False)   # see _send
            except Exception:
                if self.master is not None:
                    os.close(self.master)
                self.master, slave = None, None
        try:
            if slave is not None:
                self.popen = subprocess.Popen(argv, cwd=cwd, env=full_env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
            else:
                self.popen = subprocess.Popen(argv, cwd=cwd, env=full_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                              stderr=subprocess.STDOUT, start_new_session=True)
        except OSError:
            if self.master is not None:
                os.close(self.master)
            raise
        finally:
            if slave is not None:
                os.close(slave)
        WAKE.change(+1)
        threading.Thread(target=self._pump, daemon=True).start()
        threading.Thread(target=self._wait, daemon=True).start()

    def _append(self, text):
        with self.cond:
            self.out += text
            extra = len(self.out) - MAX_OUTPUT
            if extra > 0:
                self.out = self.out[extra:]
                self.dropped += extra
            self.cond.notify_all()

    def _pump(self):
        """Copy the program's output into the buffer until it ends."""
        fd = self.master if self.master is not None else self.popen.stdout.fileno()
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        while True:
            try:
                ready = select.select([fd], [], [], 0.5)[0]
                if not ready:
                    if self.done:   # the program is gone, something it started still holds the terminal
                        break
                    continue
                data = os.read(fd, 65536)
            except BlockingIOError:
                continue
            except (OSError, ValueError):   # a terminal reports the program's exit this way
                data = b""
            if not data:
                break
            text = decoder.decode(data)
            if text:
                self._append(text)
        tail = decoder.decode(b"", final=True)
        if tail:
            self._append(tail)
        self.drained.set()
        with self.io_lock:   # after this nothing may write to the terminal: its number gets reused
            master, self.master = self.master, None
            self.closed = True
            if master is not None:
                try:
                    os.close(master)
                except OSError:
                    pass

    closed = False
    eof_text = ""

    def _wait(self):
        """The run is over when the program itself exits, even if a background child it
        started (sleep 100 &, a server that detaches) still holds the output open."""
        code = self.popen.wait()
        self.drained.wait(1.0)
        with self.cond:
            self.code = code
            self.done = True
            self.cond.notify_all()
        WAKE.change(-1)

    def read(self, start, wait):
        """Output from character position `start` on. Waits up to `wait` seconds for news."""
        deadline = time.time() + wait
        self.last_read = time.time()
        with self.cond:
            while not self.done and self.dropped + len(self.out) <= start:
                left = deadline - time.time()
                if left <= 0:
                    break
                self.cond.wait(left)
            begin = max(start - self.dropped, 0)
            self.last_read = time.time()
            return {
                "text": self.out[begin:],
                "next": self.dropped + len(self.out),
                "done": self.done,
                "code": self.code,
                "crash": "" if self.stopped else crash_reason(self.code),
                "seconds": round(time.time() - self.started, 1),
            }

    def write(self, text):
        self._type(text.encode("utf-8", "replace"))

    def end_input(self):
        """Tell the program there is no more input (Ctrl+D)."""
        self._type(None)

    def _type(self, data):
        """Hand input over from a thread of its own: a program that is not reading (yet) must not
        keep the page's request waiting."""
        with self.io_lock:
            if self.done:
                return
            self.typed.put(data)
            if self.typist is None:
                self.typist = threading.Thread(target=self._type_forever, daemon=True)
                self.typist.start()

    def _type_forever(self):
        while not self.done:
            try:
                data = self.typed.get(timeout=1)
            except queue.Empty:
                continue
            try:
                if self.master is not None:
                    self._send(b"\x04" + self.eof_text.encode("utf-8") if data is None else data)
                elif data is None:
                    self.popen.stdin.close()
                else:
                    self.popen.stdin.write(data)
                    self.popen.stdin.flush()
            except (OSError, ValueError):
                pass

    def _send(self, data):
        """Write to the terminal. It holds about 4 KB: wait for the program to read, and give up
        when the program has ended (a plain write would wait forever then)."""
        while data and not self.done:
            with self.io_lock:
                if self.closed or self.master is None:
                    return
                try:
                    data = data[os.write(self.master, data[:4096]):]
                    continue
                except BlockingIOError:
                    pass
            time.sleep(0.05)

    def kill(self):
        if self.done:
            return
        self.stopped = True
        try:
            os.killpg(self.popen.pid, signal.SIGTERM)
        except OSError:
            pass

        def survivors():
            try:
                os.killpg(self.popen.pid, 0)
                return True
            except OSError:
                return False

        def force():
            left = True
            for _ in range(20):
                time.sleep(0.1)
                left = survivors()
                if not left:
                    break
            if left:   # the program, or something it started that ignores SIGTERM
                try:
                    os.killpg(self.popen.pid, signal.SIGKILL)
                except OSError:
                    pass

        threading.Thread(target=force, daemon=True).start()


SIGNALS = {
    signal.SIGSEGV: "It used memory that is not its own (segmentation fault). In C and C++ that is usually an array "
                    "index past the end, a pointer that points nowhere, or scanf without &.",
    signal.SIGBUS: "It used memory that is not its own (bus error): look at pointers and array indexes.",
    signal.SIGFPE: "It divided a whole number by zero.",
    signal.SIGABRT: "It stopped itself (abort): a failed assert, an exception nobody caught, or memory it damaged or freed twice.",
    signal.SIGILL: "It ran into code that makes no sense: in C++ often a function that should return a value and does not.",
    signal.SIGTRAP: "It ran into a trap: in C++ often a function that should return a value and does not.",
    signal.SIGKILL: "The system ended it, probably because the phone ran out of memory.",
}


def crash_reason(code):
    """Why a program ended by a signal ended, or "". A shell would print "Segmentation fault";
    without one the program just stops, which tells a beginner nothing."""
    if code is None or code >= 0:
        return ""
    try:
        return SIGNALS.get(signal.Signals(-code), "")
    except ValueError:
        return ""


PROCS = {}
PROCS_LOCK = threading.Lock()
NEXT_ID = [int(time.time())]   # not 1: a page still asking about a run from before a restart must not get another one
_reaper = []


def reap_forever():
    """Stop runs nobody watches: the page asks for output all the time while it shows a run, so
    a run nobody asked about for IDLE_SECONDS was left behind (a closed tab, a phone in a pocket)."""
    while True:
        time.sleep(REAP_EVERY)
        with PROCS_LOCK:
            idle = [p for p in PROCS.values() if not p.done and p.idle_limit and time.time() - p.last_read > IDLE_SECONDS]
        for proc in idle:
            proc._append("\n[PocketCode stopped this run: nobody looked at its output for %d minutes]\n" % max(1, round(IDLE_SECONDS / 60)))
            proc.kill()


def start_proc(argv, cwd, title, env=None, terminal=False, idle_limit=True):
    try:
        proc = Proc(argv, cwd, title, env, terminal, idle_limit)
    except OSError as error:
        raise ApiError("Could not start %s: %s" % (argv[0], error))
    with PROCS_LOCK:
        if not _reaper:
            _reaper.append(threading.Thread(target=reap_forever, daemon=True))
            _reaper[0].start()
        proc_id = str(NEXT_ID[0])
        NEXT_ID[0] += 1
        PROCS[proc_id] = proc
        # Forget finished runs beyond the last few.
        finished = [k for k, p in PROCS.items() if p.done and k != proc_id]
        for key in finished[:-5]:
            del PROCS[key]
    return proc_id


def running_procs():
    with PROCS_LOCK:
        return [{"id": key, "title": proc.title} for key, proc in PROCS.items() if not proc.done]


def finished_procs():
    with PROCS_LOCK:
        return [{"id": key, "title": proc.title} for key, proc in PROCS.items() if proc.done]


def get_proc(proc_id):
    with PROCS_LOCK:
        proc = PROCS.get(str(proc_id))
    if proc is None:
        raise ApiError("That run no longer exists.", 404)
    return proc


# ----------------------------------------------------------------------------- running files


def which(*names):
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    return None


# Compile into the build cache, then run. "Compiling..." ends in \r, so the program's first line
# (or the compiler's errors) replaces it. sh -c SCRIPT compiler program source arguments...
COMPILE_AND_RUN = ('c=$0; exe=$1; src=$2; shift 2; printf "Compiling %s...\\r" "${src#./}"; '
                   'if "$c" "$src" -o "$exe.tmp" -lm; then mv -f "$exe.tmp" "$exe"; exec "$exe" "$@"; '
                   'else code=$?; rm -f "$exe.tmp"; exit $code; fi')
BUILD_KEEP = 20   # compiled programs kept in the cache


def build_dir():
    """Where compiled C/C++ programs go: the system's temporary folder (Termux sets one), not the
    user's folder. Phone storage (~/storage/shared) cannot run programs, and the cache lets an
    unchanged file run again without compiling, which takes seconds on a phone."""
    folder = os.path.join(tempfile.gettempdir(), "pocketcode-build-%d" % os.getuid())
    os.makedirs(folder, mode=0o700, exist_ok=True)
    return folder


INCLUDE = re.compile(rb'^[ \t]*#[ \t]*include[ \t]*"([^"\r\n]+)"', re.M)


def included_files(full):
    """The user's own files a C or C++ file includes ("util.c", "lib/shapes.h"), and what those
    include in turn."""
    found, todo = [], [full]
    while todo and len(found) < 200:
        current = todo.pop()
        try:
            with open(current, "rb") as handle:
                names = INCLUDE.findall(handle.read(MAX_FILE))
        except OSError:
            continue
        for name in names:
            path = os.path.normpath(os.path.join(os.path.dirname(current), os.fsdecode(name)))
            if path not in found and path != full and os.path.isfile(path):
                found.append(path)
                todo.append(path)
    return sorted(found)


def compiled_program(compiler, full):
    """(path of the cached program, True if it is already built). The key covers the compiler,
    the source, the header files next to it and every file of the user's it includes, so
    changing any of them compiles again."""
    digest = hashlib.sha1(compiler.encode("utf-8", "surrogateescape"))
    with open(full, "rb") as handle:
        digest.update(handle.read())
    folder = os.path.dirname(full)
    try:
        headers = sorted(n for n in os.listdir(folder) if n.lower().endswith((".h", ".hpp", ".hh")))
    except OSError:
        headers = []
    paths = [os.path.join(folder, name) for name in headers]
    for path in paths + [p for p in included_files(full) if p not in paths]:
        try:
            with open(path, "rb") as handle:
                digest.update(os.path.relpath(path, folder).encode("utf-8", "surrogateescape") + b"\0" + handle.read())
        except OSError:
            pass
    cache = build_dir()
    program = os.path.join(cache, digest.hexdigest()[:20])
    if os.path.isfile(program) and os.access(program, os.X_OK):
        try:
            os.utime(program)   # recently used: kept longest
        except OSError:
            pass
        return program, True
    try:
        entries = sorted((os.path.getmtime(os.path.join(cache, n)), n) for n in os.listdir(cache))
        for _, name in entries[:max(0, len(entries) - BUILD_KEEP + 1)]:
            os.remove(os.path.join(cache, name))
    except OSError:
        pass
    return program, False


def split_args(text):
    try:
        return shlex.split(text)
    except ValueError:
        raise ApiError("The arguments have a quote that is never closed.")


def compile_and_run(compiler, full, name, args):
    try:
        program, ready = compiled_program(compiler, full)
    except OSError as error:
        raise ApiError("Could not prepare the compiled program: %s" % error)
    if ready:
        return [program] + args
    return ["sh", "-c", COMPILE_AND_RUN, compiler, program, "./" + name] + args


def runner_for(full, args=()):
    """Command line that runs a file, or an ApiError that says what to install."""
    args = list(args)
    ext = os.path.splitext(full)[1].lower()
    name = os.path.basename(full)
    if ext == ".py":
        return [sys.executable, "-u", "./" + name] + args
    if ext in (".js", ".mjs", ".cjs"):
        node = which("node", "nodejs")
        if not node:
            raise ApiError("Node.js is not installed. " + ("In Termux run: pkg install nodejs-lts" if IS_TERMUX else "Install Node.js first."))
        return [node, "./" + name] + args
    if ext in (".sh", ".bash"):
        return [which("bash", "sh") or "sh", "./" + name] + args
    if ext == ".c":
        compiler = which("clang", "gcc", "cc")
        if not compiler:
            raise ApiError("No C compiler. " + ("In Termux run: pkg install clang" if IS_TERMUX else "Install gcc or clang first."))
        return compile_and_run(compiler, full, name, args)
    if ext in (".cpp", ".cc", ".cxx"):
        compiler = which("clang++", "g++", "c++")
        if not compiler:
            raise ApiError("No C++ compiler. " + ("In Termux run: pkg install clang" if IS_TERMUX else "Install g++ or clang first."))
        return compile_and_run(compiler, full, name, args)
    raise ApiError("PocketCode Lite cannot run %s files. It runs .py, .js, .sh, .c, .cpp, .sql and opens .html in the browser." % (ext or "these"))


def split_sql(text):
    """Split a script into statements. sqlite3 decides where a statement ends, so semicolons
    inside strings, comments and triggers are safe, and several statements may share a line.
    Lines that start with a dot (.tables, .headers on) are returned on their own."""
    statements, current = [], ""
    for line in text.splitlines(keepends=True):
        if line.lstrip().startswith(".") and not strip_sql_comments(current):
            # Comments before it are not a statement either: without this, the dot command and
            # everything up to the next semicolon would count as one.
            statements.append(line.strip())
            current = ""
            continue
        pieces = line.split(";")
        for index, piece in enumerate(pieces):
            current += piece + (";" if index < len(pieces) - 1 else "")
            if index < len(pieces) - 1 and sqlite3.complete_statement(current):
                if current.strip():
                    statements.append(current.strip())
                current = ""
    if current.strip():
        statements.append(current.strip())
    return statements


def strip_sql_comments(statement):
    text = re.sub(r"/\*.*?\*/", " ", statement, flags=re.S)
    lines = [line for line in text.splitlines() if not line.strip().startswith("--")]
    return "\n".join(lines).strip()


def run_sql(full, text):
    """Run a .sql file on the SQLite database next to it (same name, .db)."""
    database = os.path.splitext(full)[0] + ".db"
    results = []
    # Half an emoji or a NUL (part of a selection, a broken file) would stop SQLite's parser.
    text = text.encode("utf-8", "replace").decode("utf-8").replace("\0", " ")
    # Autocommit: each statement is saved at once, and BEGIN / COMMIT / ROLLBACK in the file
    # behave exactly as written.
    try:
        connection = sqlite3.connect(database, timeout=5, isolation_level=None)
    except sqlite3.Error as error:
        raise ApiError("Cannot open the database file %s: %s" % (rel(database), error))
    connection.text_factory = lenient_text
    statements = [(statement, strip_sql_comments(statement)) for statement in split_sql(text)]
    # One transaction around the whole file makes a long list of INSERTs fast on phone storage.
    # A file that manages transactions or settings itself is run exactly as written.
    own = any((bare.split(None, 1) or [""])[0].lower().rstrip(";") in OWN_TRANSACTION for _, bare in statements)
    quiet = 0
    # A query that would run for minutes (a forgotten join condition) is stopped.
    deadline = time.time() + SQL_SECONDS
    connection.set_progress_handler(lambda: 1 if time.time() > deadline else 0, 20000)
    try:
        if not own:
            connection.execute("BEGIN")
        for statement, bare in statements:
            if not bare or bare == ";":
                continue
            if time.time() > deadline:
                results.append({"sql": bare, "error": "Stopped: the file ran longer than %d seconds. What ran before this is saved." % SQL_SECONDS})
                break
            first = bare.split(None, 1)[0].lower() if bare.split() else ""
            if bare.startswith("."):
                results.append({"sql": bare, "error": "Dot commands such as %s only work in the sqlite3 program, not here." % bare.split()[0]})
                continue
            try:
                cursor = connection.execute(statement)
                if cursor.description:
                    rows = cursor.fetchmany(MAX_ROWS + 1)
                    more = len(rows) > MAX_ROWS
                    cursor.close()   # a query with rows left keeps its table locked: DROP TABLE would fail
                    results.append({
                        "sql": bare,
                        "columns": [column[0] for column in cursor.description],
                        "rows": [[grid_cell(cell) for cell in row] for row in rows[:MAX_ROWS]],
                        "more": more,
                    })
                else:
                    message = "OK"
                    if first in ("insert", "update", "delete", "replace") and cursor.rowcount >= 0:
                        message = "OK, %d row%s changed" % (cursor.rowcount, "" if cursor.rowcount == 1 else "s")
                    if len(results) >= 200:
                        quiet += 1   # thousands of "OK" lines would only bury the results
                    else:
                        results.append({"sql": bare, "message": message})
            except (sqlite3.Error, sqlite3.Warning) as error:
                message = str(error)
                if time.time() > deadline:
                    message = "Stopped: the statement ran longer than %d seconds." % SQL_SECONDS
                results.append({"sql": bare, "error": message})
                break  # like the sqlite3 program with -bail: later statements would only add noise
        if not own:
            lost, at = "", ""
            if not connection.in_transaction:
                # SQLite itself undid everything (a full disk, an OR ROLLBACK).
                lost = results[-1].get("error", "") if results else ""
                if lost:
                    at = results.pop()["sql"]
            else:
                connection.set_progress_handler(None, 0)
                try:
                    connection.commit()    # everything that ran, as when each statement saved itself
                except sqlite3.Error as error:
                    lost = "another program is using the database. Stop it and run this again." if "locked" in str(error) else str(error)
            if lost:
                # The "OK" of each statement is not true any more: only say what happened.
                results = [r for r in results if "message" not in r]
                quiet = 0
                results.append({"sql": at, "error": "Nothing was saved: " + lost})
        elif connection.in_transaction:
            results.append({"sql": "", "error": "Nothing after BEGIN was saved: the transaction was never finished. "
                                               "End it with COMMIT; (or ROLLBACK; to undo it on purpose)."})
    finally:
        connection.close()   # rolls back a BEGIN the file never finished
    if quiet:
        results.append({"sql": "", "message": "%d more statement%s ran OK (not listed)" % (quiet, "" if quiet == 1 else "s")})
    return {"database": rel(database), "results": results}


# ----------------------------------------------------------------------------- Pocket Labs

# Activities from the PocketLearn site. A link (pocketcode://lab/<id> in the app, or #lab=<id> on
# the editor page) carries only the id. The lab itself is always downloaded from this one address,
# never from the link, so another web page can at most open a real lab, not plant its own code.
LEARN_URL = os.environ.get("POCKETCODE_LEARN_URL", "https://pocketlearn.vercel.app").rstrip("/")
LAB_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
LAB_FILE = re.compile(r"^[A-Za-z0-9_-]{1,40}\.(py|js|c|cpp|sh|sql|html|css)$")
LAB_FOLDER = "labs"
LAB_SECONDS = 10      # longest one test may run
LAB_MAX_BYTES = 256 * 1024
LAB_MAX_OUTPUT = 1024 * 1024   # output read per test
LAB_MAX_STDERR = 64 * 1024     # error output kept per test (the rest is read and dropped)
LAB_MAX_PATTERN = 500          # longest "contains" pattern: a long one can make a regex very slow
LAB_MAX_QUERY = 5000


def lab_folder(lab_id):
    if not isinstance(lab_id, str) or not LAB_ID.match(lab_id):
        raise ApiError("That is not a Pocket Lab.")
    return safe_path(LAB_FOLDER + "/" + lab_id)


def valid_lab(data, lab_id):
    """The lab as downloaded, or an ApiError. Only the fields the editor uses are kept."""
    if not isinstance(data, dict) or data.get("id") != lab_id:
        raise ApiError("PocketLearn sent something that is not this lab.")
    name = data.get("file")
    if not isinstance(name, str) or not LAB_FILE.match(name):
        raise ApiError("PocketLearn sent a lab with a file name PocketCode does not accept.")
    tests = data.get("tests")
    if not isinstance(tests, list) or not tests or len(tests) > 30:
        raise ApiError("PocketLearn sent a lab without tests.")
    clean = []
    for test in tests:
        if not isinstance(test, dict) or not isinstance(test.get("name"), str):
            raise ApiError("PocketLearn sent a test PocketCode does not understand.")
        if isinstance(test.get("stdout"), str):
            args = test.get("args") or []
            if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
                raise ApiError("PocketLearn sent a test PocketCode does not understand.")
            clean.append({"name": test["name"], "stdin": str(test.get("stdin") or ""), "args": args, "stdout": test["stdout"]})
        elif isinstance(test.get("query"), str) and isinstance(test.get("rows"), list):
            rows = test["rows"]
            if len(test["query"]) > LAB_MAX_QUERY or not all(isinstance(row, list) for row in rows) or \
                    not all(cell is None or isinstance(cell, (str, int, float)) for row in rows for cell in row):
                raise ApiError("PocketLearn sent a test PocketCode does not understand.")
            clean.append({"name": test["name"], "query": test["query"], "rows": rows})
        elif isinstance(test.get("contains"), str):
            if len(test["contains"]) > LAB_MAX_PATTERN:
                raise ApiError("PocketLearn sent a test PocketCode does not understand.")
            try:
                re.compile(test["contains"])
            except re.error:
                raise ApiError("PocketLearn sent a test PocketCode does not understand.")
            clean.append({"name": test["name"], "contains": test["contains"], "hint": str(test.get("hint") or "")})
        else:
            raise ApiError("PocketLearn sent a test PocketCode does not understand.")
    brief = data.get("brief") if isinstance(data.get("brief"), list) else []
    return {
        "id": lab_id,
        "title": str(data.get("title") or lab_id),
        "course": str(data.get("course") or ""),
        "file": name,
        "starter": str(data.get("starter") or ""),
        "brief": [b for b in brief if isinstance(b, dict) and isinstance(b.get("text"), str) and b.get("type") in ("p", "code", "tip")],
        "hints": [h for h in (data.get("hints") or []) if isinstance(h, str)],
        "tests": clean,
    }


def download_lab(lab_id):
    import urllib.error
    import urllib.request

    address = "%s/api/labs/%s" % (LEARN_URL, lab_id)
    request = urllib.request.Request(address, headers={"Accept": "application/json", "User-Agent": "PocketCode"})
    try:
        with urllib.request.urlopen(request, timeout=15) as answer:
            raw = answer.read(LAB_MAX_BYTES + 1)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise ApiError("PocketLearn has no lab called %s. Update PocketCode, or open the lab again from the site." % lab_id, 404)
        raise ApiError("PocketLearn answered with error %d. Try again in a minute." % error.code, 502)
    except (urllib.error.URLError, OSError) as error:
        raise ApiError("Could not reach PocketLearn to download the lab (%s). Check the phone is online." %
                       getattr(error, "reason", error), 502)
    if len(raw) > LAB_MAX_BYTES:
        raise ApiError("PocketLearn sent a lab that is too large.", 502)
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError:
        raise ApiError("PocketLearn sent something that is not a lab.", 502)


def open_lab(lab_id):
    """Download the lab, keep a copy next to its file and create the starter file once.
    An existing file is never overwritten: opening the lab again keeps the user's work."""
    folder = lab_folder(lab_id)
    saved = os.path.join(folder, ".lab.json")
    try:
        lab = valid_lab(download_lab(lab_id), lab_id)
    except ApiError:
        if not os.path.isfile(saved):
            raise
        lab = read_lab(lab_id)   # offline: the copy from last time still works
    replace_file(saved, json.dumps(lab).encode("utf-8"))
    full = os.path.join(folder, lab["file"])
    created = not os.path.exists(full)
    if created:
        replace_file(full, lab["starter"].encode("utf-8", "replace"))
    return {"lab": public_lab(lab), "path": rel(full), "created": created}


def reset_lab(lab_id):
    """Start a lab over: the file as it is now is kept as <file>.bak, the starter replaces it."""
    lab = read_lab(lab_id)
    relative = "%s/%s/%s" % (LAB_FOLDER, lab_id, lab["file"])
    full = safe_path(relative)
    backup = ""
    if os.path.isfile(full):
        with open(full, "rb") as handle:
            unchanged = handle.read() == lab["starter"].encode("utf-8")
        if not unchanged:   # starting over twice must not replace the backup with the starter
            shutil.copy2(full, full + ".bak")
            backup = rel(full + ".bak")
    saved = write_file(relative, lab["starter"])
    return {"path": saved["path"], "stamp": saved["stamp"], "backup": backup,
            "text": lab["starter"].replace("\r\n", "\n").replace("\r", "\n")}


def read_lab(lab_id):
    saved = os.path.join(lab_folder(lab_id), ".lab.json")
    try:
        with open(saved, encoding="utf-8") as handle:
            return valid_lab(json.load(handle), lab_id)
    except (OSError, ValueError):
        raise ApiError("This lab is not on the phone yet. Open it from PocketLearn first.", 404)


def public_lab(lab):
    shown = dict(lab)
    shown.pop("starter", None)
    shown["url"] = "%s/labs/%s" % (LEARN_URL, lab["id"])
    return shown


def output_lines(text):
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    lines = [line.rstrip() for line in lines]
    while lines and not lines[-1]:
        lines.pop()
    return lines


def lab_command(full):
    """The command that runs a lab file without anything extra in its output (no "Compiling...")."""
    ext = os.path.splitext(full)[1].lower()
    if ext not in (".c", ".cpp"):
        return runner_for(full)
    compiler = which("clang", "gcc", "cc") if ext == ".c" else which("clang++", "g++", "c++")
    if not compiler:
        runner_for(full)  # raises the "install clang" message
    program, ready = compiled_program(compiler, full)
    if not ready:
        build = subprocess.run([compiler, full, "-o", program + ".tmp", "-lm"], capture_output=True, text=True,
                               errors="replace", timeout=120)
        if build.returncode != 0:
            raise ApiError("It does not compile yet:\n" + (build.stderr or build.stdout).strip()[:4000])
        os.replace(program + ".tmp", program)
    return [program]


def _feed(pipe, data):
    """Write a test's input from its own thread: a program that never reads it must not block
    the check (the pipe holds only 64 KB). Killing the program ends the write."""
    try:
        pipe.write(data)
    except (OSError, ValueError):
        pass   # the program ended or closed its input without reading it all
    finally:
        try:
            pipe.close()
        except (OSError, ValueError):
            pass


def run_lab_test(command, cwd, test, stop=None):
    """Run one test. "ended" says why it stopped early: "timeout", "stopped" or ""."""
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1", NO_COLOR="1", TERM="dumb", **NO_PAGER)
    env.pop("NODE_OPTIONS", None)
    proc = subprocess.Popen(command + test["args"], cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, start_new_session=True)
    threading.Thread(target=_feed, args=(proc.stdin, test["stdin"].encode("utf-8")), daemon=True).start()
    # Read at most LAB_MAX_OUTPUT bytes: a loop that prints forever must not fill a small phone's memory.
    out, err, problem, ended = bytearray(), bytearray(), "", ""
    streams = {proc.stdout.fileno(): out, proc.stderr.fileno(): err}
    deadline = time.time() + LAB_SECONDS
    while streams:
        if stop is not None and stop.is_set():
            problem, ended = "Stopped.", "stopped"
            break
        left = deadline - time.time()
        if left <= 0:
            problem, ended = "Still running after %d seconds. Is there a loop that never ends, or an input() too many?" % LAB_SECONDS, "timeout"
            break
        for fd in select.select(list(streams), [], [], min(left, 0.25))[0]:
            chunk = os.read(fd, 65536)
            if not chunk:
                del streams[fd]
                continue
            target = streams[fd]
            if target is err:
                err += chunk[:max(0, LAB_MAX_STDERR - len(err))]
            else:
                out += chunk
        if len(out) > LAB_MAX_OUTPUT:
            problem = "The program printed far more than expected. Is there a loop that never ends?"
            break
    if problem:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
    proc.stdout.close()
    proc.stderr.close()
    try:
        code = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:   # it closed its output and kept running
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        code = proc.wait()
    stderr = err.decode("utf-8", "replace")
    text = out.decode("utf-8", "replace")
    if problem:
        return {"pass": False, "got": text[:2000], "note": problem, "ended": ended}
    passed = output_lines(text) == output_lines(test["stdout"])
    note = ""
    if code != 0:
        passed = False
        note = stderr.strip()[-1500:]
        reason = crash_reason(code)
        if reason:
            note = (note + "\n" if note else "") + "The program crashed. " + reason
        note = note or "The program ended with error code %d." % code
    return {"pass": passed, "got": text[:20000], "note": note, "ended": ""}


def lab_sql_authorizer(action, first, second, database, trigger):
    """SQL lab tests run on a database in memory and must stay there: no ATTACH (which also
    covers VACUUM INTO, a copy written to a file) and no load_extension()."""
    if action == sqlite3.SQLITE_ATTACH:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (second or "").lower() == "load_extension":
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


SQL_TOO_LONG = "Still running after %d seconds. Does a WITH RECURSIVE have a WHERE that ends it? Does every JOIN have its ON?"


def sql_lab_test(text, test, stop=None):
    """Run the file and the test's query. "ended" is as in run_lab_test."""
    connection = sqlite3.connect(":memory:", isolation_level=None)
    connection.set_authorizer(lab_sql_authorizer)
    deadline = time.time() + LAB_SECONDS

    def ended():
        if stop is not None and stop.is_set():
            return "stopped"
        return "timeout" if time.time() > deadline else ""

    connection.set_progress_handler(lambda: 1 if ended() else 0, 20000)
    try:
        for statement in split_sql(text):
            bare = strip_sql_comments(statement)
            if bare and not bare.startswith("."):
                connection.execute(statement)
        rows = [[cell_text(cell) for cell in row] for row in connection.execute(test["query"]).fetchmany(200)]
    except sqlite3.Error as error:
        why = ended() if "interrupted" in str(error) else ""
        note = {"stopped": "Stopped.", "timeout": SQL_TOO_LONG % LAB_SECONDS}.get(why, "SQLite error: %s" % error)
        return {"pass": False, "got": "", "note": note, "ended": why}
    finally:
        connection.close()
    expected = [[cell_text(cell) for cell in row] for row in test["rows"]]
    got = "\n".join(" | ".join("NULL" if c is None else str(c) for c in row) for row in rows)
    return {"pass": rows == expected, "got": got, "note": "", "ended": ""}


def check_lab(lab_id, stop=None):
    """Run every test of a lab on its file. After a test that ran too long (or a Stop), the
    remaining tests are not run: each would most likely take just as long."""
    lab = read_lab(lab_id)
    full = os.path.join(lab_folder(lab_id), lab["file"])
    if not os.path.isfile(full):
        raise ApiError("The lab's file %s is gone. Open the lab again from PocketLearn to get a fresh copy." % lab["file"], 404)
    with open(full, encoding="utf-8-sig", errors="replace") as handle:
        text = handle.read()
    command = None
    results = []
    skip = ""
    for test in lab["tests"]:
        if skip:
            result = {"pass": False, "got": "", "note": skip, "skipped": True}
        elif "contains" in test:
            ok = re.search(test["contains"], text, re.I | re.S) is not None
            result = {"pass": ok, "got": "", "note": "" if ok else test["hint"]}
        elif "query" in test:
            result = sql_lab_test(text, test, stop)
        else:
            if command is None:
                command = lab_command(full)
            result = run_lab_test(command, os.path.dirname(full), test, stop)
        ended = result.pop("ended", "")
        if ended == "timeout":
            skip = "Not run: the test before it ran too long."
        elif ended == "stopped":
            skip = "Not run: the check was stopped."
        shown = {"name": test["name"]}
        if "stdout" in test:
            shown.update({"stdin": test["stdin"], "args": test["args"], "expected": test["stdout"]})
        if "rows" in test:
            shown["expected"] = "\n".join(" | ".join("NULL" if c is None else str(c) for c in row) for row in test["rows"])
        shown.update(result)
        results.append(shown)
    passed = sum(1 for r in results if r["pass"])
    return {"id": lab_id, "title": lab["title"], "passed": passed, "total": len(results), "results": results,
            "url": "%s/labs/%s" % (LEARN_URL, lab_id), "stopped": bool(stop is not None and stop.is_set())}


class LabJob:
    """A Check running in the background, so the page can show it and stop it."""

    def __init__(self, lab_id):
        self.stop = threading.Event()
        self.finished = threading.Event()
        self.answer = None
        threading.Thread(target=self._run, args=(lab_id,), daemon=True).start()

    def _run(self, lab_id):
        try:
            self.answer = {"done": True, "result": check_lab(lab_id, self.stop)}
        except ApiError as error:
            self.answer = {"done": True, "error": str(error), "status": error.status}
        except Exception as error:   # never leave the page waiting
            self.answer = {"done": True, "error": "Internal error: %s" % error, "status": 500}
        self.finished.set()

    def wait(self, seconds):
        self.finished.wait(seconds)
        return self.answer or {"done": False}


LAB_JOBS = {}
LAB_JOBS_LOCK = threading.Lock()


def start_lab_job(lab_id):
    lab_folder(lab_id)   # a bad id is refused now, not in the background
    with LAB_JOBS_LOCK:
        key = secrets.token_hex(8)
        LAB_JOBS[key] = LabJob(lab_id)
        for old in [k for k, job in LAB_JOBS.items() if job.finished.is_set()][:-5]:
            del LAB_JOBS[old]
    return key


def get_lab_job(key):
    with LAB_JOBS_LOCK:
        job = LAB_JOBS.get(str(key))
    if job is None:
        raise ApiError("That check no longer exists.", 404)
    return job


OWN_TRANSACTION = {"begin", "commit", "end", "rollback", "savepoint", "release", "pragma", "vacuum", "attach", "detach"}
MAX_CELL = 2000


def lenient_text(data):
    return data.decode("utf-8", "replace")


def cell_text(value):
    if value is None:
        return None
    if isinstance(value, bytes):
        return "<%d bytes>" % len(value)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)   # Infinity and NaN are not valid JSON numbers
    if isinstance(value, int):
        # Past 2**53 the page's numbers lose digits: send those as text.
        return value if abs(value) <= 9007199254740991 else str(value)
    if isinstance(value, float):
        return value
    text = str(value)
    if len(text) > MAX_CELL:
        text = text[:MAX_CELL] + " … (%d characters in all)" % len(text)
    return text


def grid_cell(value):
    """A cell for the page's tables. 2.0 must not become 2 there (JavaScript has one kind of
    number): the difference between 4 / 2 and 4 / 2.0 is something people come here to learn."""
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e15:
        return {"number": "%.1f" % value}
    return cell_text(value)


def quote_name(name):
    return '"' + name.replace('"', '""') + '"'


def browse_db(relative, table):
    """Tables of a SQLite file, or the first rows of one table. Opens the file read-only."""
    full = safe_path(relative)
    if not os.path.isfile(full):
        raise ApiError("No such file.", 404)
    try:
        connection = sqlite3.connect("file:" + quote(full) + "?mode=ro", uri=True, timeout=5)
    except sqlite3.Error as error:
        raise ApiError("Cannot open that database: %s" % error)
    connection.text_factory = lenient_text
    try:
        names = [row[0] for row in connection.execute(
            "select name from sqlite_master where type in ('table','view') and name not like 'sqlite_%' order by name")]
        if not table:
            tables = []
            for name in names:
                try:
                    count = connection.execute("select count(*) from " + quote_name(name)).fetchone()[0]
                except sqlite3.Error:
                    count = None
                tables.append({"name": name, "rows": count})
            return {"path": rel(full), "tables": tables}
        if table not in names:
            raise ApiError("No such table.", 404)
        cursor = connection.execute("select * from " + quote_name(table))
        rows = cursor.fetchmany(MAX_ROWS + 1)
        columns = [{"name": c[1], "type": c[2], "pk": bool(c[5])} for c in connection.execute("pragma table_info(" + quote_name(table) + ")")]
        return {
            "path": rel(full),
            "table": table,
            "columns": [column[0] for column in cursor.description],
            "schema": columns,
            "rows": [[grid_cell(cell) for cell in row] for row in rows[:MAX_ROWS]],
            "more": len(rows) > MAX_ROWS,
        }
    except sqlite3.DatabaseError as error:
        message = str(error)
        if "locked" in message or "busy" in message:
            raise ApiError("The database is in use by a running program. Try again when it has finished.")
        if "not a database" in message or "malformed" in message:
            raise ApiError("That is not a SQLite database, or it is damaged: %s" % message)
        raise ApiError("Cannot read this: %s" % message)
    finally:
        connection.close()


def check_syntax(relative, text):
    """Quick syntax check while typing. Python and JSON only: both need nothing installed."""
    ext = os.path.splitext(relative)[1].lower()
    if ext == ".py":
        try:
            compile(text, os.path.basename(relative) or "file.py", "exec", dont_inherit=True)
        except SyntaxError as error:
            return {"errors": [{"line": error.lineno or 1, "column": error.offset or 1, "message": error.msg or "invalid syntax"}]}
        except (ValueError, RecursionError, MemoryError) as error:
            return {"errors": [{"line": 1, "column": 1, "message": str(error)}]}
    elif ext == ".json" and text.strip():
        try:
            json.loads(text.lstrip("\ufeff"))
        except ValueError as error:
            return {"errors": [{"line": getattr(error, "lineno", 1), "column": getattr(error, "colno", 1), "message": getattr(error, "msg", str(error))}]}
    return {"errors": []}


def console(kind, command, relative):
    """An interactive Python prompt, or one shell command, in a project folder."""
    cwd = safe_path(relative)
    if not os.path.isdir(cwd):
        raise ApiError("That folder no longer exists. Open the files drawer and pick a folder.")
    if kind == "python":
        key = start_proc([sys.executable, "-u", "-i", "-q"], cwd, "Python console", terminal=True)
        get_proc(key).eof_text = "exit()\n"   # some Python builds ignore Ctrl+D at their prompt
        return key
    command = command.strip()
    if not command:
        raise ApiError("Type a command.")
    return start_proc([which("bash", "sh") or "sh", "-c", command], cwd, command, terminal=True)


def upload(relative, encoded):
    import base64
    import binascii

    check_new_name(relative)
    full = safe_path(relative)
    stem, ext = os.path.splitext(full)
    number = 1
    while os.path.lexists(full):   # never replace a file that is already there
        full = "%s (%d)%s" % (stem, number, ext)
        number += 1
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ApiError("Bad upload.")
    replace_file(full, data)
    return {"path": rel(full)}


# ----------------------------------------------------------------------------- packages

PACKAGE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}(\[[A-Za-z0-9,._-]+\])?((==|>=|<=|~=)[A-Za-z0-9.*]+)?$")


def pip_command(*arguments):
    return [sys.executable, "-m", "pip", "--disable-pip-version-check"] + list(arguments)


def termux_package_for(name):
    """Termux ships some compiled Python packages (numpy, pandas...) itself; pip cannot build them on a phone."""
    if not IS_TERMUX or not which("apt-cache"):
        return None
    if re.search(r"[=<>~]", name):
        return None   # a specific version was asked for: only pip can do that
    base = re.split(r"[\[=<>~]", name)[0].lower()
    for candidate in ("python-" + base, base if base in ("matplotlib",) else None):
        if not candidate:
            continue
        try:
            found = subprocess.run(["apt-cache", "show", candidate], capture_output=True, timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            return None
        if found.returncode == 0 and found.stdout.strip():
            return candidate
    return None


def install_package(name):
    if not PACKAGE_NAME.match(name):
        raise ApiError("That does not look like a package name.")
    termux_name = termux_package_for(name)
    if termux_name:
        return start_proc(["pkg", "install", "-y", termux_name], ROOT, "pkg install " + termux_name, idle_limit=False)
    arguments = ["install", name]
    if not IS_TERMUX and not in_virtualenv() and externally_managed():
        arguments.insert(1, "--break-system-packages")
        arguments.insert(1, "--user")
    return start_proc(pip_command(*arguments), ROOT, "pip install " + name, idle_limit=False)


def uninstall_package(name):
    if not PACKAGE_NAME.match(name):
        raise ApiError("That does not look like a package name.")
    base = re.split(r"[\[=<>~]", name)[0].lower()
    if IS_TERMUX and which("dpkg"):
        # Installed through Termux (numpy, pandas...): remove it the same way, or Termux
        # still believes it is there and refuses to install it again.
        try:
            known = subprocess.run(["dpkg", "-s", "python-" + base], capture_output=True, timeout=20)
            if known.returncode == 0 and b"install ok installed" in known.stdout:
                return start_proc(["pkg", "uninstall", "-y", "python-" + base], ROOT, "pkg uninstall python-" + base, idle_limit=False)
        except (OSError, subprocess.TimeoutExpired):
            pass
    arguments = ["uninstall", "-y", name]
    if not IS_TERMUX and not in_virtualenv() and externally_managed():
        arguments.insert(1, "--break-system-packages")
    return start_proc(pip_command(*arguments), ROOT, "pip uninstall " + name, idle_limit=False)


def in_virtualenv():
    return sys.prefix != getattr(sys, "base_prefix", sys.prefix)


def externally_managed():
    import sysconfig

    return os.path.exists(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED"))


def list_packages():
    try:
        done = subprocess.run(pip_command("list", "--format=json"), capture_output=True, timeout=60)
        if done.returncode != 0:
            raise ValueError("pip failed")
        packages = json.loads(done.stdout.decode("utf-8", "replace") or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise ApiError("pip is not working. " + ("In Termux run: pkg install python-pip" if IS_TERMUX else "Install python3-pip first."))
    return [{"name": p.get("name", ""), "version": p.get("version", "")} for p in packages]


# ----------------------------------------------------------------------------- completion


COMPLETE_LOCK = threading.Lock()


def complete(path, text, line, column):
    """Python completions from jedi, when it is installed. Otherwise the page falls back to words in the file."""
    try:
        import jedi  # type: ignore
    except Exception:
        return {"available": False, "items": []}
    # One at a time: on a slow phone a second request would only queue up behind the first.
    if not COMPLETE_LOCK.acquire(blocking=False):
        return {"available": True, "items": [], "busy": True}
    try:
        script = jedi.Script(code=text, path=safe_path(path) if path else None)
        found = script.complete(line, column)
        items = []
        for item in found[:60]:
            if item.name.startswith("__") and not text.splitlines()[line - 1][:column].rstrip().endswith("_"):
                continue
            items.append({"text": item.name, "kind": item.type, "tail": item.complete or ""})
        return {"available": True, "items": items}
    except Exception:
        return {"available": True, "items": []}
    finally:
        COMPLETE_LOCK.release()


# ----------------------------------------------------------------------------- files

# Counts saves, so an open preview page can reload itself when a file changes.
VERSION = [0]
VERSION_CHANGED = threading.Condition()


def bump_version():
    with VERSION_CHANGED:
        VERSION[0] += 1
        VERSION_CHANGED.notify_all()


def wait_version(seen, seconds):
    deadline = time.time() + seconds
    with VERSION_CHANGED:
        while VERSION[0] == seen:
            left = deadline - time.time()
            if left <= 0:
                break
            VERSION_CHANGED.wait(left)
        return VERSION[0]


def format_json(text):
    """Re-indent JSON without changing what it says: numbers keep their digits, and a file
    with a repeated key is refused instead of silently losing one."""
    mark = "\x00number:"

    def pairs(items):
        keys = [key for key, _ in items]
        if len(set(keys)) != len(keys):
            repeated = next(key for key in keys if keys.count(key) > 1)
            raise ApiError("The key \"%s\" appears twice in one object. Fix that first; formatting would drop one." % repeated)
        return dict(items)

    def constant(name):
        raise ApiError("%s is not valid JSON." % name)

    bom = "\ufeff" if text.startswith("\ufeff") else ""
    try:
        data = json.loads(text.lstrip("\ufeff"), parse_float=lambda digits: mark + digits, object_pairs_hook=pairs, parse_constant=constant)
    except ValueError as error:
        raise ApiError("Not valid JSON: %s" % error)
    out = json.dumps(data, indent=2, ensure_ascii=False)
    out = re.sub(r'"\\u0000number:([-+0-9.eE]+)"', r"\1", out)
    return bom + out + "\n"


def format_file(relative, text):
    """Tidy a file: JSON with the standard library, Python with black when it is installed."""
    ext = os.path.splitext(relative)[1].lower()
    if ext == ".json":
        return {"text": format_json(text)}
    if ext == ".py":
        try:
            done = subprocess.run([sys.executable, "-m", "black", "-q", "-"], input=text.encode("utf-8"), capture_output=True, timeout=60,
                                  cwd=HERE)   # not where the server was started: a random.py there would be imported
        except (OSError, subprocess.TimeoutExpired):
            raise ApiError("Formatting took too long.")
        errors = done.stderr.decode("utf-8", "replace")
        if "No module named" in errors:
            raise ApiError("Install the package 'black' first (menu, Python packages).")
        if done.returncode != 0:
            raise ApiError("Cannot format: " + (errors.strip().splitlines() or ["the file has a syntax error"])[-1][:200])
        return {"text": done.stdout.decode("utf-8", "replace")}
    raise ApiError("Formatting works for .py and .json files.")



def list_dir(relative):
    full = safe_path(relative)
    if not os.path.isdir(full):
        raise ApiError("No such folder.", 404)
    entries = []
    for name in os.listdir(full):
        if name == "__pycache__" or is_scratch(name):
            continue
        path = os.path.join(full, name)
        is_dir = os.path.isdir(path)
        try:
            size = 0 if is_dir else os.path.getsize(path)
        except OSError:
            size = 0
        entries.append({"name": name, "dir": is_dir, "size": size})
    entries.sort(key=lambda e: (not e["dir"], e["name"].lower()))
    return {"path": "" if full == ROOT else rel(full), "entries": entries}


def is_scratch(name):
    return name == ".a.out" or (name.startswith(".pocketcode-") and name.endswith(".tmp"))


def project_files(top, everything=False):
    """Every file under a folder. Search skips caches and hidden folders; a backup
    (everything=True) keeps hidden folders such as .git and also yields empty folders."""
    skip = {"__pycache__", "node_modules"} if everything else SKIP_NAMES
    for folder, names, files in os.walk(top):
        names[:] = sorted(n for n in names if n not in skip and (everything or not n.startswith(".")))
        if everything and not names and not files and folder != top:
            yield folder
        for name in sorted(files):
            if not is_scratch(name):
                yield os.path.join(folder, name)


MAX_HITS = 200


def search(needle):
    """Find text in all project files (case does not matter)."""
    needle = needle.strip().lower()
    if not needle:
        raise ApiError("Type something to search for.")
    hits, names, more, started = [], [], False, time.time()
    for full in project_files(ROOT):
        if needle in rel(full).lower() and len(names) < 30:
            names.append(rel(full))
        if more or time.time() - started > 8:
            more = True
            break
        try:
            if not os.path.isfile(full) or os.path.getsize(full) > MAX_FILE or not is_inside(full):
                continue
            with open(full, "rb") as handle:
                data = handle.read()
            if b"\0" in data[:4096]:
                continue
            text = data.decode("utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if needle not in text.lower():
            continue
        for number, line in enumerate(text.split("\n"), 1):   # the same lines as the editor shows
            if needle in line.lower():
                if len(hits) >= MAX_HITS:
                    more = True
                    break
                hits.append({"path": rel(full), "line": number, "text": line.strip()[:160]})
    return {"hits": hits, "files": names, "more": more}


MAX_ZIP = 200 * 1024 * 1024
DISK_FULL = (errno.ENOSPC, errno.EDQUOT, errno.EFBIG)


def close_quietly(handle):
    try:
        handle.close()
    except OSError:
        pass   # what was still to be written did not fit either


def make_zip(relative):
    """A zip of a folder, written to a temporary file. Returns (open file, size, name)."""
    top = safe_path(relative)
    if not os.path.isdir(top):
        raise ApiError("No such folder.", 404)
    out = tempfile.TemporaryFile()
    total = 0
    try:
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as archive:
            for full in project_files(top, everything=True):
                # A name that is not valid UTF-8 is stored with "?" marks instead of failing.
                inside = os.fsencode(os.path.relpath(full, top)).decode("utf-8", "replace")
                if os.path.isdir(full):
                    if not os.path.islink(full):
                        archive.writestr(inside + "/", b"")
                    continue
                if not os.path.isfile(full) or not is_inside(full):
                    continue
                try:
                    total += os.path.getsize(full)
                    if total > MAX_ZIP:
                        raise ApiError("This folder is larger than 200 MB. Download its subfolders one at a time.")
                    archive.write(full, inside)
                except OSError as error:
                    if error.errno in DISK_FULL:
                        raise
                    continue   # unreadable: leave it out, keep the rest
    except OSError as error:
        close_quietly(out)
        raise ApiError("There is not enough free space on the phone to make the zip." if error.errno in DISK_FULL
                       else "Could not make the zip: %s" % (error.strerror or error))
    except BaseException:
        out.close()
        raise
    size = out.tell()
    out.seek(0)
    return out, size, (os.path.basename(top) or "projects") + ".zip"


def is_inside(full):
    real = os.path.realpath(full)
    return real == ROOT or real.startswith(ROOT + os.sep)


def read_file(relative):
    full = safe_path(relative)
    if not os.path.isfile(full):
        if "\ufffd" in relative:
            raise ApiError("This name has characters that are not valid text. Rename it first.", 404)
        raise ApiError("No such file.", 404)
    if os.path.getsize(full) > MAX_FILE:
        raise ApiError("That file is too large to edit here (over 2 MB).")
    with open(full, "rb") as handle:
        data = handle.read()
    if b"\0" in data[:8000]:
        raise ApiError("That is not a text file.")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        # Editing would silently damage every character that is not UTF-8.
        raise ApiError("That file is not UTF-8 text, so it cannot be edited here without damaging it.")
    # A save writes one kind of line ending: the one most lines have. (One stray "\r\n" in a
    # shell script must not turn every line into a Windows line, which breaks the script.)
    crlf = text.count("\r\n") * 2 > text.count("\n")
    # The editor counts a lone "\r" as a line break too, so give it the text it would make of it.
    return {"path": rel(full), "text": text.replace("\r\n", "\n").replace("\r", "\n"), "crlf": crlf, "stamp": content_stamp(data)}


def content_stamp(data):
    """Names the exact bytes of a file. The page sends it back with a save, so the server can
    tell whether the file is still what that page loaded. A program that rewrites a file
    with the same content does not count as a change."""
    return hashlib.sha1(data).hexdigest()[:20]


WRITE_LOCK = threading.Lock()


def replace_file(full, data):
    """Put data in a file in one step: whatever goes wrong half-way (a full disk, the phone
    switching off), the file is either the old one or the new one, never an empty or cut one."""
    folder = os.path.dirname(full)
    os.makedirs(folder, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=".pocketcode-", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(data)
            out.flush()
            try:
                os.fsync(out.fileno())
            except OSError as error:
                if error.errno in DISK_FULL + (errno.EIO,):
                    raise
                # some kinds of shared storage cannot do this
        try:
            shutil.copymode(full, temporary)   # an executable script stays executable
        except OSError:
            try:
                os.chmod(temporary, 0o644)
            except OSError:
                pass   # shared phone storage has no file modes
        os.replace(temporary, full)
    except BaseException:
        try:
            os.remove(temporary)
        except OSError:
            pass
        raise


def write_file(relative, text, crlf=False, stamp=""):
    full = safe_path(relative)
    if full == ROOT or os.path.isdir(full):
        raise ApiError("That is a folder.")
    if crlf:
        text = text.replace("\r\n", "\n").replace("\n", "\r\n")   # keep Windows line endings
    # "replace": half an emoji (deleting one can leave that) must not make every save fail.
    data = text.encode("utf-8", "replace")
    if len(data) > MAX_FILE:
        raise ApiError("That file is too large to save here (over 2 MB).")
    # One save at a time, each through its own temporary file: two saves of the same file
    # (autosave and Run, a double tap) can never mix their contents.
    with WRITE_LOCK:
        # Another tab, the app, or a program changed the file since this page loaded it:
        # do not silently replace that work.
        on_disk = None
        if os.path.isfile(full):
            try:
                with open(full, "rb") as current:
                    on_disk = current.read(MAX_FILE + 1)
            except OSError:
                pass
        if stamp and on_disk is not None and on_disk != data and content_stamp(on_disk) != stamp:
            raise ApiError("This file was changed somewhere else.", 409)
        if on_disk != data:
            replace_file(full, data)
        new_stamp = content_stamp(data)
    bump_version()
    return {"path": rel(full), "stamp": new_stamp}


def entry_path(relative):
    """Path of an entry itself: only its folder is resolved, so a link is handled as a link
    (deleting it removes the link, not what it points to)."""
    relative = (relative or "").replace("\\", "/").strip("/")
    name = os.path.basename(relative)
    if not name or name in (".", ".."):
        raise ApiError("No such file.", 404)
    return os.path.join(safe_path(os.path.dirname(relative)), name)


def check_new_name(relative):
    name = os.path.basename((relative or "").rstrip("/"))
    if not name or name in (".", "..") or "\0" in relative:
        raise ApiError("Give it a name.")
    if name == "__pycache__" or is_scratch(name):
        raise ApiError("PocketCode uses that name itself. Pick another.")


def create(relative, is_dir):
    check_new_name(relative)
    full = safe_path(relative)
    if os.path.exists(full):
        raise ApiError("Something with that name already exists.")
    if is_dir:
        os.makedirs(full)
    else:
        os.makedirs(os.path.dirname(full), exist_ok=True)
        open(full, "x").close()
    return {"path": rel(full)}


def duplicate(relative):
    """A copy next to the file: notes.txt -> notes copy.txt, notes copy 2.txt ..."""
    full = safe_path(relative)
    if not os.path.isfile(full):
        raise ApiError("Only files can be duplicated.")
    stem, ext = os.path.splitext(full)
    target, number = "%s copy%s" % (stem, ext), 2
    while os.path.lexists(target):
        target = "%s copy %d%s" % (stem, number, ext)
        number += 1
    shutil.copy2(full, target)
    return {"path": rel(target)}


def rename(source, target):
    check_new_name(target)
    old, new = entry_path(source), entry_path(target)
    if not os.path.lexists(old):
        raise ApiError("No such file.", 404)
    if os.path.lexists(new):
        # main.py -> Main.py on phone storage that ignores case is the same file: allowed.
        try:
            same = os.path.samefile(old, new) and old != new
        except OSError:
            same = False
        if not same:
            raise ApiError("Something with that name already exists.")
    if (new + os.sep).startswith(old + os.sep):
        raise ApiError("A folder cannot be moved into itself.")
    os.makedirs(os.path.dirname(new), exist_ok=True)
    os.rename(old, new)
    return {"path": os.path.relpath(new, ROOT).replace(os.sep, "/")}


def delete(relative):
    full = entry_path(relative)
    if not os.path.lexists(full):
        raise ApiError("No such file.", 404)
    if os.path.isdir(full) and not os.path.islink(full):
        shutil.rmtree(full)
    else:
        os.remove(full)
    return {}


# ----------------------------------------------------------------------------- HTTP


class LimitedReader:
    """At most `size` bytes of a file, padded with spaces if it got shorter while being sent, so
    the answer always matches the Content-Length already sent."""

    def __init__(self, handle, size):
        self.handle, self.left = handle, size

    def read(self, wanted=-1):
        if self.left <= 0:
            return b""
        wanted = self.left if wanted is None or wanted < 0 else min(wanted, self.left)
        data = self.handle.read(wanted) or b" " * wanted
        self.left -= len(data)
        return data


def attachment(name):
    """Content-Disposition that keeps a name such as café.py: filename* is what browsers use,
    filename is for programs that do not know it."""
    name = os.fsencode(name).decode("utf-8", "replace")
    plain = re.sub(r"[^A-Za-z0-9._ -]", "_", name) or "file"
    return "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (plain, quote(name, safe=""))


def byte_range(header, size):
    """(first, last) of a "Range: bytes=..." header, () when no byte of it exists, None for no
    or another kind of range (several parts at once): then the whole file is a correct answer."""
    found = re.match(r"^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$", header or "")
    if not found or not (found[1] or found[2]):
        return None
    if not found[1]:   # bytes=-500: the last 500
        first, last = max(0, size - int(found[2])), size - 1
        return (first, last) if int(found[2]) and size else ()
    first, last = int(found[1]), min(int(found[2]) if found[2] else size - 1, size - 1)
    if found[2] and int(found[2]) < first:
        return None
    return (first, last) if first < size else ()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        """A page that goes away in the middle of an answer is normal, not worth a page of log."""
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PocketCodeLite"
    # The editor must not be shown inside another site's page (clickjacking), and other sites
    # must not load its files as scripts or images.
    extra_headers = (
        ("X-Frame-Options", "DENY"),
        ("Content-Security-Policy", "frame-ancestors 'none'"),
        ("Cross-Origin-Resource-Policy", "same-origin"),
        # An address with ?token= must never travel on as a Referer.
        ("Referrer-Policy", "no-referrer"),
    )

    def cross_site(self):
        """A request another site made that could read or embed the answer: a script, image,
        frame or fetch. Opening a page or a download in the browser is allowed even when marked
        cross-site: Chrome and Brave mark everything opened from another app (the PocketCode app
        hands previews and downloads to the browser) that way, and the other site cannot see
        what such a page or download contains."""
        if (self.headers.get("Sec-Fetch-Site") or "").lower() != "cross-site":
            return False
        mode = (self.headers.get("Sec-Fetch-Mode") or "").lower()
        dest = (self.headers.get("Sec-Fetch-Dest") or "").lower()
        return not (mode == "navigate" and dest in ("document", ""))

    def log_message(self, *arguments):  # quiet
        pass

    # -- helpers

    def allowed_host(self):
        host = (self.headers.get("Host") or "").split(":")[0].strip("[]").lower()
        return host in ("127.0.0.1", "localhost", "::1")

    def request_token(self):
        """The key, from the X-PocketCode-Token header only (the page, tools, the app's checks).
        Never from a cookie: see OLD_COOKIE."""
        return (self.headers.get("X-PocketCode-Token") or "").strip()

    def has_old_cookie(self):
        return any(part.strip().startswith(OLD_COOKIE + "=") for part in (self.headers.get("Cookie") or "").split(";"))

    def signed_in(self):
        return token_ok(self.request_token())

    def same_origin(self):
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return origin is None
        parsed = urlparse(origin)
        return (parsed.hostname or "").lower() in ("127.0.0.1", "localhost", "::1") and (parsed.port or 80) == PORT

    def send_bytes(self, status, body, content_type, extra=None):
        self.send_head(status, len(body), content_type, extra)
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_head(self, status, length, content_type, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in self.extra_headers:
            self.send_header(key, value)
        if self.close_connection:
            self.send_header("Connection", "close")
        if self.has_old_cookie():
            self.send_header("Set-Cookie", "%s=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict" % OLD_COOKIE)
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()

    def send_json(self, data, status=200):
        if status >= 400:
            # The request body may not have been read; do not reuse this connection.
            self.close_connection = True
        self.send_bytes(status, json.dumps(data).encode("utf-8"), "application/json; charset=utf-8")

    def preview_address(self, relative):
        host = (self.headers.get("Host") or "127.0.0.1").split(":")[0]
        return "http://%s:%d/%s" % (host, PREVIEW_PORT, "/".join(quote(part) for part in relative.split("/")))

    def send_file(self, full, download=False, inject=False, status=200):
        if not os.path.isfile(full):
            self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            return
        extra, tail = {}, b""
        if download:
            kind, extra = "application/octet-stream", {"Content-Disposition": attachment(os.path.basename(full))}
        else:
            kind = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if kind.startswith("text/") or kind in ("application/javascript", "application/json"):
                kind += "; charset=utf-8"
            if inject and kind.startswith("text/html"):
                tail = RELOAD_SNIPPET
        # Streamed in pieces: a large download or backup never sits in memory as a whole.
        with open(full, "rb") as handle:
            size = length = os.fstat(handle.fileno()).st_size
            if not tail and status == 200:
                # Parts of a file: a <video> or <audio> can only be moved forward this way, and a
                # download that broke off can go on.
                extra["Accept-Ranges"] = "bytes"
                part = byte_range(self.headers.get("Range"), size) if self.command == "GET" else None
                if part == ():
                    self.send_head(416, 0, kind, {"Content-Range": "bytes */%d" % size})
                    return
                if part:
                    status, length = 206, part[1] - part[0] + 1
                    extra["Content-Range"] = "bytes %d-%d/%d" % (part[0], part[1], size)
                    handle.seek(part[0])
            self.send_head(status, length + len(tail), kind, extra)
            if self.command == "HEAD":
                return
            shutil.copyfileobj(LimitedReader(handle, length), self.wfile, 64 * 1024)
            self.wfile.write(tail)

    def send_problem(self, path, message, status):
        """Downloads are opened as a page, so their errors must be a page with a way back."""
        if path.startswith(("/zip", "/download/")):
            page = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
                    "<body style='font-family:sans-serif;background:#11161c;color:#dfe7ef;padding:24px'>"
                    "<h3>Could not download</h3><p>%s</p><p><a style='color:#35c9a5' href='/'>Back to the editor</a></p>"
                    % html.escape(message))
            self.send_bytes(status, page.encode("utf-8"), "text/html; charset=utf-8")
        else:
            self.send_json({"error": message}, status)

    def send_zip(self, relative):
        handle, size, name = make_zip(relative)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(size))
            self.send_header("Content-Disposition", attachment(name))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in self.extra_headers:
                self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(handle, self.wfile, 64 * 1024)
        finally:
            handle.close()

    def body_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length < 0:
            raise ApiError("Bad request.")
        if length > MAX_UPLOAD * 2:
            raise ApiError("Request too large.", 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise ApiError("Bad request.")
        if not isinstance(data, dict):
            raise ApiError("Bad request.")
        return data

    # -- routes

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = ""
        try:
            if not self.allowed_host():
                raise ApiError("Forbidden.", 403)
            url = urlparse(self.path)
            path, query = unquote(url.path), {k: v[0] for k, v in parse_qs(url.query).items()}
            if path == "/healthz":
                health = {"status": "alive", "app": "pocketcode-lite", "pid": os.getpid(), "auth": True}
                challenge = query.get("challenge", "")
                if re.match(r"^[A-Za-z0-9_-]{16,128}$", challenge):
                    health["proofs"] = app_proofs(challenge)
                self.send_json(health)
            elif path == "/auth/status":
                # The sign-in page asks whether the key it has (in the header) is still good.
                self.send_json({"ok": self.signed_in()})
            elif path == "/":
                given = query.get("token")
                if given is not None:
                    if token_ok(given.strip()):
                        # Hand the key to the page's own storage, then replace this address (and
                        # its history entry) with "/" and the same #lab=... part.
                        page = STORE_KEY_PAGE % json.dumps(given.strip())
                        self.send_bytes(200, page.encode("utf-8"), "text/html; charset=utf-8")
                    else:
                        # The browser keeps the #lab=... part across this redirect.
                        self.send_bytes(302, b"", "text/plain; charset=utf-8", {"Location": "/signin?bad-key=1"})
                else:
                    # The page holds nothing secret; everything it asks for needs the key. Without
                    # a key the page itself goes to /signin.
                    self.send_file(os.path.join(WEB, "index.html"))
            elif path == "/signin":
                self.send_file(os.path.join(WEB, "signin.html"))
            elif path.startswith("/static/"):
                full = os.path.realpath(os.path.join(WEB, path[len("/static/"):]))
                if not full.startswith(WEB + os.sep):
                    raise ApiError("Forbidden.", 403)
                self.send_file(full)
            elif path.startswith("/view/"):
                # Old address of previews; they now live on their own port.
                self.send_response(302)
                self.send_header("Location", self.preview_address(path[len("/view/"):]))
                self.send_header("Content-Length", "0")
                self.end_headers()
            elif path.startswith("/download/"):
                if self.cross_site():
                    raise ApiError("Forbidden.", 403)
                self.check_download(path, query)
                self.send_file(safe_path(path[len("/download/"):]), download=True)
            elif path == "/zip" or path.startswith("/zip/"):
                if self.cross_site():
                    raise ApiError("Forbidden.", 403)
                self.check_download(path, query)
                self.send_zip(path[len("/zip/"):])
            elif path.startswith("/api/"):
                if not self.same_origin() or self.headers.get("X-PocketCode") != "1":
                    raise ApiError("Forbidden.", 403)
                self.require_key()
                self.send_json(self.api_get(path, query))
            else:
                self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        except ApiError as error:
            self.send_problem(path, str(error), error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:  # never take the server down for one request
            self.send_problem(path, "Internal error: %s" % error, 500)

    def do_POST(self):
        try:
            # The custom header cannot be sent by a form on another site, and a script on another
            # site would need a CORS permission this server never gives.
            if not self.allowed_host() or not self.same_origin() or self.headers.get("X-PocketCode") != "1":
                raise ApiError("Forbidden.", 403)
            self.require_key()
            self.send_json(self.api_post(unquote(urlparse(self.path).path), self.body_json()))
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except OSError as error:
            if isinstance(error, (BrokenPipeError, ConnectionResetError)):
                return
            self.send_json({"error": "That did not work: %s" % (error.strerror or error)}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.send_json({"error": "Internal error: %s" % error}, 500)

    def require_key(self):
        if not self.signed_in():
            raise ApiError("PocketCode needs its key. In Termux run: pocketcode url, and open the address it prints.", 401)

    def check_download(self, path, query):
        """A download needs the key, or a ticket from /api/ticket: the PocketCode app hands
        downloads to the phone's browser, and a plain link cannot carry the key's header."""
        if not self.signed_in() and not ticket_ok(path, query.get("ticket", "")):
            raise ApiError("This download link has expired or is missing its key. Tap Download again in the editor.", 401)

    def api_get(self, path, query):
        if path == "/api/info":
            return {
                "root": ROOT,
                "home": os.path.expanduser("~"),
                "termux": IS_TERMUX,
                "python": "%d.%d.%d" % sys.version_info[:3],
                "node": bool(which("node", "nodejs")),
                # Python's own module names, to explain a user file that hides one (random.py).
                "stdlib": sorted(n for n in getattr(sys, "stdlib_module_names", ()) if not n.startswith("_")),
                "previewPort": PREVIEW_PORT,
                "learnUrl": LEARN_URL,
                "version": POCKETCODE_VERSION,
            }
        if path == "/api/search":
            return search(query.get("q", ""))
        if path == "/api/tree":
            return list_dir(query.get("path", ""))
        if path == "/api/file":
            return read_file(query.get("path", ""))
        if path == "/api/proc":
            proc = get_proc(query.get("id", ""))
            return proc.read(int(query.get("from", "0") or 0), min(float(query.get("wait", "15") or 15), 25))
        if path == "/api/lab/job":
            return get_lab_job(query.get("id", "")).wait(min(float(query.get("wait", "15") or 15), 25))
        if path == "/api/packages":
            return {"packages": list_packages()}
        if path == "/api/procs":
            return {"running": running_procs(), "finished": finished_procs()}
        if path == "/api/db":
            return browse_db(query.get("path", ""), query.get("table", ""))
        raise ApiError("Not found.", 404)

    def change_files(self, path, data):
        if path == "/api/new":
            return create(str(data.get("path", "")), bool(data.get("dir")))
        if path == "/api/copy":
            return duplicate(str(data.get("path", "")))
        if path == "/api/rename":
            return rename(str(data.get("from", "")), str(data.get("to", "")))
        if path == "/api/upload":
            return upload(str(data.get("path", "")), str(data.get("data", "")))
        return delete(str(data.get("path", "")))

    def api_post(self, path, data):
        if path == "/api/ticket":
            # A download link that works without the key for a few minutes (see check_download).
            address = str(data.get("path", ""))
            if not (address.startswith("/download/") or address == "/zip" or address.startswith("/zip/")):
                raise ApiError("Not a download.")
            return {"url": quote(address, safe="/") + "?ticket=" + make_ticket(address)}
        if path == "/api/file":
            return write_file(str(data.get("path", "")), str(data.get("text", "")), bool(data.get("crlf")), str(data.get("stamp") or ""))
        if path in ("/api/new", "/api/copy", "/api/rename", "/api/delete", "/api/upload"):
            answer = self.change_files(path, data)
            bump_version()   # an open preview may show a picture that was just imported or renamed
            return answer
        if path == "/api/run":
            relative = str(data.get("path", ""))
            stamp = ""
            if "text" in data:
                stamp = write_file(relative, str(data["text"]), bool(data.get("crlf")), str(data.get("stamp") or ""))["stamp"]
            full = safe_path(relative)
            if not os.path.isfile(full):
                raise ApiError("No such file.", 404)
            ext = os.path.splitext(full)[1].lower()
            if ext in (".html", ".htm"):
                return {"open": self.preview_address(rel(full)), "stamp": stamp}
            if ext == ".sql":
                only = str(data.get("only") or "")
                if only.strip():   # the user selected part of the file: run just that
                    return {"sql": run_sql(full, only), "stamp": stamp}
                with open(full, encoding="utf-8-sig", errors="replace") as handle:
                    return {"sql": run_sql(full, handle.read()), "stamp": stamp}
            key = start_proc(runner_for(full, split_args(str(data.get("args", "")))), os.path.dirname(full), os.path.basename(full), terminal=True)
            return {"id": key, "stamp": stamp}
        if path == "/api/stdin":
            proc = get_proc(data.get("id", ""))
            if data.get("eof"):
                proc.end_input()
            else:
                proc.write(str(data.get("text", "")))
            return {}
        if path == "/api/kill":
            get_proc(data.get("id", "")).kill()
            return {}
        if path == "/api/format":
            return format_file(str(data.get("path", "")), str(data.get("text", "")))
        if path == "/api/check":
            return check_syntax(str(data.get("path", "")), str(data.get("text", "")))
        if path == "/api/console":
            return {"id": console(str(data.get("kind", "")), str(data.get("command", "")), str(data.get("dir", "")))}
        if path == "/api/complete":
            return complete(str(data.get("path", "")), str(data.get("text", "")), int(data.get("line", 1)), int(data.get("column", 0)))
        if path == "/api/lab/open":
            return open_lab(data.get("id"))
        if path == "/api/lab/check":
            if data.get("background"):
                return {"job": start_lab_job(data.get("id"))}
            return check_lab(data.get("id"))
        if path == "/api/lab/stop":
            get_lab_job(data.get("job", "")).stop.set()
            return {}
        if path == "/api/lab/reset":
            return reset_lab(data.get("id"))
        if path == "/api/lab/info":
            return {"lab": public_lab(read_lab(data.get("id")))}
        if path == "/api/pip":
            name = str(data.get("name", "")).strip()
            if data.get("action") == "uninstall":
                return {"id": uninstall_package(name)}
            return {"id": install_package(name)}
        raise ApiError("Not found.", 404)


# Never served on the preview port: it needs no key, so any app on the phone can read it.
DATABASE_FILE = re.compile(r"\.(db|db3|sqlite|sqlite3)(-journal|-wal|-shm)?$", re.I)


def private_name(name):
    return name.startswith(".") or bool(DATABASE_FILE.search(name))


def preview_refused(path, full):
    """Hidden files and folders (.env, .git, .ssh...) and databases, as asked for and after links."""
    asked = [part for part in path.split("/") if part]
    real = rel(os.path.realpath(full)).split("/") if is_inside(full) and os.path.realpath(full) != ROOT else []
    return any(private_name(part) for part in asked + real)


class PreviewHandler(Handler):
    """The user's own web pages, on a separate port.

    A different port is a different origin for the browser (the same site, though), so scripts in
    these pages can use fetch(), modules and storage normally, but the editor's API refuses them.
    """

    extra_headers = ()

    def do_POST(self):
        self.send_json({"error": "The preview only serves files."}, 405)

    def missing_page(self, path, full):
        """Which file is not there, and the one that was probably meant: hello.html is another
        file than Hello.html here, unlike on Windows."""
        folder, name = os.path.split(full)
        try:
            near = [n for n in sorted(os.listdir(folder)) if n.lower() == name.lower() and not private_name(n)]
        except OSError:
            near = []
        shown = os.fsencode(path.lstrip("/")).decode("utf-8", "replace")
        meant = "".join("<p>Did you mean <a href=\"%s\">%s</a>? Capital letters count.</p>" % (quote(os.fsencode(n)), html_escape(n))
                        for n in near if n.isprintable())
        page = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Not found</title>"
                "<body style='font:16px/1.5 sans-serif;padding:16px'><h3>There is no file %s</h3>%s<p><a href=\"/\">All files</a></p>" % (html_escape(shown), meant))
        self.send_bytes(404, page.encode("utf-8"), "text/html; charset=utf-8")

    def do_GET(self):
        try:
            # Other web sites may not pull project files in as scripts, styles or images.
            if not self.allowed_host() or self.cross_site():
                raise ApiError("Forbidden.", 403)
            url = urlparse(self.path)
            path = unquote(url.path, errors="surrogateescape")   # file names that are not UTF-8
            if path == "/__pocketcode/version":
                seen = parse_qs(url.query).get("seen", [""])[0]
                version = wait_version(int(seen), 25) if seen.isdigit() else VERSION[0]
                self.send_json({"version": version})
                return
            full = safe_path(path)
            if preview_refused(path, full):
                raise ApiError("Not found.", 404)
            if os.path.isdir(full):
                index = os.path.join(full, "index.html")
                if not os.path.isfile(index):
                    names = sorted(n for n in os.listdir(full) if n not in SKIP_NAMES and not private_name(n))
                    links = "".join('<li><a href="%s">%s</a></li>' % (quote(os.fsencode(n)) + ("/" if os.path.isdir(os.path.join(full, n)) else ""), html_escape(os.fsencode(n).decode("utf-8", "replace"))) for n in names)
                    page = "<!doctype html><meta name=viewport content='width=device-width'><title>Files</title><ul style='font:16px/2 sans-serif'>%s</ul>" % links
                    self.send_bytes(200, page.encode("utf-8"), "text/html; charset=utf-8")
                    return
                if not url.path.endswith("/"):
                    self.send_response(302)
                    self.send_header("Location", url.path + "/")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                full = index
            if not os.path.isfile(full):
                self.missing_page(path, full)
                return
            self.send_file(full, inject=True)
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.send_json({"error": "Internal error: %s" % error}, 500)


def html_escape(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def daemonize(log_path):
    """Detach from the terminal (or the app) that started us, so the server outlives it."""
    if os.fork() > 0:
        os._exit(0)
    os.setsid()
    if os.fork() > 0:
        os._exit(0)
    sys.stdout.flush()
    sys.stderr.flush()
    null = os.open(os.devnull, os.O_RDONLY)
    log = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600) if log_path else os.open(os.devnull, os.O_WRONLY)
    os.dup2(null, 0)
    os.dup2(log, 1)
    os.dup2(log, 2)


def first_run(samples):
    """Create the projects folder; on the very first run, put the samples in it."""
    if os.path.isdir(ROOT):
        return
    os.makedirs(ROOT)
    if samples and os.path.isdir(samples):
        try:
            shutil.copytree(samples, os.path.join(ROOT, "samples"))
        except OSError:
            pass
    with open(os.path.join(ROOT, "hello.py"), "w", encoding="utf-8") as handle:
        handle.write('name = input("Your name: ")\nprint("Hello, " + name + "!")\n')


def main():
    global ROOT, PORT, PREVIEW_PORT, STATE_DIR, TOKEN
    parser = argparse.ArgumentParser(description="PocketCode Lite")
    parser.add_argument("--port", type=int, default=int(os.environ.get("POCKETCODE_LITE_PORT", "8081")))
    parser.add_argument("--root", default=os.environ.get("POCKETCODE_PROJECTS", os.path.join(os.path.expanduser("~"), "projects")))
    parser.add_argument("--samples", default=os.path.join(os.path.dirname(HERE), "samples"))
    parser.add_argument("--preview-port", type=int, default=0, help="port for web page previews (default: port + 1)")
    parser.add_argument("--daemon", action="store_true", help="keep running after the starting terminal or app goes away")
    parser.add_argument("--pidfile", default="")
    parser.add_argument("--log", default="")
    parser.add_argument("--state-dir", default=STATE_DIR, help="where the key (token) is kept")
    arguments = parser.parse_args()
    STATE_DIR = os.path.abspath(os.path.expanduser(arguments.state_dir))
    TOKEN = load_token()
    PORT = arguments.port
    PREVIEW_PORT = arguments.preview_port or PORT + 1
    root = os.path.abspath(os.path.expanduser(arguments.root))
    ROOT = root
    first_run(arguments.samples)
    ROOT = os.path.realpath(root)
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    mimetypes.add_type("application/manifest+json", ".webmanifest")
    for kind, ending in (("image/webp", ".webp"), ("image/avif", ".avif"), ("audio/ogg", ".ogg"), ("font/woff2", ".woff2"), ("font/woff", ".woff")):
        mimetypes.add_type(kind, ending)   # Termux has no list of its own, and older Pythons miss these
    # check_syntax compiles while you type: "\d" in a string must not fill the log with warnings.
    warnings.simplefilter("ignore", SyntaxWarning)
    try:
        server = Server(("127.0.0.1", PORT), Handler)
        preview = Server(("127.0.0.1", PREVIEW_PORT), PreviewHandler)
    except OSError as error:
        print("PocketCode Lite cannot start: port %d or %d is in use (%s)." % (PORT, PREVIEW_PORT, error), flush=True)
        print("Run 'pocketcode stop' first, or choose another port with --port.", flush=True)
        sys.exit(1)
    print("PocketCode Lite: http://127.0.0.1:%d   previews: port %d   projects: %s" % (PORT, PREVIEW_PORT, ROOT), flush=True)
    if arguments.daemon:
        daemonize(arguments.log)
    if arguments.pidfile:
        with open(arguments.pidfile, "w") as handle:
            handle.write(str(os.getpid()))
    threading.Thread(target=preview.serve_forever, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
