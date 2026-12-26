// The editor in a phone-sized headless browser. Run: node tests/browser.test.js [name filter]
"use strict";
const assert = require("assert");
const { start } = require("./harness");
const fs = require("fs");
const path = require("path");

const cases = [];
function test(name, fn) { cases.push({ name, fn }); }

// Forget the key the harness signed in with (it lives in the editor page's localStorage). The
// sign-in page with ?bad-key=1 never moves on by itself, so the storage can be cleared there.
// Ends on about:blank, so an editor page cannot cut into the test's own navigation.
async function signOut(h) {
  await h.page.goto(h.url + "signin?bad-key=1");
  await h.page.evaluate(() => localStorage.clear());
  await h.page.goto("about:blank");
  await h.context.clearCookies();
}

// ---------------------------------------------------------------- helpers
async function load(h, hash) {
  await h.page.goto(h.url + (hash || ""));
  await h.page.waitForFunction(() => document.querySelector("#lang") && document.querySelector("#lang").options.length > 0);
}
function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

// ---------------------------------------------------------------- header
test("header: language picker is not covered", async (h) => {
  for (const width of [393, 360]) {
    await h.page.setViewportSize({ width, height: 850 });
    await load(h);
    const info = await h.page.evaluate(() => {
      const lang = document.querySelector("#lang");
      const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.font = getComputedStyle(lang).font;
      const text = lang.options[lang.selectedIndex] ? lang.options[lang.selectedIndex].text : "";
      return {
        lang: box(lang), text, need: ctx.measureText(text).width + 30, has: lang.clientWidth,
        buttons: Array.from(document.querySelectorAll("#bar button")).filter((b) => b.offsetParent !== null)
          .map((b) => ({ id: b.id, box: box(b) }))
      };
    });
    for (const b of info.buttons) {
      assert.ok(!overlaps(b.box, info.lang), width + "px: #" + b.id + " covers the language picker");
    }
    assert.ok(info.has >= info.need, width + "px: picker " + info.has + "px wide, '" + info.text + "' needs " + info.need);
  }
});

test("header: narrow phone has New file and Output in settings", async (h) => {
  await h.page.setViewportSize({ width: 360, height: 850 });
  await load(h);
  await h.page.tap("#btn-settings");
  let names = await h.page.locator("#tool-list .tool-name").allTextContents();
  assert.ok(names.includes("New file"), "New file missing: " + names);
  assert.ok(names.includes("Output"), "Output missing: " + names);
  await h.page.setViewportSize({ width: 480, height: 850 });
  await load(h);
  await h.page.tap("#btn-settings");
  names = await h.page.locator("#tool-list .tool-name").allTextContents();
  assert.ok(!names.includes("New file") && !names.includes("Output"), "wide screen should not repeat them: " + names);
  assert.ok(await h.page.isVisible("#btn-new"), "#btn-new hidden on a wide screen");
});

// ---------------------------------------------------------------- labs
async function openLab(h, id) {
  await load(h, "#lab=" + id);
  await h.page.waitForSelector("#lab-bar:not([hidden])");
}
async function setCode(h, text) {
  await h.page.evaluate((t) => document.querySelector(".CodeMirror").CodeMirror.setValue(t), text);
}
async function check(h, status) {
  await h.page.tap("#lab-check");
  await h.page.waitForFunction((s) => document.querySelector("#out-status").textContent.includes(s), status, { timeout: 20000 });
}
const HALF = 'name = input()\nprint(f"Hello, {name}!")\n';

test("lab: failed test marks the first different line", async (h) => {
  await openLab(h, "t-hello");
  await setCode(h, HALF);
  await check(h, "1 of 2 pass");
  const fail = h.page.locator(".lab-test.fail");
  assert.ok((await fail.textContent()).includes("Line 2 is missing"), await fail.textContent());
  const bad = fail.locator(".diff-expected .diff-line.bad");
  assert.strictEqual(await bad.count(), 1);
  assert.ok((await bad.textContent()).includes("Bye"));
});

async function outputText(h) { return h.page.evaluate(() => document.querySelector("#out-body").innerText); }
async function waitOutput(h, text) {
  await h.page.waitForFunction((t) => document.querySelector("#out-body").innerText.includes(t), text, { timeout: 20000 });
}

test("lab: Run with this input runs the failed test", async (h) => {
  await openLab(h, "t-hello");
  await setCode(h, HALF);
  await check(h, "1 of 2 pass");
  await h.page.locator(".lab-test.fail button", { hasText: "Run with this input" }).tap();
  await waitOutput(h, "Hello, A!");
  assert.ok((await outputText(h)).includes("A\n"), await outputText(h));
});

test("lab: arguments with spaces reach the program unchanged", async (h) => {
  await openLab(h, "t-args");
  await check(h, "0 of 1 pass");
  await h.page.locator(".lab-test.fail button", { hasText: "Run with this input" }).tap();
  await waitOutput(h, "['a b', \"it's\"]");
});

test("lab: hints open one at a time", async (h) => {
  await openLab(h, "t-hello");
  const hint1 = h.page.getByText("Use print.");
  const hint2 = h.page.getByText("Use an f-string.");
  assert.ok(!(await hint1.isVisible()), "hint 1 shown before asking");
  await h.page.getByRole("button", { name: "Show a hint (1 of 2)" }).tap();
  assert.ok(await hint1.isVisible(), "hint 1 not shown");
  assert.ok(!(await hint2.isVisible()), "hint 2 shown too early");
  await h.page.getByRole("button", { name: "Show a hint (2 of 2)" }).tap();
  assert.ok(await hint2.isVisible(), "hint 2 not shown");
  assert.strictEqual(await h.page.getByRole("button", { name: /Show a hint/ }).count(), 0);
  await load(h);
  await h.page.waitForSelector("#lab-bar:not([hidden])");
  await h.page.tap("#lab-task");
  assert.ok(await hint1.isVisible() && await hint2.isVisible(), "hints forgotten after reload");
});

test("lab: Check can be stopped", async (h) => {
  await openLab(h, "t-loop");
  await h.page.tap("#lab-check");
  await h.page.waitForFunction(() => document.querySelector("#lab-check").textContent === "Stop");
  await h.page.waitForTimeout(500);
  const started = Date.now();
  await h.page.tap("#lab-check");
  await h.page.waitForFunction(() => document.querySelector("#out-status").textContent.includes("Stopped: 0 of 2 pass"), null, { timeout: 5000 });
  assert.ok(Date.now() - started < 4000, "stop took " + (Date.now() - started) + " ms");
  assert.strictEqual(await h.page.textContent("#lab-check"), "Check");
  assert.ok((await h.page.locator(".lab-test.skip").textContent()).includes("Not run"));
});

test("lab: Start this lab over keeps the old file as .bak", async (h) => {
  await openLab(h, "t-hello");
  await setCode(h, "print('my work')\n");
  await h.page.tap("#lab-task");
  await h.page.locator("button", { hasText: "Start this lab over" }).tap();
  await h.page.locator("#dialog button", { hasText: "Start over" }).tap();
  await h.page.waitForFunction(() => document.querySelector(".CodeMirror").CodeMirror.getValue() === "name = input()\n");
  const folder = path.join(h.root, "labs", "t-hello");
  await h.page.waitForTimeout(1200);   // an autosave would come back here
  assert.strictEqual(fs.readFileSync(path.join(folder, "greeting.py"), "utf8"), "name = input()\n");
  assert.strictEqual(fs.readFileSync(path.join(folder, "greeting.py.bak"), "utf8"), "print('my work')\n");
});

// ---------------------------------------------------------------- files
async function openOnly(h, file) {
  await load(h);
  await h.page.evaluate((f) => localStorage.setItem("pocketcode-lite", JSON.stringify(
    Object.assign(JSON.parse(localStorage.getItem("pocketcode-lite") || "{}"), { tabs: [f], active: f, welcomed: true }))), file);
  await load(h);
  await h.page.waitForFunction((f) => document.querySelector("#tabs").innerText.includes(f), file);
}
const cmCall = (h, fn) => h.page.evaluate(fn);

test("files: cursor and scroll come back", async (h) => {
  fs.writeFileSync(path.join(h.root, "long.py"), Array.from({ length: 200 }, (_, i) => "x" + i + " = " + i).join("\n") + "\n");
  await openOnly(h, "long.py");
  await cmCall(h, () => { const cm = document.querySelector(".CodeMirror").CodeMirror; cm.setCursor({ line: 149, ch: 3 }); cm.scrollIntoView({ line: 149, ch: 3 }); });
  await h.page.waitForTimeout(800);
  await load(h);
  await h.page.waitForTimeout(300);
  const at = await cmCall(h, () => { const cm = document.querySelector(".CodeMirror").CodeMirror; return { c: cm.getCursor(), top: cm.getScrollInfo().top }; });
  assert.deepStrictEqual({ line: at.c.line, ch: at.c.ch }, { line: 149, ch: 3 });
  assert.ok(at.top > 0, "scroll not restored");
});

test("files: remembered place past the end is safe", async (h) => {
  const file = path.join(h.root, "long.py");
  fs.writeFileSync(file, Array.from({ length: 200 }, (_, i) => "y = " + i).join("\n") + "\n");
  await openOnly(h, "long.py");
  await cmCall(h, () => document.querySelector(".CodeMirror").CodeMirror.setCursor({ line: 149, ch: 3 }));
  await h.page.waitForTimeout(800);
  fs.writeFileSync(file, "a = 1\nb = 2\nc = 3\n");
  await load(h);
  await h.page.waitForTimeout(300);
  const line = await cmCall(h, () => document.querySelector(".CodeMirror").CodeMirror.getCursor().line);
  assert.ok(line <= 3, "cursor on line " + line);
});

test("lab: Run with this input ends when the input has no final line break", async (h) => {
  await openLab(h, "t-noeol");
  await check(h, "0 of 1 pass");
  await h.page.locator(".lab-test.fail button", { hasText: "Run with this input" }).tap();
  await h.page.waitForFunction(() => /finished/.test(document.querySelector("#out-status").textContent), null, { timeout: 8000 });
  assert.ok((await outputText(h)).includes("9"), await outputText(h));
});

test("lab: Run with this input runs the lab file even from another tab", async (h) => {
  fs.writeFileSync(path.join(h.root, "other.py"), "print('OTHER FILE')\n");
  await openLab(h, "t-hello");
  await setCode(h, HALF);
  await check(h, "1 of 2 pass");
  await h.page.evaluate(() => { location.hash = ""; });
  await h.page.tap("#btn-files");
  await h.page.locator("#drawer").getByText("other.py", { exact: true }).tap();
  await h.page.waitForFunction(() => document.querySelector("#lab-bar").hidden);
  await h.page.tap("#btn-output").catch(() => {});
  await h.page.evaluate(() => { document.querySelector("#output").hidden = false; });
  await h.page.locator(".lab-test.fail button", { hasText: "Run with this input" }).tap();
  await h.page.waitForFunction(() => /finished|exit code/.test(document.querySelector("#out-status").textContent), null, { timeout: 15000 });
  const out = await outputText(h);
  assert.ok(!out.includes("OTHER FILE"), "ran the other file: " + out);
  assert.ok(out.includes("Hello, A!"), out);
  assert.ok((await h.page.textContent("#out-title")).includes("greeting.py"));
});

// ---------------------------------------------------------------- help
test("help: commands with Copy and Run here", async (h) => {
  await load(h);
  await h.page.tap("#btn-settings");
  await h.page.locator("#tool-list .tool", { hasText: "Help" }).tap();
  const text = await outputText(h);
  for (const heading of ["Update PocketCode", "Start, stop, restart", "Something is wrong", "First install", "The app and Pocket Labs", "What the buttons do"]) {
    assert.ok(text.includes(heading), "missing section " + heading);
  }
  assert.ok(/Version: \S+/.test(text), "no version line");
  const update = h.page.locator(".help-cmd", { hasText: "pocketcode update" });
  assert.strictEqual(await update.locator("button", { hasText: "Copy" }).count(), 1);
  assert.strictEqual(await update.locator("button", { hasText: "Run here" }).count(), 0);
  for (const never of ["pocketcode stop", "pocketcode restart", "pocketcode start"]) {
    assert.strictEqual(await h.page.locator(".help-cmd", { hasText: never }).locator("button", { hasText: "Run here" }).count(), 0, never);
  }
  await h.page.locator("summary", { hasText: "Something is wrong" }).tap();
  await h.page.locator(".help-cmd", { hasText: "pocketcode doctor" }).locator("button", { hasText: "Run here" }).tap();
  await h.page.waitForFunction(() => /PASS|FAIL/.test(document.querySelector("#out-body").innerText), null, { timeout: 30000 });
});

// ---------------------------------------------------------------- the key
test("sign-in: without the key the page says how to get in and keeps the lab", async (h) => {
  await signOut(h);
  await h.page.goto(h.url + "#lab=t-hello");
  await h.page.waitForSelector("#browser:not([hidden])");
  assert.ok(h.page.url().endsWith("/signin#lab=t-hello"), h.page.url());
  assert.strictEqual(await h.page.textContent("#command"), "pocketcode url t-hello");
  assert.ok(await h.page.isVisible("#lab-note"));
  // Pasting the printed address signs in and opens the lab.
  await h.page.fill("#address", "http://127.0.0.1:8081/?token=" + h.token);
  await h.page.click("#paste button");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.ok(!h.page.url().includes("token"), h.page.url());
});

test("sign-in: the address with the key keeps #lab and leaves no trace of the key", async (h) => {
  await signOut(h);
  await h.page.goto(h.url + "?token=" + h.token + "#lab=t-hello");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.strictEqual(h.page.url(), h.url, "the editor cleans up the address once the lab is open");
  assert.strictEqual(await h.page.evaluate(() => localStorage.getItem("pocketcode-key")), h.token);
  assert.deepStrictEqual(await h.context.cookies(), [], "a cookie was set");
  // The address with the key was replaced, not added: Back goes to the page before it.
  await h.page.goBack();
  assert.strictEqual(h.page.url(), "about:blank");
});

test("sign-in: a link from another site opens the lab when signed in", async (h) => {
  // localhost and 127.0.0.1 are different sites, as with PocketLearn's link. The key is in the
  // page's own storage, so the editor opens straight away.
  const target = h.url + "#lab=t-hello";
  const pages = [];
  h.page.on("response", (r) => { if (r.request().resourceType() === "document") { pages.push(r.status() + " " + r.url()); } });
  await h.page.goto("http://localhost:" + h.learnPort + "/link?to=" + encodeURIComponent(target));
  await h.page.click("#go");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.deepStrictEqual(pages.slice(1), ["200 " + h.url], pages.join(", "));
  assert.strictEqual(h.page.url(), h.url, "address not cleaned up");
});

test("sign-in: the address with the key, opened from another app or site, opens the lab", async (h) => {
  // Tapping the address pocketcode prints in Termux opens Chrome from another app; a link from
  // another site is the closest a test gets to that.
  await signOut(h);
  const target = h.url + "?token=" + h.token + "#lab=t-hello";
  await h.page.goto("http://localhost:" + h.learnPort + "/link?to=" + encodeURIComponent(target));
  await h.page.click("#go");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.ok(!h.page.url().includes("token"), h.page.url());
});

test("sign-in: a link from another site without the key shows the sign-in page", async (h) => {
  await signOut(h);
  await h.page.goto("http://localhost:" + h.learnPort + "/link?to=" + encodeURIComponent(h.url + "#lab=t-hello"));
  await h.page.click("#go");
  await h.page.waitForSelector("#browser:not([hidden])");
  assert.strictEqual(await h.page.textContent("#command"), "pocketcode url t-hello");
});

test("sign-in: an old app is told to update", async (h) => {
  await signOut(h);
  await h.page.addInitScript(() => { window.PocketCodeClipboard = { readText: () => "", writeText: () => {} }; });
  await h.page.goto(h.url);
  await h.page.waitForSelector("#old-app:not([hidden])");
  assert.ok((await h.page.textContent("#old-app")).includes("Update the PocketCode app"));
});

test("key: pages on the preview port and on other ports never get it", async (h) => {
  // An old version's cookie: the editor's first answer expires it (for every port at once).
  await h.context.addCookies([{ name: "pocketcode_token", value: h.token, domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Strict" }]);
  await load(h);
  assert.deepStrictEqual(await h.context.cookies(), [], "old cookie still there");
  const sent = [];
  h.page.on("request", async (r) => { sent.push(r.url() + " " + JSON.stringify(await r.allHeaders())); });
  // The user's own page on the preview port tries everything it can.
  fs.writeFileSync(path.join(h.root, "peek.html"), "<!doctype html><script>\n" +
    "var found = { storage: localStorage.getItem('pocketcode-key'), cookie: document.cookie };\n" +
    "fetch('http://127.0.0.1:" + h.url.split(":")[2].replace("/", "") + "/api/info', { headers: { 'X-PocketCode': '1' } })\n" +
    "  .then(function (r) { found.api = r.status; }, function (e) { found.api = 'refused'; })\n" +
    "  .then(function () { document.title = JSON.stringify(found); });\n</script>");
  await h.page.goto("http://127.0.0.1:" + h.previewPort + "/peek.html");
  await h.page.waitForFunction(() => document.title.startsWith("{"));
  const found = JSON.parse(await h.page.title());
  assert.strictEqual(found.storage, null);
  assert.strictEqual(found.cookie, "");
  assert.notStrictEqual(found.api, 200, JSON.stringify(found));
  // A server on another port on this device, opened in the same browser.
  await h.page.goto("http://127.0.0.1:" + h.learnPort + "/link?to=x");
  await h.page.waitForTimeout(300);
  assert.ok(sent.length >= 2, sent.join("\n"));
  for (const line of sent) { assert.ok(!line.includes(h.token), "the key was sent: " + line); }
});

test("download: back up all files works through a ticket link", async (h) => {
  await load(h);
  await h.page.tap("#btn-settings");
  const [file] = await Promise.all([
    h.page.waitForEvent("download", { timeout: 15000 }),
    h.page.locator("#tool-list .tool", { hasText: "Back up all files" }).tap()
  ]);
  const saved = await file.path();
  assert.strictEqual(fs.readFileSync(saved).subarray(0, 2).toString(), "PK");
  assert.ok(/\/zip\/\?ticket=\d+\.[0-9a-f]+$/.test(file.url()), file.url());
});

// ---------------------------------------------------------------- edits are not lost
async function openTabs(h, files, active) {
  await load(h);
  await h.page.evaluate((s) => localStorage.setItem("pocketcode-lite", JSON.stringify(s)), { tabs: files, active: active || files[0], welcomed: true });
  await load(h);
  await h.page.waitForFunction((n) => document.querySelectorAll(".tab").length === n, files.length);
}
const write = (h, name, text) => fs.writeFileSync(path.join(h.root, name), text);
const read = (h, name) => fs.readFileSync(path.join(h.root, name), "utf8");
const code = (h) => h.page.evaluate(() => document.querySelector(".CodeMirror").CodeMirror.getValue());
const finished = (h) => h.page.waitForFunction(() => /finished|exit code/.test(document.querySelector("#out-status").textContent), null, { timeout: 15000 });
// Every save fails, as when PocketCode was stopped, until the page is loaded again.
const stopSaving = (h) => h.page.evaluate(() => {
  const real = window.fetch;
  window.fetch = (url, options) => (url === "/api/file" ? Promise.reject(new TypeError("stopped")) : real(url, options));
  window.saveAgain = () => { window.fetch = real; };
});

test("edits: kept when PocketCode is stopped, and brought back after a reload", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await stopSaving(h);
  await setCode(h, "precious = 1\n");
  await h.page.waitForSelector("#unsaved:not([hidden])");
  assert.ok((await h.page.textContent("#unsaved")).includes("a.py is not saved yet"));
  assert.strictEqual(read(h, "a.py"), "x = 1\n");
  await load(h);   // what the app does when it had to start PocketCode again
  await h.page.waitForFunction(() => document.querySelector(".CodeMirror").CodeMirror.getValue() === "precious = 1\n");
  await h.page.waitForTimeout(1500);
  assert.strictEqual(read(h, "a.py"), "precious = 1\n");
  assert.deepStrictEqual(await h.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("pocketcode-draft"))), []);
});

test("edits: brought-back edits never overwrite a newer file without asking", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await stopSaving(h);
  await setCode(h, "mine = 1\n");
  await h.page.waitForSelector("#unsaved:not([hidden])");
  write(h, "a.py", "theirs = 1\n");
  await load(h);
  await h.page.waitForSelector("#dialog:not([hidden])");
  assert.strictEqual(read(h, "a.py"), "theirs = 1\n");
  await h.page.locator("#dialog button", { hasText: "Keep mine" }).tap();
  await h.page.waitForTimeout(500);
  assert.strictEqual(read(h, "a.py"), "mine = 1\n");
});

test("edits: the bar goes away when saving works again", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await stopSaving(h);
  await setCode(h, "y = 2\n");
  await h.page.waitForSelector("#unsaved:not([hidden])");
  await h.page.evaluate(() => window.saveAgain());
  await h.page.tap("#unsaved");
  await h.page.waitForFunction(() => document.querySelector("#unsaved").hidden);
  assert.strictEqual(read(h, "a.py"), "y = 2\n");
});

test("edits: Back on the 'changed somewhere else' question keeps both versions", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await setCode(h, "mine = 1\n");
  write(h, "a.py", "theirs = 1\n");
  await h.page.waitForSelector("#dialog:not([hidden])");
  assert.ok(await h.page.evaluate(() => document.querySelector("#dialog").contains(document.activeElement)), "typing would go into the file behind the question");
  assert.strictEqual(await h.page.evaluate(() => window.pocketcodeBack()), true);
  await h.page.waitForTimeout(400);
  assert.strictEqual(await code(h), "mine = 1\n");
  assert.strictEqual(read(h, "a.py"), "theirs = 1\n");
  await setCode(h, "mine = 2\n");
  await h.page.waitForSelector("#dialog:not([hidden])");
  await h.page.locator("#dialog button", { hasText: "Use the other" }).tap();
  await h.page.waitForFunction(() => document.querySelector(".CodeMirror").CodeMirror.getValue() === "theirs = 1\n");
});

test("run: an imported file edited a moment ago is saved first", async (h) => {
  write(h, "helper.py", "V = 'old'\n");
  write(h, "main.py", "import helper\nprint(helper.V)\n");
  await openTabs(h, ["main.py", "helper.py"], "helper.py");
  await setCode(h, "V = 'new'\n");
  await h.page.evaluate(() => { document.querySelector(".tab").click(); document.querySelector("#btn-run").click(); });   // well within the autosave's 0.9 s
  await finished(h);
  assert.ok((await outputText(h)).includes("new"), await outputText(h));
});

test("run: output of a run that ended while the page was away is shown", async (h) => {
  fs.mkdirSync(path.join(h.root, "sub"));
  write(h, "sub/slow.py", "import time\ntime.sleep(1.5)\nprint('RESULT')\nboom\n");
  await openTabs(h, ["sub/slow.py"]);
  await h.page.tap("#btn-run");
  await h.page.waitForSelector("#out-input:not([hidden])");
  await h.page.goto("about:blank");   // Android closed the page
  await h.page.waitForTimeout(2500);
  await load(h);
  await finished(h);
  assert.ok((await outputText(h)).includes("RESULT"), await outputText(h));
  assert.strictEqual(await h.page.locator("#out-body .link").first().getAttribute("data-path"), "sub/slow.py");
  await load(h);
  await h.page.waitForTimeout(400);
  assert.ok(!(await h.page.isVisible("#output")), "shown again although it was seen");
});

test("lab: Check does not judge code that could not be saved", async (h) => {
  await openLab(h, "t-hello");
  await setCode(h, HALF);
  await h.page.waitForTimeout(1200);
  await stopSaving(h);
  await setCode(h, "print('newer')\n");
  await check(h, "Not checked");
  assert.ok((await outputText(h)).includes("could not be saved"), await outputText(h));
});

test("lab: a link that arrives while the files are open is not hidden behind them", async (h) => {
  await load(h);
  await h.page.tap("#btn-files");
  await h.page.evaluate(() => { location.hash = "#lab=t-hello"; });
  await h.page.waitForSelector("#lab-bar:not([hidden])");
  assert.ok(!(await h.page.isVisible("#drawer")) && !(await h.page.isVisible("#shade")));
});

test("lab: a link that arrives while the page is still starting shows its task", async (h) => {
  await h.page.route("**/api/info", async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.continue(); });
  await load(h);
  await h.page.addInitScript(() => { if (location.port) { localStorage.removeItem("pocketcode-lite"); } });   // the very first start
  await h.page.goto("about:blank");
  await h.page.goto(h.url, { waitUntil: "load" });
  await h.page.evaluate(() => { location.hash = "#lab=t-hello"; });
  await h.page.waitForSelector("#lab-bar:not([hidden])");
  await h.page.waitForTimeout(1500);
  assert.ok((await outputText(h)).includes("Greet."), await outputText(h));
});

// ---------------------------------------------------------------- panels, files, quotes
test("back: closes Python packages", async (h) => {
  await load(h);
  await h.page.tap("#btn-settings");
  await h.page.locator("#tool-list .tool", { hasText: "Python packages" }).tap();
  assert.ok(await h.page.isVisible("#packages"));
  assert.strictEqual(await h.page.evaluate(() => window.pocketcodeBack()), true, "the app would have gone to the background");
  assert.ok(!(await h.page.isVisible("#packages")));
});

test("packages: 'pip install NAME' typed in the box installs NAME", async (h) => {
  await load(h);
  let asked = null;
  await h.page.route("**/api/pip", (route) => { asked = route.request().postDataJSON(); route.fulfill({ status: 400, json: { error: "not in a test" } }); });
  await h.page.tap("#btn-settings");
  await h.page.locator("#tool-list .tool", { hasText: "Python packages" }).tap();
  await h.page.fill("#pip-name", "pip install requests");
  await h.page.locator("#pip-form button").tap();
  await h.page.waitForTimeout(300);
  assert.deepStrictEqual(asked, { action: "install", name: "requests" });
});

test("files: renaming the open file changes its language too", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await h.page.tap("#btn-files");
  await h.page.getByRole("button", { name: "More for a.py" }).tap();
  await h.page.locator("#menu button", { hasText: "Rename" }).tap();
  await h.page.fill("#dialog-input", "a.js");
  await h.page.tap("#dialog-ok");
  await h.page.waitForFunction(() => document.querySelector("#lang").value === "js", null, { timeout: 5000 });
});

test("files: closing the last tab takes its error bar away", async (h) => {
  write(h, "a.py", "x = (\n");
  await openTabs(h, ["a.py"]);
  await h.page.waitForSelector("#problem:not([hidden])");
  await h.page.getByRole("button", { name: "Close a.py" }).tap();
  await h.page.waitForSelector("#empty:not([hidden])");
  assert.ok(!(await h.page.isVisible("#problem")));
});

test("quotes: curly quotes from a phone keyboard or pasted text", async (h) => {
  write(h, "a.py", "\n");
  write(h, "a.md", "\n");
  await openTabs(h, ["a.py", "a.md"]);
  // Typed: straight at once in code, left alone in text.
  await h.page.evaluate(() => document.querySelector(".CodeMirror").CodeMirror.focus());
  await h.page.keyboard.insertText("\u201c");
  await h.page.keyboard.insertText("hi\u201d");
  assert.ok(!/[\u201c\u201d]/.test(await code(h)), await code(h));
  await h.page.locator(".tab", { hasText: "a.md" }).tap();
  await h.page.evaluate(() => document.querySelector(".CodeMirror").CodeMirror.focus());
  await h.page.keyboard.insertText("\u201c");
  assert.ok((await code(h)).includes("\u201c"));
  // Pasted into code: the error bar explains it and fixes it with a tap.
  await h.page.locator(".tab", { hasText: "a.py" }).tap();
  await setCode(h, "print(\u201chi\u201d)\nx =\u00a01\n");
  await h.page.waitForSelector("#problem:not([hidden])");
  assert.ok((await h.page.textContent("#problem")).includes("curly quotes"), await h.page.textContent("#problem"));
  await h.page.tap("#problem");
  assert.strictEqual(await code(h), 'print("hi")\nx = 1\n');
  await h.page.waitForFunction(() => document.querySelector("#problem").hidden);
});

// ---------------------------------------------------------------- results, imports, keys
test("sql: 2.0 stays 2.0, in a result and in the database browser", async (h) => {
  write(h, "n.sql", "DROP TABLE IF EXISTS t;\nCREATE TABLE t (a REAL, b INTEGER);\nINSERT INTO t VALUES (3, 3);\nSELECT 4 / 2, 4 / 2.0, a, b FROM t;\n");
  await openTabs(h, ["n.sql"]);
  await h.page.tap("#btn-run");
  await h.page.waitForSelector("table.grid td");
  assert.deepStrictEqual(await h.page.locator("table.grid td").allTextContents(), ["2", "2.0", "3.0", "3"]);
  assert.deepStrictEqual(await h.page.locator("table.grid td.num").count(), 4);
});

test("run: a crash in C says what happened", async (h) => {
  write(h, "c.c", "#include <stdio.h>\nint main(void) { int *p = 0; printf(\"before\\n\"); *p = 1; return 0; }\n");
  await openTabs(h, ["c.c"]);
  await h.page.tap("#btn-run");
  await h.page.waitForFunction(() => document.querySelector("#out-status").textContent.includes("crashed"), null, { timeout: 20000 });
  assert.ok((await outputText(h)).includes("segmentation fault"), await outputText(h));
});

test("import: a file that is too large does not stop the others", async (h) => {
  await load(h);
  await h.page.tap("#btn-files");
  await h.page.setInputFiles("#import-input", [
    { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("1") },
    { name: "huge.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(8 * 1024 * 1024 + 1) },
    { name: "two.txt", mimeType: "text/plain", buffer: Buffer.from("2") }
  ]);
  await h.page.waitForFunction(() => /imported/i.test(document.querySelector("#toast").textContent));
  const text = await h.page.textContent("#toast");
  assert.ok(text.includes("2 files imported") && text.includes("huge.bin is too large"), text);
  assert.strictEqual(read(h, "two.txt"), "2");
});

test("tabs: all come back when the page was closed while they were opening", async (h) => {
  const files = ["a.py", "b.py", "c.py"];
  files.forEach((name) => write(h, name, "x = 1\n"));
  await openTabs(h, files, "c.py");
  await h.page.route("**/api/file?path=b.py", () => {});   // never answers
  await h.page.reload();
  await h.page.waitForSelector(".tab");
  await h.page.waitForTimeout(700);
  await h.page.unroute("**/api/file?path=b.py");
  await h.page.reload();
  await h.page.waitForFunction(() => document.querySelectorAll(".tab").length === 3);
  assert.strictEqual(await h.page.textContent(".tab.on .tab-name"), "c.py");
});

test("tabs: two files with one name show their folders", async (h) => {
  for (const folder of ["one", "two"]) { fs.mkdirSync(path.join(h.root, folder)); write(h, folder + "/main.py", "x = 1\n"); }
  write(h, "other.py", "x = 1\n");
  await openTabs(h, ["one/main.py", "two/main.py", "other.py"]);
  assert.deepStrictEqual(await h.page.locator(".tab-name").allTextContents(), ["one/main.py", "two/main.py", "other.py"]);
  await h.page.getByRole("button", { name: "Close two/main.py" }).tap();
  await h.page.waitForFunction(() => document.querySelectorAll(".tab").length === 2);
  assert.deepStrictEqual(await h.page.locator(".tab-name").allTextContents(), ["main.py", "other.py"]);
});

test("files: a new file does not get the arguments of a deleted one", async (h) => {
  write(h, "a.py", "x = 1\n");
  await openTabs(h, ["a.py"]);
  await h.page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("pocketcode-lite"));
    s.args = { "a.py": "old", "ab.py": "keep" };
    s.places = { "a.py": { line: 0, ch: 3, top: 0 } };
    localStorage.setItem("pocketcode-lite", JSON.stringify(s));
  });
  await load(h);
  await h.page.waitForSelector(".tab");
  await h.page.tap("#btn-files");
  await h.page.getByRole("button", { name: "More for a.py" }).tap();
  await h.page.locator("#menu button", { hasText: "Delete" }).tap();
  await h.page.tap("#dialog-ok");
  await h.page.waitForSelector("#empty:not([hidden])");
  await h.page.waitForTimeout(700);
  const kept = await h.page.evaluate(() => JSON.parse(localStorage.getItem("pocketcode-lite")));
  assert.deepStrictEqual(kept.args, { "ab.py": "keep" });
  assert.deepStrictEqual(kept.places, {});
});

test("files: a header file is coloured and indented like C", async (h) => {
  for (const [name, mode] of [["shapes.h", "text/x-csrc"], ["shapes.hpp", "text/x-c++src"], ["main.cc", "text/x-c++src"]]) {
    fs.writeFileSync(path.join(h.root, name), "int area(int w, int h);\n");
    await load(h);
    await h.page.tap("#btn-files");
    await h.page.locator("#file-list .name", { hasText: new RegExp("^" + name.replace(".", "\\.") + "$") }).tap();
    await h.page.waitForFunction((n) => document.title.startsWith(n), name);
    const got = await h.page.evaluate(() => {
      const cm = document.querySelector(".CodeMirror").CodeMirror;
      return [cm.getOption("mode"), cm.getOption("indentUnit"), document.querySelectorAll(".cm-type, .cm-variable-3").length > 0];
    });
    assert.deepStrictEqual(got, [mode, 4, true], name);
  }
});

test("files: renaming the open file changes its indentation", async (h) => {
  write(h, "a.js", "x = 1;\n");
  await openTabs(h, ["a.js"]);
  const unit = () => h.page.evaluate(() => document.querySelector(".CodeMirror").CodeMirror.getOption("indentUnit"));
  assert.strictEqual(await unit(), 2);
  await h.page.tap("#btn-files");
  await h.page.getByRole("button", { name: "More for a.js" }).tap();
  await h.page.locator("#menu button", { hasText: "Rename" }).tap();
  await h.page.fill("#dialog-input", "a.py");
  await h.page.tap("#dialog-ok");
  await h.page.waitForFunction(() => document.querySelector("#lang").value === "py");
  assert.strictEqual(await unit(), 4);
});

test("download: has what was typed a moment ago", async (h) => {
  write(h, "a.py", "old = 1\n");
  await openTabs(h, ["a.py"]);
  await h.page.tap("#btn-files");
  await h.page.getByRole("button", { name: "More for a.py" }).tap();
  const [file] = await Promise.all([
    h.page.waitForEvent("download", { timeout: 15000 }),
    h.page.evaluate(() => {
      document.querySelector(".CodeMirror").CodeMirror.setValue("new = 1\n");
      Array.from(document.querySelectorAll("#menu button")).find((b) => b.textContent.includes("Download")).click();
    })
  ]);
  assert.strictEqual(fs.readFileSync(await file.path(), "utf8"), "new = 1\n");
});

test("find: Ctrl-F opens it, and Replace all is one quick change", async (h) => {
  write(h, "a.txt", "Cat cat\n".repeat(20000));
  await openTabs(h, ["a.txt"]);
  await h.page.evaluate(() => { const c = document.querySelector(".CodeMirror").CodeMirror; c.focus(); c.setCursor(3, 2); });
  await h.page.keyboard.press("Control+f");
  assert.ok(await h.page.isVisible("#find"));
  await h.page.fill("#find-text", "cat");
  await h.page.fill("#replace-text", "$& dog");
  const ms = await h.page.evaluate(() => { const t = performance.now(); document.querySelector("#replace-all").click(); return performance.now() - t; });
  assert.ok(ms < 5000, "Replace all took " + Math.round(ms) + " ms");
  assert.strictEqual(await code(h), "$& dog $& dog\n".repeat(20000));
  assert.deepStrictEqual(await h.page.evaluate(() => { const c = document.querySelector(".CodeMirror").CodeMirror, at = c.getCursor(); c.undo(); return [at.line, at.ch]; }), [3, 2]);
  assert.strictEqual(await code(h), "Cat cat\n".repeat(20000));
});

test("run: the screen stays on again after the page was away", async (h) => {
  await h.page.addInitScript(() => {
    window.locks = [];
    Object.defineProperty(navigator, "wakeLock", { value: { request: async () => {
      const lock = new EventTarget();
      lock.release = async () => { lock.released = true; lock.dispatchEvent(new Event("release")); };
      window.locks.push(lock);
      return lock;
    } } });
  });
  write(h, "s.py", "import time\ntime.sleep(30)\n");
  await openTabs(h, ["s.py"]);
  await h.page.tap("#btn-run");
  await h.page.waitForFunction(() => window.locks.length === 1);
  await h.page.evaluate(() => { window.locks[0].release(); document.dispatchEvent(new Event("visibilitychange")); });
  await h.page.waitForFunction(() => window.locks.length === 2);
  await h.page.waitForTimeout(200);
  await h.page.tap("#out-stop");
  await h.page.waitForFunction(() => window.locks.every((lock) => lock.released));
});

test("help: shows the app's version", async (h) => {
  await h.page.addInitScript(() => { window.PocketCodeApp = { version: () => "9.8.7" }; });
  await load(h);
  await h.page.tap("#btn-settings");
  await h.page.locator("#tool-list .tool", { hasText: "Help" }).tap();
  assert.ok((await outputText(h)).includes("App: 9.8.7"), await outputText(h));
});

test("light theme: accent, dim and warning text have enough contrast", async (h) => {
  await load(h);
  const low = await h.page.evaluate(() => {
    document.documentElement.classList.add("light");
    const style = getComputedStyle(document.documentElement);
    const value = (name) => style.getPropertyValue(name).trim();
    const light = (hex) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a, b) => { const l = [light(a), light(b)].sort((x, y) => y - x); return (l[0] + 0.05) / (l[1] + 0.05); };
    const pairs = [["--accent-ink", "--accent"]];
    for (const ink of ["--accent", "--dim", "--warn", "--danger", "--text"]) { for (const paper of ["--bg", "--panel", "--raised"]) { pairs.push([ink, paper]); } }
    return pairs.map((p) => p.join(" on ") + ": " + ratio(value(p[0]), value(p[1])).toFixed(2)).filter((line) => !(Number(line.split(": ")[1]) >= 4.5));
  });
  assert.deepStrictEqual(low, []);
});

// ---------------------------------------------------------------- runner
(async () => {
  const filter = process.argv[2] || "";
  let failed = 0;
  for (const c of cases.filter((x) => x.name.includes(filter))) {
    const h = await start();
    try {
      await c.fn(h);
      assert.deepStrictEqual(h.errors, [], "page errors");
      console.log("PASS " + c.name);
    } catch (e) {
      failed++;
      console.log("FAIL " + c.name + ": " + (e && e.message ? e.message : e));
    } finally {
      await h.close();
    }
  }
  process.exit(failed ? 1 : 0);
})();

module.exports = { test };
