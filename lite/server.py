#!/usr/bin/env python3
"""PocketCode Lite: a small phone-first code editor served from this device.

Standard library only, so it starts in a second and needs a few megabytes of memory.
It edits files under one projects folder, runs them (Python, JavaScript, shell, SQL on SQLite),
streams their output to the page, and installs Python packages.

Usage:  python3 server.py [--port 8081] [--root ~/projects]

It listens on 127.0.0.1 only. Like the full IDE, it has no password: anything that can reach
this address on the device can run code as you. Requests from web pages on other sites are refused.
"""

import argparse
import json
import mimetypes
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "web")
IS_TERMUX = "TERMUX_VERSION" in os.environ or os.path.isdir("/data/data/com.termux/files/usr")
MAX_FILE = 2 * 1024 * 1024  # largest file the editor opens or saves
MAX_UPLOAD = 8 * 1024 * 1024  # largest file imported from the phone
MAX_OUTPUT = 400_000  # characters of output kept per run
MAX_ROWS = 500  # rows shown per SQL result
SKIP_NAMES = {"__pycache__", "node_modules", ".git"}

ROOT = ""
PORT = 8081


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


# ----------------------------------------------------------------------------- processes


class Proc:
    """A running command whose output the page reads in pieces."""

    def __init__(self, argv, cwd, title, env=None):
        self.title = title
        self.out = ""
        self.dropped = 0
        self.done = False
        self.code = None
        self.cond = threading.Condition()
        self.started = time.time()
        full_env = dict(os.environ)
        full_env.update({"PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "FORCE_COLOR": "0", "NO_COLOR": "1"})
        # The full IDE's Android shim must not leak into programs the user runs.
        full_env.pop("NODE_OPTIONS", None)
        if env:
            full_env.update(env)
        self.popen = subprocess.Popen(
            argv,
            cwd=cwd,
            env=full_env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        threading.Thread(target=self._pump, daemon=True).start()

    def _append(self, text):
        with self.cond:
            self.out += text
            extra = len(self.out) - MAX_OUTPUT
            if extra > 0:
                self.out = self.out[extra:]
                self.dropped += extra
            self.cond.notify_all()

    def _pump(self):
        fd = self.popen.stdout.fileno()
        pending = b""
        while True:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            pending += data
            # Keep an incomplete UTF-8 character for the next read.
            text = pending.decode("utf-8", errors="ignore")
            cut = len(text.encode("utf-8"))
            if len(pending) - cut > 3:  # really invalid bytes, not a split character
                text = pending.decode("utf-8", errors="replace")
                cut = len(pending)
            pending = pending[cut:]
            if text:
                self._append(text)
        code = self.popen.wait()
        with self.cond:
            self.code = code
            self.done = True
            self.cond.notify_all()

    def read(self, start, wait):
        """Output from character position `start` on. Waits up to `wait` seconds for news."""
        deadline = time.time() + wait
        with self.cond:
            while not self.done and self.dropped + len(self.out) <= start:
                left = deadline - time.time()
                if left <= 0:
                    break
                self.cond.wait(left)
            begin = max(start - self.dropped, 0)
            return {
                "text": self.out[begin:],
                "next": self.dropped + len(self.out),
                "done": self.done,
                "code": self.code,
                "seconds": round(time.time() - self.started, 1),
            }

    def write(self, text):
        try:
            self.popen.stdin.write(text.encode("utf-8"))
            self.popen.stdin.flush()
        except (OSError, ValueError):
            pass

    def kill(self):
        if self.done:
            return
        try:
            os.killpg(self.popen.pid, signal.SIGTERM)
        except OSError:
            pass

        def force():
            time.sleep(2)
            if not self.done:
                try:
                    os.killpg(self.popen.pid, signal.SIGKILL)
                except OSError:
                    pass

        threading.Thread(target=force, daemon=True).start()


PROCS = {}
PROCS_LOCK = threading.Lock()
NEXT_ID = [1]


def start_proc(argv, cwd, title, env=None):
    try:
        proc = Proc(argv, cwd, title, env)
    except OSError as error:
        raise ApiError("Could not start %s: %s" % (argv[0], error))
    with PROCS_LOCK:
        proc_id = str(NEXT_ID[0])
        NEXT_ID[0] += 1
        PROCS[proc_id] = proc
        # Forget finished runs beyond the last few.
        finished = [k for k, p in PROCS.items() if p.done and k != proc_id]
        for key in finished[:-5]:
            del PROCS[key]
    return proc_id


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


def runner_for(full):
    """Command line that runs a file, or an ApiError that says what to install."""
    ext = os.path.splitext(full)[1].lower()
    name = os.path.basename(full)
    if ext == ".py":
        return [sys.executable, "-u", name]
    if ext in (".js", ".mjs", ".cjs"):
        node = which("node", "nodejs")
        if not node:
            raise ApiError("Node.js is not installed. " + ("In Termux run: pkg install nodejs-lts" if IS_TERMUX else "Install Node.js first."))
        return [node, name]
    if ext in (".sh", ".bash"):
        return [which("bash", "sh") or "sh", name]
    if ext == ".c":
        compiler = which("clang", "gcc", "cc")
        if not compiler:
            raise ApiError("No C compiler. " + ("In Termux run: pkg install clang" if IS_TERMUX else "Install gcc or clang first."))
        return ["sh", "-c", '"$0" "$1" -o ./.a.out && ./.a.out; code=$?; rm -f ./.a.out; exit $code', compiler, name]
    if ext in (".cpp", ".cc", ".cxx"):
        compiler = which("clang++", "g++", "c++")
        if not compiler:
            raise ApiError("No C++ compiler. " + ("In Termux run: pkg install clang" if IS_TERMUX else "Install g++ or clang first."))
        return ["sh", "-c", '"$0" "$1" -o ./.a.out && ./.a.out; code=$?; rm -f ./.a.out; exit $code', compiler, name]
    raise ApiError("PocketCode Lite cannot run %s files. It runs .py, .js, .sh, .c, .cpp, .sql and opens .html in the browser." % (ext or "these"))


def split_sql(text):
    """Split a script into statements, respecting strings and comments (sqlite3 decides)."""
    statements, current = [], ""
    for line in text.splitlines(keepends=True):
        current += line
        if sqlite3.complete_statement(current):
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
    connection = sqlite3.connect(database, timeout=5)
    try:
        for statement in split_sql(text):
            bare = strip_sql_comments(statement)
            if not bare or bare == ";":
                continue
            first = bare.split(None, 1)[0].lower() if bare.split() else ""
            if bare.startswith("."):
                results.append({"sql": bare, "error": "Dot commands such as %s only work in the sqlite3 program, not here." % bare.split()[0]})
                continue
            try:
                cursor = connection.execute(statement)
                if cursor.description:
                    rows = cursor.fetchmany(MAX_ROWS + 1)
                    more = len(rows) > MAX_ROWS
                    results.append({
                        "sql": bare,
                        "columns": [column[0] for column in cursor.description],
                        "rows": [[cell_text(cell) for cell in row] for row in rows[:MAX_ROWS]],
                        "more": more,
                    })
                else:
                    connection.commit()
                    message = "OK"
                    if first in ("insert", "update", "delete", "replace") and cursor.rowcount >= 0:
                        message = "OK, %d row%s changed" % (cursor.rowcount, "" if cursor.rowcount == 1 else "s")
                    results.append({"sql": bare, "message": message})
            except sqlite3.Error as error:
                results.append({"sql": bare, "error": str(error)})
                break  # like the sqlite3 program with -bail: later statements would only add noise
        connection.commit()
    finally:
        connection.close()
    return {"database": rel(database), "results": results}


def cell_text(value):
    if value is None:
        return None
    if isinstance(value, bytes):
        return "<%d bytes>" % len(value)
    return value if isinstance(value, (int, float)) else str(value)


def quote_name(name):
    return '"' + name.replace('"', '""') + '"'


def browse_db(relative, table):
    """Tables of a SQLite file, or the first rows of one table. Opens the file read-only."""
    full = safe_path(relative)
    if not os.path.isfile(full):
        raise ApiError("No such file.", 404)
    try:
        connection = sqlite3.connect("file:" + full.replace("?", "%3f").replace("#", "%23") + "?mode=ro", uri=True, timeout=5)
    except sqlite3.Error as error:
        raise ApiError("Cannot open that database: %s" % error)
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
            "rows": [[cell_text(cell) for cell in row] for row in rows[:MAX_ROWS]],
            "more": len(rows) > MAX_ROWS,
        }
    except sqlite3.DatabaseError as error:
        raise ApiError("That is not a SQLite database: %s" % error)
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
            json.loads(text)
        except ValueError as error:
            return {"errors": [{"line": getattr(error, "lineno", 1), "column": getattr(error, "colno", 1), "message": getattr(error, "msg", str(error))}]}
    return {"errors": []}


def console(kind, command, relative):
    """An interactive Python prompt, or one shell command, in a project folder."""
    cwd = safe_path(relative)
    if not os.path.isdir(cwd):
        cwd = ROOT
    if kind == "python":
        return start_proc([sys.executable, "-u", "-i", "-q"], cwd, "Python console")
    command = command.strip()
    if not command:
        raise ApiError("Type a command.")
    return start_proc([which("bash", "sh") or "sh", "-c", command], cwd, command)


def upload(relative, encoded):
    import base64
    import binascii

    check_new_name(relative)
    full = safe_path(relative)
    if os.path.isdir(full):
        raise ApiError("A folder with that name already exists.")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ApiError("Bad upload.")
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as handle:
        handle.write(data)
    return {"path": rel(full)}


# ----------------------------------------------------------------------------- packages

PACKAGE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}(\[[A-Za-z0-9,._-]+\])?((==|>=|<=|~=)[A-Za-z0-9.*]+)?$")


def pip_command(*arguments):
    return [sys.executable, "-m", "pip", "--disable-pip-version-check"] + list(arguments)


def termux_package_for(name):
    """Termux ships some compiled Python packages (numpy, pandas...) itself; pip cannot build them on a phone."""
    if not IS_TERMUX or not which("apt-cache"):
        return None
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
        return start_proc(["pkg", "install", "-y", termux_name], ROOT, "pkg install " + termux_name)
    arguments = ["install", name]
    if not IS_TERMUX and not in_virtualenv() and externally_managed():
        arguments.insert(1, "--break-system-packages")
        arguments.insert(1, "--user")
    return start_proc(pip_command(*arguments), ROOT, "pip install " + name)


def uninstall_package(name):
    if not PACKAGE_NAME.match(name):
        raise ApiError("That does not look like a package name.")
    arguments = ["uninstall", "-y", name]
    if not IS_TERMUX and not in_virtualenv() and externally_managed():
        arguments.insert(1, "--break-system-packages")
    return start_proc(pip_command(*arguments), ROOT, "pip uninstall " + name)


def in_virtualenv():
    return sys.prefix != getattr(sys, "base_prefix", sys.prefix)


def externally_managed():
    import sysconfig

    return os.path.exists(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED"))


def list_packages():
    try:
        done = subprocess.run(pip_command("list", "--format=json"), capture_output=True, timeout=60)
        packages = json.loads(done.stdout.decode("utf-8", "replace") or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise ApiError("pip is not working. " + ("In Termux run: pkg install python-pip" if IS_TERMUX else "Install python3-pip first."))
    return [{"name": p.get("name", ""), "version": p.get("version", "")} for p in packages]


# ----------------------------------------------------------------------------- completion


def complete(path, text, line, column):
    """Python completions from jedi, when it is installed. Otherwise the page falls back to words in the file."""
    try:
        import jedi  # type: ignore
    except Exception:
        return {"available": False, "items": []}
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


# ----------------------------------------------------------------------------- files


def list_dir(relative):
    full = safe_path(relative)
    if not os.path.isdir(full):
        raise ApiError("No such folder.", 404)
    entries = []
    for name in os.listdir(full):
        if name in SKIP_NAMES or name == ".a.out":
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


def read_file(relative):
    full = safe_path(relative)
    if not os.path.isfile(full):
        raise ApiError("No such file.", 404)
    if os.path.getsize(full) > MAX_FILE:
        raise ApiError("That file is too large to edit here (over 2 MB).")
    with open(full, "rb") as handle:
        data = handle.read()
    if b"\0" in data[:8000]:
        raise ApiError("That is not a text file.")
    return {"path": rel(full), "text": data.decode("utf-8", errors="replace")}


def write_file(relative, text):
    full = safe_path(relative)
    if full == ROOT or os.path.isdir(full):
        raise ApiError("That is a folder.")
    if len(text.encode("utf-8")) > MAX_FILE:
        raise ApiError("That file is too large to save here (over 2 MB).")
    os.makedirs(os.path.dirname(full), exist_ok=True)
    temporary = full + ".pocketcode-tmp"
    with open(temporary, "w", encoding="utf-8", newline="") as handle:
        handle.write(text)
    os.replace(temporary, full)
    return {"path": rel(full)}


def check_new_name(relative):
    name = os.path.basename((relative or "").rstrip("/"))
    if not name or name in (".", "..") or "\0" in relative:
        raise ApiError("Give it a name.")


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


def rename(source, target):
    check_new_name(target)
    old, new = safe_path(source), safe_path(target)
    if old == ROOT or not os.path.exists(old):
        raise ApiError("No such file.", 404)
    if os.path.exists(new):
        raise ApiError("Something with that name already exists.")
    os.makedirs(os.path.dirname(new), exist_ok=True)
    os.rename(old, new)
    return {"path": rel(new)}


def delete(relative):
    full = safe_path(relative)
    if full == ROOT or not os.path.lexists(full):
        raise ApiError("No such file.", 404)
    if os.path.isdir(full) and not os.path.islink(full):
        shutil.rmtree(full)
    else:
        os.remove(full)
    return {}


# ----------------------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "PocketCodeLite"

    def log_message(self, *arguments):  # quiet
        pass

    # -- helpers

    def allowed_host(self):
        host = (self.headers.get("Host") or "").split(":")[0].strip("[]").lower()
        return host in ("127.0.0.1", "localhost", "::1")

    def same_origin(self):
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return origin is None
        parsed = urlparse(origin)
        return (parsed.hostname or "").lower() in ("127.0.0.1", "localhost", "::1") and (parsed.port or 80) == PORT

    def send_bytes(self, status, body, content_type, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, data, status=200):
        self.send_bytes(status, json.dumps(data).encode("utf-8"), "application/json; charset=utf-8")

    def send_file(self, full, sandbox=False, download=False):
        if not os.path.isfile(full):
            self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            return
        if download:
            with open(full, "rb") as handle:
                body = handle.read()
            name = re.sub(r'[^A-Za-z0-9._ -]', "_", os.path.basename(full)) or "file"
            self.send_bytes(200, body, "application/octet-stream", {"Content-Disposition": 'attachment; filename="%s"' % name})
            return
        kind = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if kind.startswith("text/") or kind in ("application/javascript", "application/json"):
            kind += "; charset=utf-8"
        with open(full, "rb") as handle:
            body = handle.read()
        # Pages from the projects folder are the user's own experiments. The sandbox gives them
        # their own origin, so a script in them cannot call this server's API.
        extra = {"Content-Security-Policy": "sandbox allow-scripts allow-forms allow-modals allow-popups"} if sandbox else None
        self.send_bytes(200, body, kind, extra)

    def body_json(self):
        length = int(self.headers.get("Content-Length") or 0)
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
        try:
            if not self.allowed_host():
                raise ApiError("Forbidden.", 403)
            url = urlparse(self.path)
            path, query = unquote(url.path), {k: v[0] for k, v in parse_qs(url.query).items()}
            if path == "/healthz":
                self.send_json({"status": "alive", "app": "pocketcode-lite"})
            elif path == "/":
                self.send_file(os.path.join(WEB, "index.html"))
            elif path.startswith("/static/"):
                full = os.path.realpath(os.path.join(WEB, path[len("/static/"):]))
                if not full.startswith(WEB + os.sep):
                    raise ApiError("Forbidden.", 403)
                self.send_file(full)
            elif path.startswith("/view/"):
                full = safe_path(path[len("/view/"):])
                if os.path.isdir(full):
                    full = os.path.join(full, "index.html")
                self.send_file(full, sandbox=True)
            elif path.startswith("/download/"):
                self.send_file(safe_path(path[len("/download/"):]), download=True)
            elif path.startswith("/api/"):
                if not self.same_origin() or self.headers.get("X-PocketCode") != "1":
                    raise ApiError("Forbidden.", 403)
                self.send_json(self.api_get(path, query))
            else:
                self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:  # never take the server down for one request
            self.send_json({"error": "Internal error: %s" % error}, 500)

    def do_POST(self):
        try:
            # The custom header cannot be sent by a form on another site, and a script on another
            # site would need a CORS permission this server never gives.
            if not self.allowed_host() or not self.same_origin() or self.headers.get("X-PocketCode") != "1":
                raise ApiError("Forbidden.", 403)
            self.send_json(self.api_post(unquote(urlparse(self.path).path), self.body_json()))
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.send_json({"error": "Internal error: %s" % error}, 500)

    def api_get(self, path, query):
        if path == "/api/info":
            return {
                "root": ROOT,
                "home": os.path.expanduser("~"),
                "termux": IS_TERMUX,
                "python": "%d.%d.%d" % sys.version_info[:3],
                "node": bool(which("node", "nodejs")),
                "fullIde": bool(which("pocketcode")) and bool(which("code-server")),
            }
        if path == "/api/tree":
            return list_dir(query.get("path", ""))
        if path == "/api/file":
            return read_file(query.get("path", ""))
        if path == "/api/proc":
            proc = get_proc(query.get("id", ""))
            return proc.read(int(query.get("from", "0") or 0), min(float(query.get("wait", "15") or 15), 25))
        if path == "/api/packages":
            return {"packages": list_packages()}
        if path == "/api/db":
            return browse_db(query.get("path", ""), query.get("table", ""))
        raise ApiError("Not found.", 404)

    def api_post(self, path, data):
        if path == "/api/file":
            return write_file(str(data.get("path", "")), str(data.get("text", "")))
        if path == "/api/new":
            return create(str(data.get("path", "")), bool(data.get("dir")))
        if path == "/api/rename":
            return rename(str(data.get("from", "")), str(data.get("to", "")))
        if path == "/api/delete":
            return delete(str(data.get("path", "")))
        if path == "/api/run":
            relative = str(data.get("path", ""))
            if "text" in data:
                write_file(relative, str(data["text"]))
            full = safe_path(relative)
            if not os.path.isfile(full):
                raise ApiError("No such file.", 404)
            ext = os.path.splitext(full)[1].lower()
            if ext in (".html", ".htm"):
                return {"open": "/view/" + rel(full)}
            if ext == ".sql":
                with open(full, encoding="utf-8", errors="replace") as handle:
                    return {"sql": run_sql(full, handle.read())}
            return {"id": start_proc(runner_for(full), os.path.dirname(full), os.path.basename(full))}
        if path == "/api/stdin":
            get_proc(data.get("id", "")).write(str(data.get("text", "")))
            return {}
        if path == "/api/kill":
            get_proc(data.get("id", "")).kill()
            return {}
        if path == "/api/check":
            return check_syntax(str(data.get("path", "")), str(data.get("text", "")))
        if path == "/api/console":
            return {"id": console(str(data.get("kind", "")), str(data.get("command", "")), str(data.get("dir", "")))}
        if path == "/api/upload":
            return upload(str(data.get("path", "")), str(data.get("data", "")))
        if path == "/api/complete":
            return complete(str(data.get("path", "")), str(data.get("text", "")), int(data.get("line", 1)), int(data.get("column", 0)))
        if path == "/api/pip":
            name = str(data.get("name", "")).strip()
            if data.get("action") == "uninstall":
                return {"id": uninstall_package(name)}
            return {"id": install_package(name)}
        if path == "/api/full-ide":
            pocketcode = which("pocketcode")
            if not pocketcode:
                raise ApiError("The full IDE is not installed.")
            return {"id": start_proc([pocketcode, "start"], ROOT, "pocketcode start")}
        raise ApiError("Not found.", 404)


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
    global ROOT, PORT
    parser = argparse.ArgumentParser(description="PocketCode Lite")
    parser.add_argument("--port", type=int, default=int(os.environ.get("POCKETCODE_LITE_PORT", "8081")))
    parser.add_argument("--root", default=os.environ.get("POCKETCODE_PROJECTS", os.path.join(os.path.expanduser("~"), "projects")))
    parser.add_argument("--samples", default=os.path.join(os.path.dirname(HERE), "samples"))
    arguments = parser.parse_args()
    PORT = arguments.port
    root = os.path.abspath(os.path.expanduser(arguments.root))
    ROOT = root
    first_run(arguments.samples)
    ROOT = os.path.realpath(root)
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    ThreadingHTTPServer.daemon_threads = True
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("PocketCode Lite: http://127.0.0.1:%d   projects: %s" % (PORT, ROOT), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
