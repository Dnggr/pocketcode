"""The Android app (android/), as far as it can be checked without a phone or Gradle:
the resources it names exist, its messages show what they say, the clipboard script reports a
failed copy, and MainActivity.java compiles when an Android SDK (or POCKETCODE_ANDROID_JAR) is here.
Run: python3 -m unittest discover -s tests"""
import glob
import os
import re
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ElementTree

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(REPO, "android", "app", "src", "main")
JAVA = os.path.join(APP, "java", "dev", "pocketcode", "launcher", "MainActivity.java")


def read(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def resources():
    """{"string": {...}, "color": {...}} of res/values."""
    found = {}
    for path in glob.glob(os.path.join(APP, "res", "values", "*.xml")):
        for node in ElementTree.parse(path).getroot():
            found.setdefault(node.tag, {})[node.get("name")] = node.text or ""
    return found


def android_jar():
    named = os.environ.get("POCKETCODE_ANDROID_JAR")
    if named:
        return named
    home = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or ""
    jar = os.path.join(home, "platforms", "android-34", "android.jar")
    return jar if home and os.path.isfile(jar) else None


class Resources(unittest.TestCase):
    def test_every_name_exists(self):
        found, text = resources(), read(JAVA)
        for kind, name in re.findall(r"\bR\.(\w+)\.(\w+)", text):
            self.assertIn(name, found.get(kind, {}), "R.%s.%s" % (kind, name))
        for path in glob.glob(os.path.join(APP, "**", "*.xml"), recursive=True):
            for kind, name in re.findall(r'"@(string|color)/(\w+)"', read(path)):
                self.assertIn(name, found[kind], "%s in %s" % (name, path))

    def test_messages_keep_their_quotes_and_indents(self):
        """Outside quotes Android drops \" marks and joins spaces; inside them \" needs a backslash."""
        for name, text in resources()["string"].items():
            quoted = len(text) > 1 and text[0] == text[-1] == '"'
            inner = text[1:-1] if quoted else text
            self.assertIsNone(re.search(r'(?<!\\)"', inner), "%s: a \" mark Android would drop" % name)
            if not quoted:
                self.assertIsNone(re.search(r"(?<!\\)'", inner), "%s: an unescaped '" % name)
                self.assertNotIn("   ", inner, "%s: spaces Android would join" % name)

    def test_manifest_has_the_lab_link_and_permission(self):
        manifest = read(os.path.join(APP, "AndroidManifest.xml"))
        self.assertIn('android:scheme="pocketcode" android:host="lab"', manifest)
        self.assertIn("com.termux.permission.RUN_COMMAND", manifest)


@unittest.skipUnless(shutil.which("node"), "needs node")
class Clipboard(unittest.TestCase):
    def test_a_copy_android_refused_is_not_reported_as_copied(self):
        script = r"""
          const fs = require("fs"), vm = require("vm");
          async function copy(answer) {
            const page = { navigator: {}, Promise, Object, String, Error };
            page.window = page;
            page.PocketCodeClipboard = { readText: () => "", writeText: () => answer };
            vm.runInNewContext(fs.readFileSync(process.argv[1], "utf8"), page);
            return page.navigator.clipboard.writeText("x").then(() => "copied", () => "failed");
          }
          (async () => console.log(await copy(true), await copy(undefined), await copy(false)))();
        """
        done = subprocess.run(["node", "-e", script, os.path.join(APP, "assets", "clipboard.js")],
                              capture_output=True, text=True, timeout=30)
        self.assertEqual(done.stdout.split(), ["copied", "copied", "failed"], done.stderr)


@unittest.skipUnless(android_jar() and shutil.which("javac"), "needs the Android 34 SDK and javac")
class Compiles(unittest.TestCase):
    def test_main_activity(self):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        with open(os.path.join(out, "R.java"), "w", encoding="utf-8") as handle:
            handle.write("package dev.pocketcode.launcher;\nfinal class R {\n")
            for kind, names in resources().items():
                handle.write("static final class %s {\n" % kind)
                for number, name in enumerate(names, 1):
                    handle.write("static final int %s = %d;\n" % (name.replace(".", "_").replace(":", "_"), number))
                handle.write("}\n")
            handle.write("}\n")
        done = subprocess.run(["javac", "-nowarn", "--release", "17", "-d", out, "-cp", android_jar(),
                               os.path.join(out, "R.java"), JAVA], capture_output=True, text=True, timeout=300)
        self.assertEqual(done.returncode, 0, done.stderr)


if __name__ == "__main__":
    unittest.main()
