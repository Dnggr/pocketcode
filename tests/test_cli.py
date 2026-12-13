"""The pocketcode command (bin/pocketcode). Run: python3 -m unittest discover -s tests"""
import os
import shutil
import subprocess
import tempfile
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.path.join(REPO, "bin", "pocketcode")


def run(args, home):
    env = {k: v for k, v in os.environ.items() if k != "TERMUX_VERSION"}
    env.update(HOME=home, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    done = subprocess.run(["bash", CLI] + args, env=env, capture_output=True, text=True, timeout=60)
    return done.returncode, done.stdout + done.stderr


class Help(unittest.TestCase):
    def test_help_lists_common_tasks(self):
        home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, home, True)
        code, out = run(["help"], home)
        self.assertEqual(code, 0)
        self.assertIn("Common tasks", out)
        self.assertIn("pocketcode update", out)
        self.assertIn("pocketcode restart, then pocketcode doctor", out)
        self.assertIn("pocketcode selftest", out)


if __name__ == "__main__":
    unittest.main()
