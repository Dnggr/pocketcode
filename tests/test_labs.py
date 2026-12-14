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


if __name__ == "__main__":
    unittest.main()
