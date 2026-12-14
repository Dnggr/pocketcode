"""The editor server's /api/info version field. Run: python3 -m unittest discover -s tests"""
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def info(server_py):
    """Start server_py on a temp projects folder and return its /api/info."""
    root = tempfile.mkdtemp()
    state = tempfile.mkdtemp()
    port = free_port()
    proc = subprocess.Popen(["python3", server_py, "--port", str(port), "--preview-port", str(free_port()),
                             "--root", root, "--state-dir", state],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                with open(os.path.join(state, "token")) as handle:
                    token = handle.read().strip()
                request = urllib.request.Request("http://127.0.0.1:%d/api/info" % port,
                                                 headers={"X-PocketCode": "1", "X-PocketCode-Token": token})
                with urllib.request.urlopen(request, timeout=2) as answer:
                    return json.load(answer)
            except OSError:
                time.sleep(0.1)
        raise AssertionError("server did not start")
    finally:
        proc.kill()
        proc.wait()
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(state, ignore_errors=True)


class Version(unittest.TestCase):
    def copy_of_lite(self):
        where = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, where, True)
        shutil.copytree(os.path.join(REPO, "lite"), os.path.join(where, "lite"),
                        ignore=shutil.ignore_patterns("__pycache__", "VERSION"))
        return os.path.join(where, "lite")

    def test_version_from_file(self):
        lite = self.copy_of_lite()
        with open(os.path.join(lite, "VERSION"), "w") as handle:
            handle.write("abc1234 2026-12-01\n")
        self.assertEqual(info(os.path.join(lite, "server.py"))["version"], "abc1234 2026-12-01")

    def test_version_unknown(self):
        lite = self.copy_of_lite()
        self.assertEqual(info(os.path.join(lite, "server.py"))["version"], "")

    def test_version_from_git(self):
        head = subprocess.run(["git", "-C", REPO, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
        self.assertTrue(info(os.path.join(REPO, "lite", "server.py"))["version"].startswith(head))


if __name__ == "__main__":
    unittest.main()
