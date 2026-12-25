"""The pocketcode command (bin/pocketcode). Run: python3 -m unittest discover -s tests"""
import os
import shutil
import subprocess
import sys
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



def free_port():
    """A port whose next one, the preview's, is free too. Below 32768: outgoing connections take
    theirs from above it, and one could grab the port between this check and the start."""
    import random
    import socket
    for _ in range(200):
        port = random.randrange(20000, 32000)
        try:
            with socket.socket() as a, socket.socket() as b:
                a.bind(("127.0.0.1", port))
                b.bind(("127.0.0.1", port + 1))
            return port
        except OSError:
            continue
    raise RuntimeError("no two free ports next to each other")


class Key(unittest.TestCase):
    """pocketcode url prints the address with the key; the app registers its own key."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.home, True)
        self.state = os.path.join(self.home, ".local", "state", "pocketcode")
        os.environ["POCKETCODE_LITE_PORT"] = str(free_port())   # nothing answers there
        self.addCleanup(os.environ.pop, "POCKETCODE_LITE_PORT", None)

    def test_url(self):
        code, out = run(["url"], self.home)
        self.assertEqual(code, 1)
        self.assertIn("pocketcode start", out)
        os.makedirs(self.state)
        with open(os.path.join(self.state, "token"), "w") as handle:
            handle.write("k" * 43 + "\n")
        port = os.environ["POCKETCODE_LITE_PORT"]
        code, out = run(["url"], self.home)
        self.assertEqual((code, out.strip()), (0, "http://127.0.0.1:%s/?token=%s" % (port, "k" * 43)))
        code, out = run(["url", "py-greeting"], self.home)
        self.assertEqual(out.strip(), "http://127.0.0.1:%s/?token=%s#lab=py-greeting" % (port, "k" * 43))
        code, out = run(["url", "../x"], self.home)
        self.assertEqual(code, 1)

    def test_start_prints_address_with_key(self):
        share = os.path.join(self.home, ".local", "share", "pocketcode")
        os.makedirs(share)
        os.symlink(os.path.join(REPO, "lite"), os.path.join(share, "lite"))
        os.makedirs(os.path.join(self.home, "projects"))
        self.addCleanup(run, ["stop"], self.home)
        code, out = run(["start"], self.home)
        self.assertEqual(code, 0, out)
        with open(os.path.join(self.state, "token")) as handle:
            token = handle.read().strip()
        self.assertIn("Open: http://127.0.0.1:%s/?token=%s" % (os.environ["POCKETCODE_LITE_PORT"], token), out)
        self.assertEqual(os.stat(os.path.join(self.state, "token")).st_mode & 0o777, 0o600)
        code, again = run(["start"], self.home)
        self.assertIn("already running", again)
        self.assertIn("?token=" + token, again)
        code, out = run(["stop"], self.home)
        self.assertIn("stopped", out)
        # Two at once (the app and you): one starts it, the other sees that it runs.
        both = [subprocess.Popen(["bash", CLI, "start"], env=dict(os.environ, HOME=self.home), stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, text=True) for _ in range(2)]
        for proc in both:
            out = proc.communicate(timeout=60)[0]
            self.assertEqual(proc.returncode, 0, out)
        code, out = run(["stop"], self.home)
        self.assertIn("stopped", out)
        code, out = run(["start"], self.home)   # a restart keeps the key: open tabs stay signed in
        self.assertIn("?token=" + token, out)

    def test_app_token_registered(self):
        app = "a" * 40
        run(["lite", "--app-token", app], self.home)   # the start itself fails here: not installed
        path = os.path.join(self.state, "app-tokens")
        with open(path) as handle:
            self.assertEqual(handle.read(), app + "\n")
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        run(["lite", "--app-token", app], self.home)
        for n in range(6):
            run(["lite", "--app-token", "%s%d" % ("b" * 40, n)], self.home)
        with open(path) as handle:
            kept = handle.read().split()
        self.assertEqual(kept, ["%s%d" % ("b" * 40, n) for n in range(1, 6)])
        for bad in ("short", "x" * 40 + ";rm", ""):
            code, out = run(["lite", "--app-token", bad], self.home)
            self.assertEqual(code, 1, bad)
            self.assertIn("key PocketCode does not accept", out)



class SlowEditor(unittest.TestCase):
    """start must not kill an editor that is alive but slow to answer; only restart does."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.home, True)
        self.port = free_port()
        os.environ["POCKETCODE_LITE_PORT"] = str(self.port)
        self.addCleanup(os.environ.pop, "POCKETCODE_LITE_PORT", None)
        os.environ["POCKETCODE_START_WAIT"] = "4"
        self.addCleanup(os.environ.pop, "POCKETCODE_START_WAIT", None)
        self.state = os.path.join(self.home, ".local", "state", "pocketcode")
        os.makedirs(self.state)
        share = os.path.join(self.home, ".local", "share", "pocketcode")
        os.makedirs(share)
        os.symlink(os.path.join(REPO, "lite"), os.path.join(share, "lite"))
        os.makedirs(os.path.join(self.home, "projects"))
        self.addCleanup(run, ["stop"], self.home)   # also when a test fails half-way

    def fake_editor(self, answer_after):
        """A process that looks like the editor (lite/server.py in its command line) and answers
        /healthz only after `answer_after` seconds (never when None)."""
        folder = os.path.join(self.home, "fake", "lite")
        os.makedirs(folder)
        script = os.path.join(folder, "server.py")
        with open(script, "w") as handle:
            handle.write(
                "import sys, time, http.server\n"
                "delay = float(sys.argv[2])\n"
                "time.sleep(delay if delay >= 0 else 3600)\n"
                "class H(http.server.BaseHTTPRequestHandler):\n"
                "    def do_GET(self):\n"
                "        body = b'{\"app\": \"pocketcode-lite\"}'\n"
                "        self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)\n"
                "    def log_message(self, *a): pass\n"
                "http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()\n")
        proc = subprocess.Popen(["python3", script, str(self.port), str(-1 if answer_after is None else answer_after)])
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        with open(os.path.join(self.state, "lite.pid"), "w") as handle:
            handle.write(str(proc.pid))
        return proc

    def test_slow_editor_is_waited_for(self):
        proc = self.fake_editor(answer_after=4)
        code, out = run(["start"], self.home)
        self.assertEqual(code, 0, out)
        self.assertIn("already running", out)
        self.assertIsNone(proc.poll(), "start killed a live editor")

    def test_stuck_editor_is_not_killed_by_start(self):
        proc = self.fake_editor(answer_after=None)
        code, out = run(["start"], self.home)
        self.assertEqual(code, 1, out)
        self.assertIn("pocketcode restart", out)
        self.assertIsNone(proc.poll(), "start killed a live editor")
        code, out = run(["restart"], self.home)   # restart does replace it
        self.assertEqual(code, 0, out)
        self.assertIsNotNone(proc.wait(timeout=15))
        self.assertIn("PocketCode started", out)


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
        # The fix it prints works.
        self.assertIn("lite/server.py", out)
        self.assertIn("git -C %s stash" % self.clone, out)
        git(self.clone, "stash")
        code, out = run(["update"], self.home)
        self.assertEqual(code, 0, out)
        self.assertIn("  - touch server", out)

    def test_offline(self):
        os.rename(os.path.join(self.top, "origin.git"), os.path.join(self.top, "away"))
        code, out = run(["update"], self.home)
        self.assertEqual(code, 1, out)
        self.assertIn("Is this device online?", out)
        self.assertNotIn("stash", out)

    def test_cut_off_update(self):
        self.push("one")
        lock = os.path.join(self.clone, ".git", "index.lock")
        open(lock, "w").close()
        code, out = run(["update"], self.home)
        self.assertEqual(code, 1, out)
        self.assertIn("rm -f %s && pocketcode update" % lock, out)

    def test_branch_that_is_gone(self):
        git(self.seed, "push", "-q", "origin", "main:old-branch")
        git(self.clone, "fetch", "-q")
        git(self.clone, "checkout", "-q", "old-branch")
        git(self.seed, "push", "-q", "origin", ":old-branch")
        code, out = run(["update"], self.home)
        self.assertEqual(code, 1, out)
        self.assertIn("checkout main && pocketcode update", out)


class Install(unittest.TestCase):
    """installer/install-linux.sh with apt-get and pip replaced by commands that do nothing, in a
    home folder with a space in its name."""

    def setUp(self):
        self.top = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.top, True)
        self.home = os.path.join(self.top, "my home")
        self.stubs = os.path.join(self.top, "stubs")
        os.makedirs(os.path.join(self.home, "projects"))
        os.makedirs(self.stubs)
        self.stub("apt-get", "exit 0")
        self.stub("sudo", 'exec "$@"')
        self.stub("python3", 'if [ "${2:-}" = pip ]; then exit 0; fi\nexec %s "$@"' % sys.executable)
        self.share = os.path.join(self.home, ".local", "share", "pocketcode")
        self.cli = os.path.join(self.home, ".local", "bin", "pocketcode")
        self.env = {k: v for k, v in os.environ.items() if k not in ("TERMUX_VERSION", "POCKETCODE_LITE_PORT")}
        self.env.update(HOME=self.home, PATH=self.stubs + ":" + os.environ["PATH"])
        self.addCleanup(self.run_cli, "stop")

    def stub(self, name, text):
        path = os.path.join(self.stubs, name)
        with open(path, "w") as handle:
            handle.write("#!/bin/bash\n%s\n" % text)
        os.chmod(path, 0o755)

    def install(self):
        done = subprocess.run(["bash", os.path.join(REPO, "installer", "install-linux.sh")], env=self.env,
                              capture_output=True, text=True, timeout=120)
        return done.returncode, done.stdout + done.stderr

    def run_cli(self, *arguments, **extra):
        if not os.path.exists(self.cli):
            return 1, ""
        done = subprocess.run([self.cli] + list(arguments), env=dict(self.env, **extra), capture_output=True, text=True, timeout=60)
        return done.returncode, done.stdout + done.stderr

    def pid(self):
        with open(os.path.join(self.home, ".local", "state", "pocketcode", "lite.pid")) as handle:
            return handle.read()

    def test_a_running_editor_is_restarted_on_its_port(self):
        code, out = self.install()
        self.assertEqual(code, 0, out)
        port = str(free_port())
        code, out = self.run_cli("start", POCKETCODE_LITE_PORT=port)
        self.assertEqual(code, 0, out)
        before = self.pid()
        code, out = self.install()   # an update
        self.assertEqual(code, 0, out)
        self.assertIn("restart PocketCode (loads the new version)", out)
        self.assertIn("running the new version", out)
        self.assertNotEqual(self.pid(), before)
        for command in ("status", "url"):   # without the port in the environment
            self.assertIn("http://127.0.0.1:%s/" % port, self.run_cli(command)[1])
        code, out = self.run_cli("start", POCKETCODE_LITE_PORT=str(free_port()))
        self.assertEqual(code, 1, out)
        self.assertIn("already running on port " + port, out)

    def test_full_disk_keeps_the_installed_version(self):
        code, out = self.install()
        self.assertEqual(code, 0, out)
        with open(os.path.join(self.share, "lite", "MINE"), "w"):
            pass
        for part in ("lite", "samples"):
            # cp copies one file and then finds the disk full.
            self.stub("cp", 'case "$*" in */%s\\ *) mkdir -p "${@: -1}"; echo "cp: No space left on device" >&2; exit 1 ;; esac\nexec %s "$@"'
                      % (part, shutil.which("cp")))
            code, out = self.install()
            self.assertEqual(code, 1, out)
            self.assertIn("could not install PocketCode", out)
            self.assertTrue(os.path.isfile(os.path.join(self.share, "lite", "server.py")), "the working editor is gone")
            self.assertTrue(os.path.isfile(os.path.join(self.share, "lite", "MINE")))
        os.remove(os.path.join(self.stubs, "cp"))
        code, out = self.install()
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(os.path.join(self.share, "lite", "MINE")))
        self.assertEqual(sorted(n for n in os.listdir(self.share) if n.startswith(("lite", "samples"))), ["lite", "samples"])


if __name__ == "__main__":
    unittest.main()
