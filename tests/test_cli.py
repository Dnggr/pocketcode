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



def git(cwd, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    subprocess.run(["git", "-C", cwd] + list(args), check=True, capture_output=True, env=env)


class Update(unittest.TestCase):
    """A fake PocketCode source: a bare origin, the user's clone at ~/pocketcode with a stub
    installer, and a second clone that pushes new commits."""

    def setUp(self):
        self.top = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.top, True)
        self.home = os.path.join(self.top, "home")
        origin = os.path.join(self.top, "origin.git")
        seed = os.path.join(self.top, "seed")
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", origin], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", seed], check=True)
        os.makedirs(os.path.join(seed, "lite"))
        os.makedirs(os.path.join(seed, "installer"))
        open(os.path.join(seed, "lite", "server.py"), "w").close()
        with open(os.path.join(seed, "installer", "install-linux.sh"), "w") as handle:
            handle.write("echo INSTALLER RAN\n")
        git(seed, "add", ".")
        git(seed, "commit", "-q", "-m", "start")
        git(seed, "remote", "add", "origin", origin)
        git(seed, "push", "-q", "origin", "main")
        self.seed = seed
        self.clone = os.path.join(self.home, "pocketcode")
        os.makedirs(self.home)
        subprocess.run(["git", "clone", "-q", origin, self.clone], check=True)
        share = os.path.join(self.home, ".local", "share", "pocketcode")
        os.makedirs(share)
        with open(os.path.join(share, "repo-path"), "w") as handle:
            handle.write(self.clone)

    def push(self, *subjects, path="notes.txt"):
        for subject in subjects:
            with open(os.path.join(self.seed, path), "a") as handle:
                handle.write(subject + "\n")
            git(self.seed, "add", ".")
            git(self.seed, "commit", "-q", "-m", subject)
        git(self.seed, "push", "-q", "origin", "main")

    def test_no_changes(self):
        code, out = run(["update"], self.home)
        self.assertEqual(code, 0, out)
        self.assertIn("Nothing new since your last update.", out)
        self.assertIn("INSTALLER RAN", out)
        self.assertNotIn("What's new", out)

    def test_three_changes(self):
        self.push("one", "two", "three")
        code, out = run(["update"], self.home)
        self.assertEqual(code, 0, out)
        self.assertIn("What's new:\n  - three\n  - two\n  - one\n", out)
        self.assertIn("INSTALLER RAN", out)

    def test_many_changes(self):
        self.push(*["change %d" % i for i in range(20)])
        code, out = run(["update"], self.home)
        self.assertEqual(code, 0, out)
        self.assertEqual(out.count("\n  - "), 15, out)
        self.assertIn("  and 5 more", out)

    def test_pull_fails(self):
        self.push("touch server", path="lite/server.py")
        with open(os.path.join(self.clone, "lite", "server.py"), "w") as handle:
            handle.write("local edit\n")
        code, out = run(["update"], self.home)
        self.assertEqual(code, 1, out)
        self.assertIn("git pull in", out)
        self.assertNotIn("What's new", out)
        self.assertNotIn("INSTALLER RAN", out)

if __name__ == "__main__":
    unittest.main()
