"""Lab Check (lite/server.py check_lab), called the way PocketLearn's check-labs.py calls it.
Run: python3 -m unittest discover -s tests"""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_security import load_server_module  # noqa: E402

PY = sys.executable


class LabCheck(unittest.TestCase):
    def setUp(self):
        self.server = load_server_module()
        self.top = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.top, True)
        self.server.ROOT = os.path.realpath(self.top)

    def lab(self, source, tests, file="main.py", starter=""):
        lab = self.server.valid_lab({"id": "t-lab", "title": "T", "file": file, "starter": starter, "tests": tests}, "t-lab")
        folder = os.path.join(self.server.ROOT, "labs", "t-lab")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, ".lab.json"), "w") as handle:
            json.dump(lab, handle)
        with open(os.path.join(folder, file), "w") as handle:
            handle.write(source)
        return folder

    def test_passes(self):
        self.lab("print(input().upper())\n", [{"name": "a", "stdin": "hi\n", "stdout": "HI\n"}])
        result = self.server.check_lab("t-lab")
        self.assertEqual((result["passed"], result["total"]), (1, 1), result)

    def test_stops_after_a_test_that_runs_too_long(self):
        self.server.LAB_SECONDS = 1
        self.lab("import time\ntime.sleep(60)\n", [{"name": n, "stdin": "", "stdout": "x"} for n in ("one", "two", "three")])
        started = time.time()
        result = self.server.check_lab("t-lab")
        self.assertLess(time.time() - started, 4, "every test waited for its own timeout")
        self.assertEqual((result["passed"], result["total"]), (0, 3))
        first, *rest = result["results"]
        self.assertIn("Still running", first["note"])
        for skipped in rest:
            # What check-labs.py reads from every result.
            self.assertEqual((skipped["pass"], skipped["got"]), (False, ""))
            self.assertIn("Not run", skipped["note"])
            self.assertTrue(skipped["skipped"])
            self.assertEqual(skipped["expected"], "x")

    def test_program_that_never_reads_its_input(self):
        """It prints more than a pipe holds and never reads: writing the input must not block."""
        self.server.LAB_SECONDS = 5
        self.lab("import sys\nsys.stdout.write('y' * 300000)\n", [{"name": "big", "stdin": "z" * 2000000, "stdout": "y" * 300000}])
        started = time.time()
        result = self.server.check_lab("t-lab")
        self.assertLess(time.time() - started, 4)
        self.assertEqual(result["passed"], 1, result["results"][0]["note"])

    def test_error_output_is_capped(self):
        self.lab("import sys\nsys.stderr.write('e' * 5000000)\nsys.stderr.write('LAST')\nsys.exit(2)\n",
                 [{"name": "err", "stdin": "", "stdout": ""}])
        result = self.server.check_lab("t-lab")["results"][0]
        self.assertFalse(result["pass"])
        self.assertLessEqual(len(result["note"]), 1500)
        self.assertNotIn("LAST", result["note"], "more than the cap was kept")

    def test_stop_a_background_check(self):
        self.server.LAB_SECONDS = 30
        self.lab("import time\ntime.sleep(60)\n", [{"name": n, "stdin": "", "stdout": "x"} for n in ("one", "two")])
        key = self.server.start_lab_job("t-lab")
        job = self.server.get_lab_job(key)
        self.assertEqual(job.wait(0.5), {"done": False})
        job.stop.set()
        answer = job.wait(5)
        self.assertTrue(answer["done"])
        result = answer["result"]
        self.assertTrue(result["stopped"])
        self.assertEqual(result["results"][0]["note"], "Stopped.")
        self.assertIn("stopped", result["results"][1]["note"])

    def test_background_check_reports_errors(self):
        job = self.server.get_lab_job(self.server.start_lab_job("no-such-lab"))
        answer = job.wait(5)
        self.assertEqual(answer["status"], 404)
        with self.assertRaises(self.server.ApiError):
            self.server.start_lab_job("../bad")


    ENDLESS = "CREATE VIEW days AS WITH RECURSIVE d(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM d) SELECT n FROM d;"

    def test_sql_that_never_ends(self):
        self.server.LAB_SECONDS = 1
        self.lab(self.ENDLESS, [{"name": n, "query": "SELECT count(*) FROM days", "rows": [[7]]} for n in ("one", "two", "three")], file="days.sql")
        started = time.time()
        first, *rest = self.server.check_lab("t-lab")["results"]
        self.assertLess(time.time() - started, 3, "every test waited for its own timeout")
        self.assertIn("Still running after 1 seconds", first["note"])
        self.assertNotIn("ended", first)
        for skipped in rest:
            self.assertEqual((skipped["pass"], skipped["skipped"], skipped["expected"]), (False, True, "7"))

    def test_stop_sql_that_never_ends(self):
        self.lab(self.ENDLESS, [{"name": n, "query": "SELECT count(*) FROM days", "rows": [[7]]} for n in ("one", "two")], file="days.sql")
        started = time.time()
        job = self.server.get_lab_job(self.server.start_lab_job("t-lab"))
        time.sleep(0.5)
        job.stop.set()
        answer = job.wait(8)
        self.assertLess(time.time() - started, 5, "Stop did not end the statement")
        self.assertTrue(answer["result"]["stopped"])
        self.assertEqual(answer["result"]["results"][0]["note"], "Stopped.")

    def test_sql_lab_stays_in_memory(self):
        outside = os.path.join(self.top, "outside")
        os.makedirs(outside)
        tests = [{"name": "attach", "query": "ATTACH DATABASE '%s/a.db' AS x" % outside, "rows": []},
                 {"name": "vacuum", "query": "VACUUM INTO '%s/v.db'" % outside, "rows": []},
                 {"name": "extension", "query": "SELECT load_extension('%s/nothing')" % outside, "rows": []},
                 {"name": "control", "query": "SELECT count(*) FROM t", "rows": [[1]]}]
        self.lab("CREATE TABLE t(a);\nINSERT INTO t VALUES (1);\n", tests, file="q.sql")
        results = {r["name"]: r for r in self.server.check_lab("t-lab")["results"]}
        self.assertTrue(results["control"]["pass"], results["control"])
        for name in ("attach", "vacuum", "extension"):
            self.assertFalse(results[name]["pass"], name)
            self.assertIn("authoriz", results[name]["note"], name)
        self.assertEqual(os.listdir(outside), [])
        # The lab's own file may not do it either.
        self.lab("ATTACH DATABASE '%s/b.db' AS y;\nCREATE TABLE t(a);\n" % outside, [tests[3]], file="q.sql")
        self.assertFalse(self.server.check_lab("t-lab")["results"][0]["pass"])
        self.assertEqual(os.listdir(outside), [])

    def test_rows_and_patterns_checked(self):
        def lab(test):
            return {"id": "t-lab", "file": "q.sql", "tests": [dict(test, name="n")]}
        self.server.valid_lab(lab({"query": "select 1", "rows": [[1, "a", None, 2.5]]}), "t-lab")
        for rows in (["x"], [[1], "x"], [1, 2], [[{"a": 1}]], [[[1]]]):
            with self.assertRaises(self.server.ApiError, msg=rows):
                self.server.valid_lab(lab({"query": "select 1", "rows": rows}), "t-lab")
        self.server.valid_lab(lab({"contains": "a" * 500}), "t-lab")
        with self.assertRaises(self.server.ApiError):
            self.server.valid_lab(lab({"contains": "a" * 501}), "t-lab")
        with self.assertRaises(self.server.ApiError):
            self.server.valid_lab(lab({"query": "x" * 5001, "rows": []}), "t-lab")

    def test_start_over(self):
        folder = self.lab("my work\n", [{"name": "a", "stdout": "x"}], starter="print('start')\n")
        answer = self.server.reset_lab("t-lab")
        self.assertEqual(answer["path"], "labs/t-lab/main.py")
        self.assertEqual(answer["backup"], "labs/t-lab/main.py.bak")
        self.assertEqual(answer["text"], "print('start')\n")
        with open(os.path.join(folder, "main.py")) as handle:
            self.assertEqual(handle.read(), "print('start')\n")
        with open(os.path.join(folder, "main.py.bak")) as handle:
            self.assertEqual(handle.read(), "my work\n")
        answer = self.server.reset_lab("t-lab")   # twice in a row: the backup keeps the real work
        self.assertEqual(answer["backup"], "")
        with open(os.path.join(folder, "main.py.bak")) as handle:
            self.assertEqual(handle.read(), "my work\n")
        os.remove(os.path.join(folder, "main.py"))   # a deleted file comes back too, with no backup
        answer = self.server.reset_lab("t-lab")
        self.assertEqual(answer["backup"], "")
        self.assertTrue(os.path.isfile(os.path.join(folder, "main.py")))


if __name__ == "__main__":
    unittest.main()
