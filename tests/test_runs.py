"""Runs that nobody watches, and the phone's wake lock. Run: python3 -m unittest discover -s tests"""
import os
import shutil
import stat
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_security import load_server_module  # noqa: E402


class Runs(unittest.TestCase):
    def setUp(self):
        self.server = load_server_module()
        self.top = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.top, True)
        self.server.ROOT = os.path.realpath(self.top)
        self.server.IDLE_SECONDS = 1.0
        self.server.REAP_EVERY = 0.2

    def wait_done(self, proc, seconds):
        end = time.time() + seconds
        while time.time() < end and not proc.done:
            time.sleep(0.1)
        return proc.done

    def test_unwatched_run_is_stopped(self):
        key = self.server.start_proc(["sleep", "30"], self.top, "sleep")
        proc = self.server.get_proc(key)
        self.assertTrue(self.wait_done(proc, 6), "an unwatched run kept running")
        self.assertIn("nobody", proc.read(0, 0)["text"])

    def test_package_install_is_not_stopped(self):
        """pip and pkg keep going while the page is away: stopping them half-way breaks things."""
        key = self.server.start_proc(["sleep", "30"], self.top, "pip install x", idle_limit=False)
        proc = self.server.get_proc(key)
        time.sleep(2.5)
        self.assertFalse(proc.done)
        proc.kill()
        self.assertTrue(self.wait_done(proc, 5))

    def test_watched_run_keeps_running(self):
        key = self.server.start_proc(["sleep", "30"], self.top, "sleep")
        proc = self.server.get_proc(key)
        end = time.time() + 3
        while time.time() < end:
            proc.read(0, 0.3)   # the page's long poll
        self.assertFalse(proc.done, "a watched run was stopped")
        proc.kill()
        self.assertTrue(self.wait_done(proc, 5))

    def test_wake_lock_only_while_running(self):
        self.server.IDLE_SECONDS = 60
        bin_dir = os.path.join(self.top, "bin")
        os.makedirs(bin_dir)
        log = os.path.join(self.top, "wake.log")
        for name in ("termux-wake-lock", "termux-wake-unlock"):
            path = os.path.join(bin_dir, name)
            with open(path, "w") as handle:
                handle.write("#!/bin/sh\necho %s >> '%s'\n" % (name, log))
            os.chmod(path, stat.S_IRWXU)
        old_path = os.environ["PATH"]
        os.environ["PATH"] = bin_dir + os.pathsep + old_path
        self.addCleanup(os.environ.__setitem__, "PATH", old_path)
        first = self.server.get_proc(self.server.start_proc(["sleep", "0.6"], self.top, "a"))
        second = self.server.get_proc(self.server.start_proc(["sleep", "1.2"], self.top, "b"))
        self.assertTrue(self.wait_done(first, 5))
        time.sleep(0.3)
        with open(log) as handle:
            self.assertEqual(handle.read(), "termux-wake-lock\n", "unlocked while a run was still going")
        self.assertTrue(self.wait_done(second, 5))
        time.sleep(0.5)
        with open(log) as handle:
            self.assertEqual(handle.read(), "termux-wake-lock\ntermux-wake-unlock\n")

    def test_no_wake_lock_commands_is_fine(self):
        old_path = os.environ["PATH"]
        os.environ["PATH"] = "/usr/bin:/bin"
        self.addCleanup(os.environ.__setitem__, "PATH", old_path)
        proc = self.server.get_proc(self.server.start_proc(["true"], self.top, "t"))
        self.assertTrue(self.wait_done(proc, 5))
        self.assertEqual(proc.code, 0)


if __name__ == "__main__":
    unittest.main()
