// PocketDiff: how a lab test's expected output and the program's output differ.
"use strict";
const assert = require("assert");
const D = require("../lite/web/labdiff.js");

assert.strictEqual(D.compare("Hello, Mika!\n", "Hello, Mika!").same, true);
assert.deepStrictEqual(pick(D.compare("a\nb\n", "a\nc\n")), { same: false, line: 2, kind: "differs" });
assert.deepStrictEqual(pick(D.compare("a\nb\n", "a\n")), { same: false, line: 2, kind: "missing" });
assert.deepStrictEqual(pick(D.compare("a\n", "a\nb\n")), { same: false, line: 2, kind: "extra" });
assert.strictEqual(D.compare("a  \r\nb\n\n\n", "a\nb").same, true);
assert.deepStrictEqual(D.compare("a\nb\n", "a\n").expected, ["a", "b"]);
assert.deepStrictEqual(D.compare("a\nb\n", "a\n").got, ["a"]);
assert.strictEqual(D.compare("", "").line, 0);
assert.strictEqual(D.message({ kind: "missing", line: 2 }), "Line 2 is missing: your program stopped printing too early.");
assert.strictEqual(D.message({ kind: "extra", line: 3 }), "Line 3 is extra: your program printed more than expected.");
assert.strictEqual(D.message({ kind: "differs", line: 2 }), "Line 2 is different.");
assert.strictEqual(D.message({ kind: "", line: 0 }), "");
console.log("PASS labdiff");

function pick(r) { return { same: r.same, line: r.line, kind: r.kind }; }
