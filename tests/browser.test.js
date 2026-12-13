// The editor in a phone-sized headless browser. Run: node tests/browser.test.js [name filter]
"use strict";
const assert = require("assert");
const { start } = require("./harness");

const cases = [];
function test(name, fn) { cases.push({ name, fn }); }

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

// ---------------------------------------------------------------- files
const fs = require("fs");
const path = require("path");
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
