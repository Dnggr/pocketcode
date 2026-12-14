"""PocketCode self-test: runs every language through the editor that is running on this device.

    pocketcode selftest

It talks to the editor's own API (the same one the page uses), in a scratch folder inside the
projects folder that is deleted afterwards, and prints one PASS/FAIL line per check with timings.
Paste the whole report back to whoever is helping you.
"""
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8081
BASE = "http://127.0.0.1:%d" % PORT
# The editor's key: pocketcode passes the file; by hand it is the usual place.
TOKEN_FILE = sys.argv[2] if len(sys.argv) > 2 else os.path.join(
    os.environ.get("POCKETCODE_STATE") or os.path.join(os.path.expanduser("~"), ".local", "state", "pocketcode"), "token")


def read_token():
    try:
        with open(TOKEN_FILE, encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


TOKEN = read_token()
FOLDER = "pocketcode-selftest"   # not hidden: the preview port refuses hidden folders
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
results = []


def call(path, data=None, timeout=30):
    headers = {"X-PocketCode": "1", "Origin": BASE, "X-PocketCode-Token": TOKEN}
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(BASE + path, data=body, headers=headers)
    try:
        with OPENER.open(request, timeout=timeout) as answer:
            raw = answer.read()
            kind = answer.headers.get("Content-Type", "")
            return json.loads(raw.decode("utf-8")) if "json" in kind else raw
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8")).get("error", "")
        except Exception:
            message = ""
        raise RuntimeError("HTTP %d %s" % (error.code, message))


def check(name, passed, detail=""):
    results.append((name, bool(passed)))
    line = ("[PASS] " if passed else "[FAIL] ") + name
    if detail and (not passed or detail.startswith("(")):
        line += "  " + detail
    print(line, flush=True)


def write(name, text):
    call("/api/file", {"path": FOLDER + "/" + name, "text": text})


def run(name, text=None, inputs=(), args="", timeout=180):
    """Run a file; feed `inputs` line by line; return (output, exit code, seconds)."""
    data = {"path": FOLDER + "/" + name, "args": args}
    if text is not None:
        data["text"] = text
    started = time.time()
    answer = call("/api/run", data)
    if "id" not in answer:
        return answer, None, time.time() - started
    proc, position, output = answer["id"], 0, ""
    pending = list(inputs)
    while True:
        part = call("/api/proc?id=%s&from=%d&wait=%d" % (proc, position, 2 if pending else 10), timeout=40)
        output += part["text"]
        position = part["next"]
        if part["done"]:
            return output, part["code"], time.time() - started
        if pending:
            call("/api/stdin", {"id": proc, "text": pending.pop(0) + "\n"})
        if time.time() - started > timeout:
            call("/api/kill", {"id": proc})
            return output + "\n[self-test: gave up after %d s]" % timeout, None, time.time() - started


def safely(name, function):
    try:
        function()
    except Exception as error:   # one broken language must not stop the rest
        check(name, False, "%s: %s" % (type(error).__name__, error))


def version(command):
    try:
        out = subprocess.run(command, capture_output=True, text=True, timeout=20)
        return (out.stdout or out.stderr).strip().splitlines()[0]
    except Exception:
        return "not found"


def android_version():
    try:
        return subprocess.run(["getprop", "ro.build.version.release"], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        return ""


def python_tests():
    out, code, secs = run("hello.py", 'print("Hello from Python")\n')
    check("Python: runs", "Hello from Python" in out and code == 0, "(%.1f s) %r" % (secs, out[-200:]))
    out, code, _ = run("ask.py", 'name = input("Name? ")\nprint("Hi", name)\n', inputs=["Ana"])
    check("Python: input()", "Hi Ana" in out, repr(out[-200:]))
    out, code, _ = run("boom.py", "print(1 / 0)\n")
    check("Python: error gives exit code 1 and a traceback", code == 1 and "ZeroDivisionError" in out, repr(out[-200:]))
    out, code, _ = run("std.py", "import math, json, csv, sqlite3, random, datetime, re, urllib.request\nprint('stdlib', math.sqrt(16))\n")
    check("Python: standard library", "stdlib 4.0" in out, repr(out[-200:]))
    out, code, _ = run("tdb.py", "import tinydb\nprint('tinydb ok')\n")
    check("Python: tinydb installed", "tinydb ok" in out, "fix: pip install tinydb")
    errors = call("/api/check", {"path": FOLDER + "/x.py", "text": 'print("open\n'}).get("errors", [])
    check("Python: syntax check while typing", bool(errors), repr(errors))


def javascript_tests():
    out, code, secs = run("hello.js", 'console.log("Hello from JavaScript");\n')
    check("JavaScript: runs", "Hello from JavaScript" in out and code == 0, "(%.1f s) %r" % (secs, out[-200:]))
    out, code, _ = run("ask.js", 'const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });\n'
                       'rl.question("Name? ", (n) => { console.log("Hi " + n); rl.close(); });\n', inputs=["Ben"])
    check("JavaScript: input (readline)", "Hi Ben" in out, repr(out[-200:]))
    out, code, _ = run("boom.js", "undefinedThing();\n")
    check("JavaScript: error gives exit code and message", code == 1 and "ReferenceError" in out, repr(out[-200:]))


def c_tests():
    source = '#include <stdio.h>\n#include <math.h>\nint main(void) { char n[40]; printf("Name? "); fflush(stdout);\n' \
             'if (scanf("%39s", n) == 1) printf("Hi %s %.2f\\n", n, sqrt(2.0)); return 0; }\n'
    out, code, first = run("hello.c", source, inputs=["Cara"])
    check("C: compiles and runs, scanf, math.h", "Hi Cara 1.41" in out and code == 0, "(first run with compiling: %.1f s) %r" % (first, out[-300:]))
    out, code, again = run("hello.c", inputs=["Dan"])
    check("C: unchanged file runs again without compiling", "Hi Dan" in out and "Compiling" not in out, "(%.1f s) %r" % (again, out[-200:]))
    out, code, _ = run("bad.c", "int main(void) {\n  return x;\n}\n")
    check("C: compile error shows the line", code not in (0, None) and "bad.c:2" in out, repr(out[-300:]))


def cpp_tests():
    source = '#include <iostream>\n#include <vector>\n#include <algorithm>\nint main() { std::vector<int> v{3, 1, 2};\n' \
             'std::sort(v.begin(), v.end()); for (int x : v) std::cout << x; std::cout << std::endl; }\n'
    out, code, secs = run("hello.cpp", source)
    check("C++: compiles and runs (vector, sort)", "123" in out and code == 0, "(first run with compiling: %.1f s) %r" % (secs, out[-300:]))


def shell_tests():
    out, code, _ = run("ask.sh", 'read -r name\necho "Hi $name"\nexit 3\n', inputs=["Eve"])
    check("Shell: read input, exit code", "Hi Eve" in out and code == 3, repr(out[-200:]) + " code %s" % code)


def sql_tests():
    answer = call("/api/run", {"path": FOLDER + "/shop.sql",
                               "text": "CREATE TABLE IF NOT EXISTS t (name TEXT);\nDELETE FROM t;\nINSERT INTO t VALUES ('Ada');\nSELECT name FROM t;\n"})
    rows = [r for r in answer.get("sql", {}).get("results", []) if r.get("rows")]
    check("SQL: runs and returns rows", rows and rows[-1]["rows"][0][0] == "Ada", json.dumps(answer)[:300])
    answer = call("/api/run", {"path": FOLDER + "/shop.sql", "text": "SELECT * FROM nosuchtable;\n"})
    check("SQL: errors are reported", "no such table" in json.dumps(answer), json.dumps(answer)[:300])


def web_tests():
    answer = call("/api/run", {"path": FOLDER + "/page.html", "text": "<!doctype html><h1>Hello</h1>\n"})
    address = answer.get("open", "")
    page = b""
    try:
        with OPENER.open(address, timeout=10) as reply:
            page = reply.read()
    except Exception as error:
        page = str(error).encode()
    check("HTML: opens on the preview port", b"<h1>Hello</h1>" in page, address + " " + repr(page[:120]))
    # What Chrome and Brave send for a page the PocketCode app hands to them.
    request = urllib.request.Request(address, headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"})
    try:
        with OPENER.open(request, timeout=10) as reply:
            page = reply.read()
    except Exception as error:
        page = str(error).encode()
    check("HTML: opens when the app hands it to the browser", b"<h1>Hello</h1>" in page, repr(page[:120]))
    answer = call("/api/format", {"path": FOLDER + "/a.json", "text": '{"a":1,"b":[1,2]}'})
    check("JSON: Format", '\n  "a": 1' in json.dumps(answer.get("text", answer)) or '"a": 1' in str(answer), str(answer)[:200])


def file_tests():
    data = call("/zip/" + FOLDER)
    check("Backup: zip of a folder (uses the temporary folder)", isinstance(data, bytes) and data[:2] == b"PK", repr(data[:80]))


def main():
    print("PocketCode self-test")
    print("Device: %s %s, Android %s" % (platform.system(), platform.machine(), android_version() or "-"))
    print("Python %s | node %s | clang %s" % (platform.python_version(), version(["node", "--version"]),
                                               version([shutil.which("clang") or shutil.which("gcc") or "cc", "--version"])))
    try:
        health = call("/healthz")
    except Exception as error:
        print("[FAIL] The editor is not answering at %s (%s). Run: pocketcode start" % (BASE, error))
        return 1
    check("Editor answers at %s" % BASE, health.get("app") == "pocketcode-lite")
    try:
        call("/api/info")
    except Exception as error:
        print("[FAIL] The editor did not accept its key from %s (%s). Run: pocketcode restart" % (TOKEN_FILE, error))
        return 1
    call("/api/delete", {"path": FOLDER}) if folder_exists() else None
    call("/api/new", {"path": FOLDER, "dir": True})
    started = time.time()
    for name, function in (("Python", python_tests), ("JavaScript", javascript_tests), ("C", c_tests), ("C++", cpp_tests),
                           ("Shell", shell_tests), ("SQL", sql_tests), ("HTML/JSON", web_tests), ("Files", file_tests)):
        safely(name, function)
    try:
        call("/api/delete", {"path": FOLDER})
    except Exception:
        pass
    passed = sum(1 for _, ok in results if ok)
    print()
    print("%d of %d passed in %.0f s." % (passed, len(results), time.time() - started))
    if passed != len(results):
        print("Copy everything above and send it, so the failures can be fixed.")
    return 0 if passed == len(results) else 1


def folder_exists():
    try:
        call("/api/tree?path=" + FOLDER)
        return True
    except Exception:
        return False


if __name__ == "__main__":
    sys.exit(main())
