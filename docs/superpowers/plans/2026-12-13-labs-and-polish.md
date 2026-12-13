# Labs and Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Smoother Pocket Labs (readable failures, run a test's input, hints one at a time, next lab from PocketLearn), a header that fits small phones, per-file cursor memory, an in-editor Help for install/update/start, and a "what's new" after `pocketcode update`.

**Architecture:** Almost all changes are in the editor page (`lite/web/app.js`, `app.css`, `index.html`); the line comparison is a small separate script so Node can unit-test it. The server gains only a `version` field in `/api/info`, written by the installers. The CLI changes are in `bin/pocketcode`. PocketLearn changes one component and the lab page.

**Tech Stack:** Python 3 stdlib server, plain ES5-style browser JS with CodeMirror 5, bash CLI; tests: Python `unittest`, Node + the preinstalled Playwright (`require('playwright')`, `chromium.launch()`); PocketLearn: Next.js 16 / React 19 / TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-13-labs-and-polish-design.md`

## Global Constraints

- Tests live in the repo-root `tests/` folder, never in `lite/` (the installers copy `lite/` to the phone).
- Editor JS stays in the existing style: ES5 (`var`, `function`), no build step, works in older Android WebViews (no CSS `inset`).
- Phone checks use a 393 px wide, touch-enabled Chromium page (the user's phone width), plus 360 px for the header.
- The "what's new" list shows at most 15 commit subjects, then `and N more`.
- `update`, `stop`, `restart`, `start` never get a **Run here** button (they would stop the editor running them).
- PocketLearn: commit only the files this plan touches; `src/lib/progress.ts` and `src/content/courses/*` have the user's own uncommitted work.
- No model identifiers in commits or files. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A failing test whose only difference is a missing last line, or an extra empty-looking line: the student must be told "line N is missing"/"extra line N", not shown two identical-looking blocks. (Task 2 tests.)
2. A test with arguments that contain spaces or quotes (C/Shell labs): **Run with this input** must pass them to the program as the same separate arguments Check used. (Task 3 test.)
3. A remembered cursor for a file that has since got shorter (lab reopened fresh, file edited elsewhere): opening it must not throw and must land on a valid line. (Task 4 test.)
4. `pocketcode update` when nothing changed, and when the pull fails: no empty "What's new" header; the failure message unchanged. (Task 6 tests.)
5. Help on Linux (not Termux) and on an install with no `VERSION` file and no git: it must still open, show the Linux commands, and say the version is unknown instead of breaking. (Task 5 tests.)

---

### Task 1: Browser test harness, and a header that fits

**Files:**
- Create: `tests/harness.js`, `tests/browser.test.js`, `tests/run.sh`
- Modify: `lite/web/app.css`, `lite/web/app.js` (`tools()`)

**Interfaces:**
- Produces: `harness.js` exports `async start({labs}) -> {page, url, root, close()}`. It makes a temp projects folder, starts a stub PocketLearn (Node `http` server answering `GET /api/labs/<id>` with JSON from `labs`, 404 otherwise), starts `python3 lite/server.py --port <free> --root <tmp>` with `POCKETCODE_LEARN_URL` pointing at the stub, waits until `/api/info` answers, and opens a Chromium page `{viewport: {width: 393, height: 850}, hasTouch: true, isMobile: true, deviceScaleFactor: 1}`. Also exports `PY_LAB`, a lab object `{id: "t-hello", title: "Say hello", course: "python", file: "greeting.py", starter: "name = input()\n", brief: [{type: "p", text: "Greet."}], hints: ["Use print.", "Use an f-string."], tests: [{name: "Mika", stdin: "Mika\n", args: [], stdout: "Hello, Mika!\n"}, {name: "Two lines", stdin: "A\n", args: [], stdout: "Hello, A!\nBye\n"}]}`.
- `tests/browser.test.js` is a list of `test(name, fn)` cases run in order by a 20-line runner in the same file (print `PASS name` / `FAIL name: message`, exit 1 on any failure). Later tasks add cases here.
- `tests/run.sh`: runs `python3 -m unittest discover -s tests -p 'test_*.py'`, then `node tests/diff.test.js` (once Task 2 exists), then `node tests/browser.test.js`; exits non-zero if any fails.

- [ ] **Step 1: Write the failing header test** — `test("header: language picker is not covered", ...)`: for widths 393 and 360 (`page.setViewportSize`), after load assert for every *visible* `#bar button`: its bounding box does not overlap `#lang`'s; and `#lang.clientWidth >= measured text width of the selected option + 30` (measure with a canvas `measureText` using `getComputedStyle(lang).font`).
- [ ] **Step 2: Run** `bash tests/run.sh` — expected: FAIL on the header test at 393 (`>_` overlaps).
- [ ] **Step 3: Implement.** In `app.css` add `@media (max-width: 419px) { #btn-output, #btn-new { display: none; } }` and remove `#lang`'s `max-width: 112px` (it may grow to `#title`'s width; keep `min-width: 0` on `#title`). In `tools()`, when `window.matchMedia("(max-width: 419px)").matches`, put two entries first: `["+", "New file", "Pick a language and a name", newFile]` and `[">_", "Output", "Show the last program's output", function () { showOutput(true); }]` (use the function the `#btn-new` click already calls).
- [ ] **Step 4: Add the test** `test("header: narrow phone has New file and Output in settings", ...)`: at 360 px tap `#btn-settings`, assert `#tool-list` contains "New file" and "Output"; at 480 px assert it does not and `#btn-new` is visible.
- [ ] **Step 5: Run** `bash tests/run.sh` — expected: PASS.
- [ ] **Step 6: Commit** `tests/ lite/web/app.css lite/web/app.js` — "Header: language picker never covered on narrow phones; tests folder".

### Task 2: Failed tests shown line by line

**Files:**
- Create: `lite/web/labdiff.js`, `tests/diff.test.js`
- Modify: `lite/web/index.html` (load `labdiff.js` before `app.js`), `lite/web/app.js` (`checkLab`), `lite/web/app.css`, `tests/browser.test.js`

**Interfaces:**
- Produces: `labdiff.js` defines `PocketDiff.compare(expected: string, got: string) -> {same: boolean, line: number /*1-based, 0 when same*/, kind: "differs"|"missing"|"extra"|"", expected: string[], got: string[]}`. Normalisation exactly as the server's `output_lines`: split on `\r\n`/`\r`/`\n`, `rstrip` each line, drop trailing empty lines. `kind` is "missing" when `got` ran out first, "extra" when `expected` did. Exported as `window.PocketDiff` and, when `module` exists, `module.exports`.
- `PocketDiff.message(result) -> string`: `"Line 2 is different."`, `"Line 2 is missing: your program stopped printing too early."`, `"Line 3 is extra: your program printed more than expected."`, `""` when same.

- [ ] **Step 1: Write failing tests** in `tests/diff.test.js` (Node `assert`):
  - `compare("Hello, Mika!\n", "Hello, Mika!")` → `same: true`.
  - `compare("a\nb\n", "a\nc\n")` → `{same:false, line:2, kind:"differs"}`.
  - `compare("a\nb\n", "a\n")` → `{line:2, kind:"missing"}`.
  - `compare("a\n", "a\nb\n")` → `{line:2, kind:"extra"}`.
  - `compare("a  \r\nb\n\n\n", "a\nb")` → `same: true`.
  - `message({kind:"missing", line:2})` equals the exact text above.
- [ ] **Step 2: Run** `node tests/diff.test.js` — expected: FAIL (module missing).
- [ ] **Step 3: Implement `lite/web/labdiff.js`.**
- [ ] **Step 4: Run** `node tests/diff.test.js` — expected: PASS.
- [ ] **Step 5: Write the failing browser test** `test("lab: failed test marks the first different line", ...)`: open `url + "#lab=t-hello"`, wait for `#lab-bar` visible, replace the editor text (via `page.evaluate` on the page's CodeMirror: `document.querySelector(".CodeMirror").CodeMirror.setValue(...)`) with `name = input()\nprint(f"Hello, {name}!")\n`, tap `#lab-check`, wait for status text "1 of 2 pass"; assert the failed test box contains the text "Line 2 is missing" and exactly one element `.diff-line.bad` in the Expected column, whose text includes "Bye".
- [ ] **Step 6: Implement in `checkLab`:** for a failed test with `expected` defined, replace the two `<pre>` blocks with a `.lab-diff` block: the `PocketDiff.message` line, then "Expected" and "Your program gave" columns of `.diff-line` divs (line number + text, empty lines shown as `⏎`), the line `result.line` carrying class `bad` in both columns (when it exists in that column). If `same` is true but the test failed (crash), show only the note as today. SQL tests (no stdin) use the same rendering; HTML `contains` tests are unchanged. CSS: `.diff-line.bad { background: rgba(229,83,75,.18); }`, columns stacked (not side by side) on screens under 600 px.
- [ ] **Step 7: Run** `bash tests/run.sh` — expected: PASS.
- [ ] **Step 8: Commit** — "Labs: failed tests show the first line that differs".

### Task 3: Run with this input

**Files:**
- Modify: `lite/web/app.js` (`run`, `checkLab`), `tests/browser.test.js`

**Interfaces:**
- Consumes: Task 2's failed-test box.
- Produces: `run(options)` where `options` is optional `{args: string, stdin: string}`. With options: the given `args` replace `runArgs[path]` for this run only (not saved), and once `follow` has started, the editor posts `/api/stdin {id, text: stdin}` then `/api/stdin {id, eof: true}`, echoing the input in the output like typed input. Helper `quoteArgs(list: string[]) -> string`: each argument wrapped in single quotes with `'` written as `'\''` (so the server's `shlex.split` gives back the same list).

- [ ] **Step 1: Write the failing browser test** `test("lab: Run with this input runs the failed test", ...)`: with the Task 2 setup, tap the "Run with this input" button of the failed test, wait for the output status "done" (or the exit status the page shows); assert the output text contains `Hello, A!` and the echoed input `A`.
- [ ] **Step 2: Write the failing test** `test("lab: arguments with spaces reach the program unchanged", ...)`: a second stub lab `t-args` (file `args.py`, starter `import sys\nprint(sys.argv[1:])\n`, one test `{name:"two", stdin:"", args:["a b", "it's"], stdout:"x\n"}`); Check, tap Run with this input; assert output contains `['a b', "it's"]`.
- [ ] **Step 3: Run** — expected: both FAIL (no button).
- [ ] **Step 4: Implement**: the button (`labButton("Run with this input", false, ...)`) on every failed test that has `stdin !== undefined` (stdout tests only); it calls `run({args: quoteArgs(r.args || []), stdin: r.stdin})`. The check API must return each test's `args`: add `"args": test["args"]` to `shown` in `check_lab` (`lite/server.py`) next to `stdin`.
- [ ] **Step 5: Run** `bash tests/run.sh` — expected: PASS.
- [ ] **Step 6: Commit** — "Labs: run a failed test's input with ▶".

### Task 4: Hints one at a time, and every file remembers its place

**Files:**
- Modify: `lite/web/app.js` (`showLabTask`, `remember`, `openFile`/`activate`), `tests/browser.test.js`

**Interfaces:**
- Produces: saved state gains `hints: {<labId>: number}` and `places: {<path>: {line, ch, top}}` (at most 100 paths; when over, drop the oldest — keep insertion order and delete the first key).

- [ ] **Step 1: Write failing tests:**
  - `test("lab: hints open one at a time", ...)`: open the lab task (`#lab-task`); assert the text "Use print." is not shown and a button "Show a hint (1 of 2)" is; tap it → "Use print." shown, button now "Show a hint (2 of 2)"; tap → both shown, no button; reload the page and open the task again → both hints still shown.
  - `test("files: cursor and scroll come back", ...)`: create `long.py` with 200 lines (`/api/save` or the page's own new-file flow), put the cursor on line 150 col 3 (`cm.setCursor`), switch to another tab, reload; open `long.py`; assert `cm.getCursor()` is `{line:149, ch:3}` and `cm.getScrollInfo().top > 0`.
  - `test("files: remembered place past the end is safe", ...)`: remember line 150 for `long.py`, overwrite the file on disk with 3 lines (Node `fs`), reload, open it; assert no page error and the cursor line is ≤ 2.
- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.** Hints: one "Show a hint (n of total)" button after the shown hints; the count is stored in `saved.hints[id]`. Places: record on CodeMirror `cursorActivity` and `scroll` (debounced 500 ms) and on tab switch; restore after the document is shown in `activate`, using `cm.setCursor` (CodeMirror clamps) and `cm.scrollTo(null, top)`. Add both to `remember()`.
- [ ] **Step 4: Run** `bash tests/run.sh` — expected: PASS.
- [ ] **Step 5: Commit** — "Labs: hints one at a time; files reopen where you left them".

### Task 5: Help for install, update, start and fixing problems

**Files:**
- Modify: `installer/install-termux.sh`, `installer/install-linux.sh` (write `VERSION`), `lite/server.py` (`/api/info`), `lite/web/app.js` (`showHelp`), `lite/web/app.css`, `bin/pocketcode` (`usage`)
- Test: `tests/test_server.py`, `tests/browser.test.js`

**Interfaces:**
- Produces: installers write `"$SHARE/lite.new/VERSION"` containing `git -C "$REPO" log -1 --format='%h %cs'` (e.g. `9f4bfb1 2026-12-13`), or nothing when git fails. `/api/info` gains `"version": str` — the stripped content of `lite/VERSION` next to `server.py`; if absent, the same `git log` run in the folder above `server.py`; if that fails, `""`.

- [ ] **Step 1: Write failing `tests/test_server.py`:** `test_version_from_file` copies `lite/` to a temp dir, writes `VERSION` = `abc1234 2026-12-01`, starts that copy's `server.py` on a free port with a temp `--root`, asserts `/api/info`'s `version == "abc1234 2026-12-01"`. `test_version_unknown` does the same without `VERSION` (temp dir is not a git repo) and asserts `version == ""`. `test_version_from_git` starts the repo's own `lite/server.py` and asserts the version starts with `git rev-parse --short HEAD`.
- [ ] **Step 2: Run** `python3 -m unittest discover -s tests -p 'test_*.py'` — expected: FAIL.
- [ ] **Step 3: Implement** the server field and the installers' `VERSION` line (inside `install_files`, after `cp -R`).
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Write the failing browser test** `test("help: commands with Copy and Run here", ...)`: open ⚙ → Help; assert the output shows headings "Update PocketCode", "Start, stop, restart", "Something is wrong", "First install", "The app and Pocket Labs", "What the buttons do"; a line starting "Version: " is shown (the test server runs from the repo, so it is the git version; `info.version === ""` renders as "Version: unknown"); the box with `pocketcode update` has a Copy button and no Run here button; the box with `pocketcode doctor` has Run here, and tapping it shows output containing "PASS" or "FAIL" (on Linux `pocketcode` may be missing: the harness puts `bin/` first on `PATH` for the server process).
- [ ] **Step 6: Implement `showHelp`** with these sections (Termux wording when `info.termux`, otherwise Linux):
  - **Update PocketCode**: `pocketcode update` — "Type it in Termux. It downloads the newest version and restarts the editor; this page reloads by itself." (copy only) + Version line.
  - **Start, stop, restart**: `pocketcode start`, `pocketcode stop`, `pocketcode restart`, `pocketcode status` (Run here only for `status`). One line: "The app starts it for you; use these in Termux if the page does not load."
  - **Something is wrong**: `pocketcode doctor`, `pocketcode selftest` (both Run here), "The log is at ~/.local/state/pocketcode/lite.log".
  - **First install** (on a new phone): the four commands from README "Install on an Android phone" (`pkg update -y && pkg install -y git`, `git clone https://github.com/dnggr/pocketcode.git`, `bash pocketcode/installer/install-termux.sh`, `pocketcode start`), copy only; on Linux the Linux installer line from README.
  - **The app and Pocket Labs**: APK download link from README; "Open a lab from PocketLearn, tap Check; when all pass, tap Back to PocketLearn to save it."
  - **What the buttons do**: the existing `HELP` rows.
  Command boxes: `<code>` + **Copy** (`copyText`) + optional **Run here** (`closeSettings` is already done; call `startConsole("shell", command)`). Sections are `<details>`, the first one open.
- [ ] **Step 7: Extend `usage()`** in `bin/pocketcode` with a "Common tasks" block: `Update:  pocketcode update`, `Not loading:  pocketcode restart, then pocketcode doctor`, `Report a problem:  pocketcode selftest and paste the report`.
- [ ] **Step 8: Run** `bash tests/run.sh` and `shellcheck bin/pocketcode installer/*.sh` — expected: PASS, no warnings.
- [ ] **Step 9: Commit** — "Help: update, start, fix and install steps in the editor; version shown".

### Task 6: `pocketcode update` says what is new

**Files:**
- Modify: `bin/pocketcode` (`cmd_update`)
- Test: `tests/test_cli.py`

**Interfaces:**
- Produces: after a successful pull, output lines `What's new:` then `  - <subject>` for each new commit (newest first, at most 15), then `  and N more` if more; or `Already up to date.` when HEAD did not move. Then the installer runs as today.

- [ ] **Step 1: Write failing `tests/test_cli.py`:** helper builds, in a temp dir, a bare "origin" repo, a clone at `$HOME/pocketcode` (temp `HOME`) containing `lite/server.py` (empty file) and an `installer/install-linux.sh` stub that echoes `INSTALLER RAN`, and `$HOME/.local/share/pocketcode/repo-path` pointing at it. Run `bin/pocketcode update` with that `HOME` and `TERMUX_VERSION` unset.
  - `test_no_changes`: output contains `Already up to date.` and `INSTALLER RAN`, not `What's new`.
  - `test_three_changes`: push 3 commits "one", "two", "three" to origin first; output has `What's new:` then `  - three`, `  - two`, `  - one` in that order.
  - `test_many_changes`: push 20 commits; 15 `  - ` lines and `  and 5 more`.
  - `test_pull_fails`: make the clone's `lite/server.py` dirty and push a commit changing it; exit code 1, output has `git pull in` and no `What's new`.
- [ ] **Step 2: Run** `python3 -m unittest tests.test_cli` — expected: FAIL.
- [ ] **Step 3: Implement**: `before=$(git -C "$repo" rev-parse HEAD)` before the pull; after, compare with the new HEAD and print with `git log --format='  - %s' "$before..HEAD"`.
- [ ] **Step 4: Run** `bash tests/run.sh` and shellcheck — expected: PASS.
- [ ] **Step 5: Commit** — "pocketcode update: list what is new".

### Task 7: PocketLearn — next lab right after solving

**Files (in `/home/smnn/programming/webdev/pocketlearn`):**
- Modify: `src/components/LabResult.tsx`, `src/app/labs/[id]/page.tsx`

**Interfaces:**
- Consumes: `appLink(id)`, `editorLink(id)` from `src/components/OpenInPocketCode.tsx`; the page's existing `next`.
- Produces: `LabResult({ id, next }: { id: string; next?: { id: string; title: string } })`.

- [ ] **Step 1: Implement.** Page passes `next={next && { id: next.id, title: next.title }}`. In `LabResult`, when `solved` and `next`: a row "Next lab: {title}" with a primary button **Open in PocketCode** (`appLink(next.id)` on Android, `editorLink(next.id)` otherwise — reuse the `useAndroid` pattern; export it from `OpenInPocketCode.tsx`) and a quiet link **Read it first** to `/labs/{next.id}`. Last lab of a course (no `next`): "That was the last {course} lab." with a link to `/labs`.
- [ ] **Step 2: Verify** `npx tsc --noEmit && npm run lint` — expected: no errors. Then `npm run build` — expected: succeeds.
- [ ] **Step 3: Check it renders**: `npm run start` (after build), open `/labs/<first python lab id>?result=pass` in Chromium at 393 px; assert the text "Next lab:" and a link whose `href` starts with `intent://lab/` (Android user agent) or contains `#lab=` (desktop).
- [ ] **Step 4: Commit only these two files (+ `OpenInPocketCode.tsx` if changed)**: `git commit -m "Lab result: open the next lab in PocketCode" -- <files>`. Do not push.

### Task 8: Read me and the whole run

**Files:**
- Modify: `README.md` (status table rows for Editor/Pocket Labs/`pocketcode` command; Commands table: `pocketcode help`), `docs/troubleshooting.md` (mention ⚙ → Help)

- [ ] **Step 1:** `bash tests/run.sh` — expected: all PASS; `shellcheck bin/pocketcode installer/*.sh` clean.
- [ ] **Step 2:** Update README "verified" notes with exactly what was checked (Linux, Chromium 393 px) and what is not (on the phone).
- [ ] **Step 3: Commit** — "README: labs polish, Help, update notes".
