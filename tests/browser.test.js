// The editor in a phone-sized headless browser. Run: node tests/browser.test.js [name filter]
"use strict";
const assert = require("assert");
const { start } = require("./harness");
const fs = require("fs");
const path = require("path");

const cases = [];
function test(name, fn) { cases.push({ name, fn }); }

// Leave the editor before dropping the key: an editor page still open would get "not signed in"
// on its next request and send itself to the sign-in page, cutting into the test's own navigation.
async function signOut(h) {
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
  await h.page.goto("about:blank");
  await h.page.goto(h.url + "#lab=t-hello");
  await h.page.waitForSelector("#browser:not([hidden])");
  assert.strictEqual(await h.page.textContent("#command"), "pocketcode url t-hello");
  assert.ok(await h.page.isVisible("#lab-note"));
  // Pasting the printed address signs in and opens the lab.
  await h.page.fill("#address", "http://127.0.0.1:8081/?token=" + h.token);
  await h.page.click("#paste button");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.ok(!h.page.url().includes("token"), h.page.url());
});

test("sign-in: the address with the key keeps #lab across the redirect", async (h) => {
  await signOut(h);
  await h.page.goto(h.url + "?token=" + h.token + "#lab=t-hello");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  assert.ok(!h.page.url().includes("token"), h.page.url());
  const cookies = await h.context.cookies(h.url);
  const key = cookies.find((c) => c.name === "pocketcode_token");
  assert.ok(key && key.httpOnly && key.sameSite === "Strict", JSON.stringify(cookies));
});

test("sign-in: a link from another site opens the lab when signed in", async (h) => {
  // localhost and 127.0.0.1 are different sites, so the SameSite=Strict cookie is left out of
  // this navigation, as with PocketLearn's link; the sign-in page must recover by itself.
  const target = h.url + "#lab=t-hello";
  const pages = [];
  h.page.on("response", (r) => { if (r.request().resourceType() === "document") { pages.push(r.status() + " " + r.url()); } });
  await h.page.goto("http://localhost:" + h.learnPort + "/link?to=" + encodeURIComponent(target));
  await h.page.click("#go");
  await h.page.waitForSelector("#lab-bar:not([hidden])", { timeout: 15000 });
  // First the sign-in page (no cookie on the cross-site link), then the editor.
  assert.deepStrictEqual(pages.slice(1), ["401 " + h.url, "200 " + h.url + "?signed-in=1"], pages.join(", "));
  assert.strictEqual(h.page.url(), h.url, "address not cleaned up");
});

test("sign-in: the address with the key, opened from another app or site, opens the lab", async (h) => {
  // Tapping the address pocketcode prints in Termux opens Chrome from another app; a link from
  // another site is the stricter case: the new cookie is not sent on the redirect.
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
