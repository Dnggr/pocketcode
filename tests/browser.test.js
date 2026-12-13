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
