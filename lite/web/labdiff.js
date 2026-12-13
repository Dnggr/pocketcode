// Where a lab test's output first differs from what was expected. The lines are compared the
// way the server's checker does (output_lines in server.py): spaces at line ends and empty lines
// at the end do not count.
(function (root) {
  "use strict";
  function lines(text) {
    var list = String(text || "").replace(/\r\n?/g, "\n").split("\n").map(function (line) { return line.replace(/\s+$/, ""); });
    while (list.length && !list[list.length - 1]) { list.pop(); }
    return list;
  }
  function compare(expected, got) {
    var want = lines(expected), have = lines(got);
    var n = Math.max(want.length, have.length);
    for (var i = 0; i < n; i++) {
      if (i >= have.length) { return { same: false, line: i + 1, kind: "missing", expected: want, got: have }; }
      if (i >= want.length) { return { same: false, line: i + 1, kind: "extra", expected: want, got: have }; }
      if (want[i] !== have[i]) { return { same: false, line: i + 1, kind: "differs", expected: want, got: have }; }
    }
    return { same: true, line: 0, kind: "", expected: want, got: have };
  }
  function message(result) {
    if (result.kind === "missing") { return "Line " + result.line + " is missing: your program stopped printing too early."; }
    if (result.kind === "extra") { return "Line " + result.line + " is extra: your program printed more than expected."; }
    if (result.kind === "differs") { return "Line " + result.line + " is different."; }
    return "";
  }
  var api = { compare: compare, message: message };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; } else { root.PocketDiff = api; }
})(this);
