"""Saving files, SQL results and compiled programs: nothing lost, nothing stale.
Run: python3 -m unittest discover -s tests"""
import base64
import os
import resource
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_security import load_server_module  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.server = load_server_module()
        self.top = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.top, True)
        self.server.ROOT = self.top

    def put(self, name, text):
        full = os.path.join(self.top, name)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        return full

    def get(self, name):
        with open(os.path.join(self.top, name), encoding="utf-8", newline="") as handle:
            return handle.read()

    def almost_full(self, size):
        """No file can grow past size bytes: the nearest thing to a full disk."""
        old = resource.getrlimit(resource.RLIMIT_FSIZE)
        resource.setrlimit(resource.RLIMIT_FSIZE, (size, old[1]))
        self.addCleanup(resource.setrlimit, resource.RLIMIT_FSIZE, old)


class Saving(Base):
    def test_half_an_emoji_does_not_stop_saving(self):
        self.server.write_file("a.py", "x = '\ud83d'\n")
        self.assertEqual(self.get("a.py"), "x = '?'\n")

    def test_full_disk_keeps_the_old_file(self):
        self.put("a.py", "old\n")
        self.almost_full(1000)
        with self.assertRaises(OSError):
            self.server.write_file("a.py", "y" * 5000)
        self.assertEqual(self.get("a.py"), "old\n")
        self.assertEqual(os.listdir(self.top), ["a.py"], "a temporary file was left behind")

    def test_full_disk_leaves_no_cut_import_or_lab(self):
        self.almost_full(1000)
        with self.assertRaises(OSError):
            self.server.upload("photo.bin", base64.b64encode(b"z" * 5000).decode())
        self.assertEqual(os.listdir(self.top), [])
        lab = {"id": "abc", "file": "a.py", "starter": "x = 1\n" * 1000, "tests": [{"name": "n", "stdout": "x"}]}
        self.server.download_lab = lambda lab_id: lab
        with self.assertRaises(OSError):
            self.server.open_lab("abc")
        # A cut starter would stay for ever: an existing lab file is never written again.
        self.assertEqual(os.listdir(os.path.join(self.top, "labs", "abc")), [])

    def test_full_disk_zip_says_so(self):
        self.put("a.bin", "")
        with open(os.path.join(self.top, "a.bin"), "wb") as handle:
            handle.write(os.urandom(200000))
        self.almost_full(100000)
        with self.assertRaisesRegex(self.server.ApiError, "not enough free space"):
            self.server.make_zip("")

    def test_saving_the_same_text_leaves_the_file_alone(self):
        full = self.put("a.py", "x = 1\n")
        before = os.stat(full)
        self.server.write_file("a.py", "x = 1\n")
        after = os.stat(full)
        self.assertEqual((before.st_ino, before.st_mtime_ns), (after.st_ino, after.st_mtime_ns))

    def test_line_endings(self):
        self.put("windows.txt", "a\r\nb\r\n")
        self.put("mixed.sh", "echo 1\necho 2\r\necho 3\necho 4\n")
        self.assertTrue(self.server.read_file("windows.txt")["crlf"])
        opened = self.server.read_file("mixed.sh")
        self.server.write_file("mixed.sh", opened["text"] + "echo 5\n", opened["crlf"], opened["stamp"])
        self.assertEqual(self.get("mixed.sh"), "echo 1\necho 2\necho 3\necho 4\necho 5\n")


class Sql(Base):
    def test_not_saved_is_never_reported_as_ok(self):
        full = self.put("shop.sql", "")
        self.server.run_sql(full, "create table t (a unique); insert into t values (1);")
        # A program that is still reading keeps SQLite from saving.
        other = sqlite3.connect(os.path.join(self.top, "shop.db"))
        self.addCleanup(other.close)
        other.execute("begin")
        other.execute("select * from t").fetchall()
        results = self.server.run_sql(full, "insert into t values (2); select count(*) from t;")["results"]
        self.assertIn("Nothing was saved: another program", results[-1]["error"])
        self.assertFalse([r for r in results if "message" in r], "a statement still says OK")
        other.rollback()
        results = self.server.run_sql(full, "insert into t values (3); insert or rollback into t values (1);")["results"]
        self.assertIn("Nothing was saved", results[-1]["error"])
        self.assertEqual(self.server.run_sql(full, "select a from t")["results"][0]["rows"], [[1]])

    def test_an_error_keeps_what_ran_before_it(self):
        full = self.put("shop.sql", "")
        results = self.server.run_sql(full, "create table t (a unique); insert into t values (1); insert into t values (1);")["results"]
        self.assertEqual([("error" in r) for r in results], [False, False, True])
        self.assertEqual(self.server.run_sql(full, "select a from t")["results"][0]["rows"], [[1]])

    def test_database_that_cannot_be_opened(self):
        full = self.put("d.sql", "select 1;")
        os.mkdir(os.path.join(self.top, "d.db"))
        with self.assertRaisesRegex(self.server.ApiError, "Cannot open the database file d.db"):
            self.server.run_sql(full, "select 1;")


class SqlScripts(Base):
    def run_sql(self, text, name="s.sql"):
        return self.server.run_sql(self.put(name, text), text)["results"]

    def test_dot_command_after_a_comment(self):
        """The statement after it was swallowed with it, in a run and in a lab's Check."""
        text = "-- show the tables\n/* all\nof them */\n.tables\nSELECT 1;\nSELECT 2;\n"
        self.assertEqual(self.server.split_sql(text), [".tables", "SELECT 1;", "SELECT 2;"])
        results = self.run_sql(text)
        self.assertIn("Dot commands", results[0]["error"])
        self.assertEqual([r["rows"] for r in results[1:]], [[[1]], [[2]]])
        lab = self.server.sql_lab_test("-- mine\n.headers on\nCREATE TABLE t (a);\nINSERT INTO t VALUES (7);\n",
                                       {"query": "SELECT a FROM t", "rows": [[7]]})
        self.assertTrue(lab["pass"], lab)
        # A dot at the start of a line inside a statement, a string or a comment is not a command.
        for text in ("SELECT 1\n.5;", "SELECT 'a\n.b';", "/* x\n.y */ SELECT 1;", "SELECT 1 -- c\n.0;"):
            self.assertEqual(self.server.split_sql(text), [text])

    def test_triggers_cases_comments_and_strings(self):
        trigger = ("CREATE TRIGGER tr AFTER INSERT ON a BEGIN\n  -- a note; with a semicolon\n"
                   "  INSERT INTO log VALUES (CASE WHEN new.x > 1 THEN 'big; END;' ELSE 'small' END);\n"
                   "  UPDATE a SET x = CASE x WHEN 1 THEN 2 ELSE x END;\nEND;")
        results = self.run_sql("CREATE TABLE a (x); CREATE TABLE log (m);\n%s INSERT INTO a VALUES (5); SELECT m FROM log; -- end; really\nSELECT ';--' /* ; */;" % trigger)
        self.assertEqual([r for r in results if "error" in r], [])
        self.assertEqual([r["rows"] for r in results if "rows" in r], [[["big; END;"]], [[";--"]]])

    def test_begin_without_commit_is_said(self):
        self.run_sql("CREATE TABLE t (x);")
        results = self.run_sql("BEGIN; INSERT INTO t VALUES (1);")
        self.assertIn("Nothing after BEGIN was saved", results[-1]["error"])
        self.assertEqual(self.run_sql("SELECT count(*) FROM t;")[0]["rows"], [[0]])
        for text, count in (("BEGIN; INSERT INTO t VALUES (1); COMMIT;", 1), ("BEGIN; INSERT INTO t VALUES (2); ROLLBACK;", 1)):
            self.assertEqual([r for r in self.run_sql(text) if "error" in r], [])
            self.assertEqual(self.run_sql("SELECT count(*) FROM t;")[0]["rows"], [[count]])

    def test_drop_after_a_long_result(self):
        results = self.run_sql("CREATE TABLE big (x);\nWITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 900) INSERT INTO big SELECT n FROM c;\n"
                               "SELECT * FROM big;\nDROP TABLE big;\nSELECT 'after';")
        self.assertEqual([r for r in results if "error" in r], [])
        self.assertTrue(results[2]["more"])
        self.assertEqual(results[-1]["rows"], [["after"]])

    def test_real_numbers_stay_real(self):
        cells = self.run_sql("SELECT 4 / 2, 4 / 2.0, 1.5, 1e20, '2.0';")[0]["rows"][0]
        self.assertEqual(cells, [2, {"number": "2.0"}, 1.5, 1e20, "2.0"])
        # Labs compare plain values: 2.0 there equals 2, as before.
        self.assertTrue(self.server.sql_lab_test("CREATE TABLE t (a);", {"query": "SELECT 4 / 2.0", "rows": [[2]]})["pass"])

    def test_half_an_emoji_in_a_selection(self):
        self.assertEqual(self.server.run_sql(self.put("e.sql", ""), "SELECT '\ud83d';")["results"][0]["rows"], [["?"]])


class Compiled(Base):
    def test_a_changed_included_file_compiles_again(self):
        full = self.put("main.c", '#include <stdio.h>\n#include "util.c"\n#  include "lib/a.h"\nint main(void) { return 0; }\n')
        self.put("lib/a.h", '#include "b.h"\n')
        for name in ("util.c", "lib/a.h", "lib/b.h"):
            before = self.server.compiled_program("cc", full)[0]
            self.assertEqual(self.server.compiled_program("cc", full)[0], before)
            self.put(name, '#include "../main.c"\n#include "b.h"\n// changed\n')   # going round in circles is fine
            self.assertNotEqual(self.server.compiled_program("cc", full)[0], before, name)


class Typing(Base):
    def run_text(self, text):
        self.put("p.py", text)
        return self.server.get_proc(self.server.start_proc([sys.executable, "p.py"], self.top, "p", terminal=True))

    def wait_done(self, proc, seconds=10):
        end = time.time() + seconds
        while time.time() < end and not proc.done:
            time.sleep(0.05)
        return proc.done

    def test_long_input_arrives_whole(self):
        proc = self.run_text("import sys\nprint(len(sys.stdin.read()))\n")
        proc.write("abcdefg\n" * 20000)
        proc.end_input()
        self.assertTrue(self.wait_done(proc))
        self.assertIn("160000", proc.read(0, 0)["text"])

    def test_input_nobody_reads_does_not_hang(self):
        proc = self.run_text("import time\ntime.sleep(60)\n")
        started = time.time()
        proc.write("abcdefg\n" * 20000)
        proc.end_input()
        self.assertLess(time.time() - started, 1)
        time.sleep(0.5)
        proc.kill()
        self.assertTrue(self.wait_done(proc))
        time.sleep(1.5)
        self.assertIsNone(proc.master, "the terminal was never closed")
        self.assertFalse(proc.typist.is_alive())


class Pager(Base):
    """git log and git diff must print and end, not wait in a pager ("Press RETURN")."""

    SCRIPT = ("export HOME=$PWD GIT_CONFIG_NOSYSTEM=1\ngit init -q r && cd r\nseq 1 200 > a.txt\ngit add a.txt\n"
              "git -c user.name=t -c user.email=t@example.com commit -qm first\nseq 201 400 > a.txt\n"
              "git log -p\ngit diff\necho \"pagers: $PAGER $GIT_PAGER\"\n")

    @unittest.skipUnless(shutil.which("git") and shutil.which("less"), "needs git and less")
    def test_run(self):
        self.put("g.sh", self.SCRIPT)
        proc = self.server.get_proc(self.server.start_proc(["bash", "./g.sh"], self.top, "g", terminal=True))
        self.addCleanup(proc.kill)
        end = time.time() + 10
        while time.time() < end and not proc.done:
            time.sleep(0.05)
        text = proc.read(0, 0)["text"]
        self.assertTrue(proc.done, "waits in a pager: " + text[-80:])
        self.assertIn("+400", text)
        self.assertIn("pagers: cat cat", text)

    def test_lab_check(self):
        self.put("g.sh", 'echo "$PAGER $GIT_PAGER"\n')
        test = {"stdin": "", "args": [], "stdout": "cat cat\n"}
        self.assertTrue(self.server.run_lab_test(["bash", "./g.sh"], self.top, test)["pass"])


class Finished(Base):
    def test_finished_runs_are_listed(self):
        key = self.server.start_proc(["true"], self.top, "quick")
        end = time.time() + 5
        while time.time() < end and not self.server.get_proc(key).done:
            time.sleep(0.05)
        self.assertIn({"id": key, "title": "quick"}, self.server.finished_procs())
        self.assertEqual(self.server.running_procs(), [])


if __name__ == "__main__":
    unittest.main()
