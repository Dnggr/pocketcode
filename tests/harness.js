// Starts a stub PocketLearn, the editor (lite/server.py) on a temp projects folder, and a
// headless Chromium page the size of a phone. Used by browser.test.js.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const { spawn } = require("child_process");

const REPO = path.resolve(__dirname, "..");

// Playwright: the normal package when installed, else playwright-core from the npx cache,
// with the system Chrome when Playwright's own browser is not there.
function loadPlaywright() {
  const tries = [process.env.PLAYWRIGHT_CORE, "playwright", "playwright-core"].filter(Boolean);
  const npx = path.join(os.homedir(), ".npm", "_npx");
  if (fs.existsSync(npx)) {
    for (const dir of fs.readdirSync(npx)) {
      tries.push(path.join(npx, dir, "node_modules", "playwright"), path.join(npx, dir, "node_modules", "playwright-core"));
    }
  }
  for (const name of tries) {
    try { return require(name); } catch (e) { /* next */ }
  }
  throw new Error("Playwright not found. Set PLAYWRIGHT_CORE to a playwright-core folder.");
}
async function launch() {
  const { chromium } = loadPlaywright();
  try {
    return await chromium.launch();
  } catch (e) {
    const chrome = ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]
      .find((p) => fs.existsSync(p));
    if (!chrome) { throw e; }
    return chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
  }
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

const PY_LAB = {
  id: "t-hello", title: "Say hello", course: "python", file: "greeting.py",
  starter: "name = input()\n",
  brief: [{ type: "p", text: "Greet." }],
  hints: ["Use print.", "Use an f-string."],
  tests: [
    { name: "Mika", stdin: "Mika\n", args: [], stdout: "Hello, Mika!\n" },
    { name: "Two lines", stdin: "A\n", args: [], stdout: "Hello, A!\nBye\n" }
  ]
};
const ARGS_LAB = {
  id: "t-args", title: "Arguments", course: "python", file: "args.py",
  starter: "import sys\nprint(sys.argv[1:])\n",
  brief: [{ type: "p", text: "Print the arguments." }], hints: [],
  tests: [{ name: "two", stdin: "", args: ["a b", "it's"], stdout: "x\n" }]
};

const NOEOL_LAB = {
  id: "t-noeol", title: "No line break", course: "python", file: "count.py",
  starter: "import sys\nprint(len(sys.stdin.read()))\n",
  brief: [{ type: "p", text: "Count the input." }], hints: [],
  tests: [{ name: "no line break at the end", stdin: "11000\n500", args: [], stdout: "0\n" }]
};

const LOOP_LAB = {
  id: "t-loop", title: "Endless", course: "python", file: "loop.py",
  starter: "while True:\n    pass\n",
  brief: [{ type: "p", text: "Never ends." }], hints: [],
  tests: [{ name: "first", stdin: "", args: [], stdout: "x\n" }, { name: "second", stdin: "", args: [], stdout: "y\n" }]
};

async function waitFor(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      http.get(url, (r) => { r.resume(); resolve(r.statusCode === 200); }).on("error", () => resolve(false));
    });
    if (ok) { return; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start: " + url);
}

async function start(options) {
  const labs = (options && options.labs) || [PY_LAB, ARGS_LAB, NOEOL_LAB, LOOP_LAB];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc-test-"));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "pc-state-"));
  const learnPort = await freePort();
  const learn = http.createServer((req, res) => {
    // A page on another site with a link to the editor, like PocketLearn's "Open in PocketCode".
    if (req.url.startsWith("/link?to=")) {
      const to = decodeURIComponent(req.url.slice("/link?to=".length));
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end('<!doctype html><a id="go" href="' + to.replace(/"/g, "&quot;") + '">Open in PocketCode</a>');
      return;
    }
    const m = /^\/api\/labs\/([a-z0-9-]+)$/.exec(req.url);
    const lab = m && labs.find((l) => l.id === m[1]);
    res.writeHead(lab ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(lab || { error: "No such lab." }));
  });
  await new Promise((r) => learn.listen(learnPort, "127.0.0.1", r));
  const port = await freePort();
  const env = Object.assign({}, process.env, {
    POCKETCODE_LEARN_URL: "http://127.0.0.1:" + learnPort,
    PATH: path.join(REPO, "bin") + path.delimiter + process.env.PATH
  });
  const previewPort = await freePort();
  const server = spawn("python3", [path.join(REPO, "lite", "server.py"), "--port", String(port), "--preview-port", String(previewPort),
    "--root", root, "--state-dir", state],
    { env, stdio: ["ignore", "ignore", "pipe"] });
  let serverErr = "";
  server.stderr.on("data", (d) => { serverErr += d; });
  const url = "http://127.0.0.1:" + port + "/";
  await waitFor(url + "healthz", 10000);
  const token = fs.readFileSync(path.join(state, "token"), "utf8").trim();
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 393, height: 850 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Sign this browser in, as opening the address "pocketcode url" prints does.
  if (!(options && options.signedOut)) {
    await page.goto(url + "?token=" + token);
  }
  return {
    page, url, root, state, token, errors, context, browser, learnPort, previewPort,
    serverLog: () => serverErr,
    async close() {
      await browser.close();
      server.kill();
      learn.close();
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(state, { recursive: true, force: true });
    }
  };
}

module.exports = { start, PY_LAB, ARGS_LAB, REPO };
