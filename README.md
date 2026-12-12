# PocketCode (working name)

A pre-configured, VS Code-style IDE for **practising coding fundamentals** that runs in the browser on **Android phones, Linux, and Windows**.

It is not a new editor. It packages [code-server](https://github.com/coder/code-server) (the open-source VS Code core served to a browser) with the runtimes, extensions, settings, an on-screen key row, and AI tab autocomplete already set up.

> **Status:** M1 to M6 built. M3 confirmed working on a real phone. **PocketCode Lite** (a light phone-first editor, added on request) is built and is what the launcher app now opens. **Waiting for on-device tests:** PocketCode Lite, the launcher APK, the phone layout of the full IDE, and the Windows installer. This README is the build spec. Section 12 tells the coding agent what to build and in what order.
>
> | Milestone | State | Verified | Not verified |
> |---|---|---|---|
> | **M1** Linux installer, CLI, config | Done | Ubuntu 24.04 container: `install-linux.sh` exits 0 on a first and a repeat run; all 16 extension IDs exist on Open VSX and install; `pocketcode doctor` all PASS; `start` / `status` / `stop` work and `stop` leaves no process behind. A leftover PID file pointing at an unrelated process (the state after a reboot) is ignored: `stop` does not kill it and `start` starts normally. | A truly fresh machine: Node.js, PostgreSQL and Redis were preinstalled in the test container, so the NodeSource step never ran. The unpinned `code-server.dev/install.sh` call (the test network blocks its "latest release" lookup, so code-server 4.150.0 was installed with the same script and an explicit version). `pocketcode update`. Non-root runs with `sudo`. WSL2. |
> | **M2** `pocketcode-keys` | Done | Headless Chromium at 412 px wide against code-server 4.150.0: 35 checks covering every button in section 8 in both modes, page cycling, mode toggle, and the enable setting; re-run on a clean install, both with no terminal yet and with one left over. Also checked (v0.2.1): two fast taps (`( )` then `" "`) nest correctly; after a page reload with a file open the row shows editor keys; closing the last terminal returns to editor keys. `✓` commits a real Continue suggestion (M6). Widest page (terminal) ends at 354 px. | Real touch input and the on-screen keyboard staying open after a tap (phone only). `⇥` accepting an item from the IntelliSense list. Screens narrower than about 360 px. |
> | **M3** Termux installer + shim | Done | Run on a real phone (Android, arm64, Termux from F-Droid): packages, code-server, all extensions and the key row build installed after three fixes found there (code-server's bundled Node not linking, the packaging tool's install script and its secret scan failing on Android). The owner reported it works. | The full on-phone checklist (key row fit, keyboard staying open after a tap, `▶` running `hello.py`, stop/start) has not been reported item by item. The lite default and `pocketcode add` / `remove` have only run on Linux. |
> | **M4** samples + troubleshooting | Done (started early, on request, while M3 is on the phone) | On Ubuntu 24.04, following only each file's comments: `hello.py`; `practice.sql` on SQLite (twice) and on PostgreSQL 16; `redis_basics.py` with and without Redis running; `tinydb_basics.py` (twice); Live Server serves `tailwind/index.html`. | Tailwind styling in a browser (the test network blocks the CDN). The Convex guide past the first `npm create convex` prompt (needs a Convex login). Every sample on Android. Troubleshooting entries for Android, Windows, Atlas and Ollama are written from documentation, not reproduced. |
> | **M5** `install-windows.ps1` | Written, **never run on Windows** | PowerShell 7 parses it, and 15 logic checks pass against a simulated `wsl` command: WSL missing with and without administrator rights, no Ubuntu (installed without administrator rights), Ubuntu without a user account, WSL 1 conversion, UTF-16 output, installer failure, branch option. The bash command it sends into Ubuntu is syntactically valid. | Everything on real Windows: `wsl --install`, the restart-and-re-run flow, Windows PowerShell 5.1, the sudo prompt, whether `wsl.exe` output and prompts show in the console, reaching the IDE from a Windows browser. |
> | **M6** Continue config + docs | Done against a stand-in server | With `pocketcode add ai` and the shipped `continue-config.example.yaml` (only the IP changed): Continue 2.0.0 requested a completion over the Ollama protocol, the grey suggestion appeared in a Python file, and the key row's `✓` wrote it into the file. Also passes with browser clipboard permission denied when the launcher app's clipboard script is loaded. | A real Ollama server and a real model (the test network cannot download one; a small stand-in server returned a fixed completion). Option B (cloud API). The Android half of the clipboard bridge. |
> | **PocketCode Lite** (`lite/`, added on request) | Done on Linux, **not run on a phone** | Chromium emulating a 393 px phone with touch, 200 of 201 checks pass (the one miss is a deliberate bad request the test sends itself): open/edit/autosave, tabs restored after reload, key row types without taking focus, run Python with keyboard input, Stop, error exit codes, SQL result tables and SQL errors, JavaScript, HTML opening in a separate tab that cannot call the editor's API, new/rename/delete, package install from the list (pip), Python completion with jedi, menu → full IDE, syntax-error bar, traceback links, find and replace, every pencil-key action (the editor keeps focus), database browser, Python console, shell command, import and download, starter templates, several SQL statements on one line and BEGIN/ROLLBACK, previews on their own port (the page can fetch its own files and use modules, cannot call the editor, reloads after a save), install button for a missing module, tabs following files changed on disk, Format, start/stop through `pocketcode lite` as a detached process. Bug-fix round: input prompts show before you type, an **End** button for programs that read all input, progress lines that rewrite themselves, a running program found again after a page reload, a double tap on Run starting one program, two saves of one file never mixing, a failed save retried and never thrown away on close, Windows line endings kept, replace-all with overlapping matches. Search in all files (tap a result to open it at that line) and download of a folder, or all projects, as a zip. Third bug-fix round: an endless print loop keeps the page responsive and Stop works within seconds, a program is found again after the connection pauses (no second copy), a command that leaves a background child still finishes, search is not blocked by special files and its line numbers match the editor, backups include hidden folders (`.git`), empty folders and files with odd dates or names, a failed download shows a page with a way back, C programs using `math.h` link. Also: run with arguments, light theme, search by file name. Fourth round: two editors open on one file warn instead of overwriting each other, a refresh from disk can no longer put old text back after a newer save, SQL shows big integers exactly and long values on tap, a file of 3,000 INSERTs runs in one transaction, Format keeps JSON numbers as written, the database browser opens files with `%` in the name and text that is not UTF-8, `pocketcode stop` finds a server whose PID file is gone. Also: snippets, duplicate, move, share. Fifth round, simpler screen: six-button top bar, one ⚙ sheet for settings and tools instead of an 18-item menu, a shorter ✎ menu, language-aware key row, a Create table form, SQL output that shows results instead of a list of OKs, running a selection, a welcome on first start. Sixth round: `pocketcode start` opens this editor (the full IDE moved to `pocketcode ide`), a language dropdown in the top bar and in New file, settings cut to text size and theme. Seventh round: Back closes the open panel, share sheet and keep-screen-on in the app, installable from Chrome (manifest, icons; Chrome reports it installable). Requests from other sites, other Host names and paths outside the projects folder are refused. Server memory when idle: about 22 MB (the full IDE measured about 1,115 MB). | Everything on Android: the on-screen keyboard staying open on key taps, the layout above the keyboard, `pkg install python-*` for compiled packages, C++ (C was checked on Linux), speed on a low-end phone. |
> | **Launcher APK** | Written, **not run on any device** | The Java type-checks against the Android 14 framework classes. The Termux settings step is idempotent. | Everything on a phone: install, the Termux permission prompt, starting the IDE through Termux, keyboard resizing, links opening in the browser, recovery after Android kills the page to free memory. |
>
> Section 10 has settings beyond the original spec, added on request:
> - Workspace trust off (no trust prompt, no "Restricted Mode" badge crowding the key row); Chat side panel hidden.
> - `chat.disableAIFeatures`: removes code-server's built-in Copilot/Chat UI and its two background processes (about 200 MB). Checked: grey suggestions from other extensions (Continue) still appear.
> - `editor.inlineSuggest.keepOnBlur`: without it, tapping the key row's `✓` drops the grey suggestion before it can be accepted. Checked with a test extension: `✓` commits the suggestion.
> - Android only (`config/settings.android.json`): the title bar's command center, layout buttons and back/forward arrows are hidden, and `pocketcode.keys.phoneLayout` is on. `NODE_OPTIONS` is cleared in the IDE terminal so your own `npm install` sees the real platform (clearing checked on Linux; effect on Android not checked). Found from a screenshot of a real phone where the editor was 68 px wide; checked at 412 px: editor 404 px wide after opening a file, key row and typing follow the terminal and back.
> - Extension telemetry off, and a low-end-phone group: no extension auto-update, reduced motion, fewer file watchers, capped TypeScript server memory, no task auto-detection.

---

## Install on an Android phone

PocketCode has no APK of its own. It runs inside **Termux**, which you install once:

1. Download the Termux APK from F-Droid: **<https://f-droid.org/packages/com.termux/>** (scroll to "Download APK"). Or from the Termux project's own releases: <https://github.com/termux/termux-app/releases> (pick the `arm64-v8a` file for most phones).
   Do **not** use the Play Store version. It is outdated and the installer will fail.
2. Open the downloaded file and allow your browser to install apps when Android asks.
3. Open Termux and paste:

```bash
pkg update -y && pkg install -y git
git clone -b claude/trusting-thompson-jlv1if https://github.com/dnggr/pocketcode.git
bash pocketcode/installer/install-termux.sh
pocketcode doctor
pocketcode start
```

4. Open `http://127.0.0.1:8081` in Chrome, then menu → **Add to Home screen**. Or use the launcher app below.

### Two editors: PocketCode Lite and the full IDE

| | PocketCode Lite | Full IDE |
|---|---|---|
| Start | `pocketcode start` (or just `pocketcode`) → `http://127.0.0.1:8081` | `pocketcode ide` → `http://127.0.0.1:8080` |
| What it is | Our own small editor, made for a phone screen | code-server (VS Code in the browser) |
| Memory | about 22 MB for the server | about 1.1 GB |
| Best for | Low-end phones, quick practice | Debugger, extensions, big projects |

**The screen.** Top bar, left to right: **☰** your files · **🔍** find and replace · **Python ▾** the language of the open file (pick another and `hello.py` becomes `hello.js`) · **>_** output · **▶** run (turns into a red stop button while running) · **+** new file · **⚙** settings and tools. Below it: tabs, the editor, the output, and a key row above the keyboard whose first keys match the language of the open file. The first start shows a short welcome; **⚙ → Help** shows it again.

PocketCode Lite has: tabs, syntax colours, autocomplete, a key row above the keyboard, a **Run** button, an output panel where you can type input for your program (**Send** for a line, **End** when the program reads until the end of input), and a files drawer. Your files live in `~/projects`.

- **Run** works for `.py`, `.js`, `.sh`, `.c`, `.cpp` and `.sql`. `.html` opens in your phone's browser (from `http://127.0.0.1:8082`), and that browser tab reloads by itself whenever you change a file in the editor.
- **SQL**: a `.sql` file runs on a SQLite database file next to it with the same name (`shop.sql` → `shop.db`). Results show as tables right under the code; statements that only change things are summed up in one line (tap it for the list). Tap a cell that is cut short to see all of it. **Select part of the file and tap ▶** to run only that part.
- **Create a table without typing SQL**: in a `.sql` file tap the **+ table** key. Fill in the table name and columns (type, primary key, not empty, auto number, unique), tap **Create**: the `CREATE TABLE` is written into the file and run.
- **Python packages** (⚙ → Python packages): install any package on pypi.org by name, or tap one from the list of popular ones. On Android, packages that need compiling (numpy, pandas...) are installed from Termux's own `python-*` packages when Termux has them. Install `jedi` there for smarter Python autocomplete.
- **Errors point at the line.** While you type, Python and JSON syntax errors show in a red bar above the editor; tap it to jump there. After a run, tap the underlined `File "...", line N` in a traceback to open that line.
- **The pencil key (✎)** at the start of the key row opens edit actions that are fiddly with a finger: snippets, select all, copy, cut, paste, duplicate, delete or move a line, go to line. **⇥ ⇤** indent and unindent.
- **Find and replace** (🔍): a bar with previous/next, a match count, Replace and All.
- **Search all files** (🔍 → All files): finds text in every file of `~/projects`, and files whose name contains it; tap a result to open the file at that line.
- **Run with arguments** (✎ menu): type command-line arguments for the open file, for example `data.csv --verbose`. Run keeps using them for that file until you empty them.
- **New file** (+): pick the language from a list, type a name, tap Create. The ending (`.py`, `.sql`...) is added for you.
- **⚙ Settings**: text size and dark or light theme (light is easier to read in sunlight). Long lines wrap by default; the ✎ menu turns that off.
- While a program runs the screen stays on (where the browser allows it), and the phone vibrates when a run longer than 10 seconds ends.
- **Snippets** (pencil key ✎ → Insert snippet…): ready-made loops, functions, classes, SQL statements and HTML pieces for the kind of file that is open, inserted at the cursor with the right indentation. **✎ → Share…** sends the file's text (or the selection) to another app.
- **Two places, one file**: if the same file is changed in another tab, in the app, or by a program while you have your own edits, Lite asks which version to keep instead of overwriting.
- **Database browser**: tap a `.db` file in the files drawer to see its tables, then tap a table to see its columns and rows.
- **Python console** (⚙): an interactive Python prompt in the output panel. **Run a command** (⚙): one shell command in the current folder, for example `git status` or `python -m pytest`.
- **Missing module?** When a run ends with `No module named ...`, the output shows an Install button for it.
- **Format file** (✎ menu) tidies JSON, and Python when the `black` package is installed. **Copy** (in the output bar) copies the whole output panel, for example to ask someone for help. **Help** (⚙) lists what every button does.
- Open tabs follow the disk: when your program or a command changes an open file, the tab updates, unless you have unsaved edits in it.
- Tap a line number to select that line.
- **Import** (files drawer) copies files from the phone into the current folder (up to 8 MB each). **Download to phone**, **Duplicate** and **Move…** are in each file's `⋯` menu. A folder's `⋯` menu has **Download as zip**, and **⚙ → Back up all files** saves all of `~/projects` to the phone's Downloads (everything except `node_modules` and `__pycache__`).
- **New files start with a small runnable example** for `.py`, `.js`, `.sql`, `.html`, `.c`, `.cpp` and `.sh`.
- **⚙ → Open the full IDE** starts code-server and switches to it. In the app, Back returns to PocketCode Lite.

### What the installer puts on the phone, per language

| Language in the dropdown | Installed | Libraries included | Add more |
|---|---|---|---|
| Python | `python`, `pip` | Full standard library (sqlite3, json, csv, math, random, datetime, re, urllib...) plus `redis`, `tinydb`, `pymongo` | ⚙ → Python packages (any name from pypi.org; numpy, pandas... come from Termux's own packages) |
| JavaScript | Node.js LTS | Node's built-in modules (fs, http, path, crypto...) | `npm install <name>` in ⚙ → Run a command, inside your project folder |
| C, C++ | clang (Termux) / gcc and g++ (Linux) | C and C++ standard libraries, `math.h` linked | `pkg install <library>` in Termux |
| SQL | Python's built-in SQLite | All of SQLite | – |
| Shell | bash | Termux's usual command-line tools | `pkg install <tool>` |
| HTML, CSS | nothing needed | Opens in the phone's browser | – |
| JSON, Markdown, Text | nothing needed | Edit only (JSON can be formatted and checked) | – |

clang is about 300 MB once installed. On a phone short of space, install without it: `POCKETCODE_SKIP_CLANG=1 bash installer/install-termux.sh` (C and C++ then say "No C compiler" until you run `pkg install clang`).

### Optional: the PocketCode launcher app (APK)

A small app that gives PocketCode its own icon. Tap it and it asks Termux to start PocketCode Lite, then shows it full screen. Output from your programs appears in the output panel inside the app. Web pages you build and outside links open in your phone's browser. The full IDE is one menu item away.

It does **not** replace Termux: Android does not allow an app to run downloaded programs such as Python or Node from its own storage, so the IDE keeps running inside Termux.

1. Finish the Termux install above first (the installer turns on the Termux setting the app needs).
2. Download: **<https://github.com/dnggr/pocketcode/releases/download/apk-latest/pocketcode-launcher.apk>**
3. Open the file and install it. On first start, allow "Run commands in Termux environment".

Inside the app: the phone's **Back** button closes whatever is open (menu, dialog, files, settings, find bar, output) before it hides the app; **Share…** opens the phone's share sheet; the screen stays on while a program runs; a long run ends with a short buzz.

**No APK? Install it from Chrome instead.** With `pocketcode start` running, open `http://127.0.0.1:8081` in Chrome, tap **⋮ → Add to Home screen → Install**. You get a PocketCode icon that opens the editor full screen, without the browser bar. Unlike the APK it cannot start PocketCode by itself: if the icon shows "This site can't be reached", run `pocketcode start` in Termux first.

Notes:
- It is a debug-signed test build. If Android refuses to install a newer build over an older one, uninstall the old PocketCode app first. Your code lives in Termux and is not affected.
- Security: the installer sets `allow-external-apps = true` in `~/.termux/termux.properties`. With it, an app can run commands in Termux, but only after you grant that app the Termux run-command permission. Do not grant it to apps you do not trust.
- Source: `android/`. Built by `.github/workflows/android-apk.yml`.

The installer is still on the `claude/trusting-thompson-jlv1if` branch. It has been run on one real phone (Android, arm64); the launcher app has not been tested on a device yet. Once the branch is merged, drop `-b claude/trusting-thompson-jlv1if` from the clone command.

---

## 1. Scope

### Languages and tools (v1)

| In scope | Notes |
|---|---|
| **Python** | Run, lint, format, debug |
| **SQL** | SQLite (zero setup) and PostgreSQL |
| **NoSQL** | Redis and TinyDB locally; MongoDB through the Atlas cloud free tier |
| **Convex** | Through `npx convex dev` against a cloud dev deployment (needs internet) |
| **Tailwind CSS** | With class-name IntelliSense and live preview |

**Required supporting stack** (cannot be removed): Node.js, JavaScript/TypeScript, HTML, CSS. Tailwind and Convex do not work without them, and VS Code supports them out of the box.

### Features (v1)

1. One-command install on Android (Termux), Linux, and Windows (WSL2).
2. Built-in extension pack, installed automatically.
3. Phone-friendly default settings.
4. **On-screen key row** (Tab, Esc, arrows, symbols, terminal control keys), with the **Unexpected Keyboard** app as the documented fallback.
5. **AI tab autocomplete** (grey inline suggestions, press Tab to accept).
6. Installable from the phone's browser as a PWA (full screen, home-screen icon).

### Out of scope

- Docker.
- iOS as a host.
- Writing an editor from scratch.
- Microsoft's extension marketplace, and the "VS Code" name or logo.
- A single self-contained APK with Linux inside (see section 11). The optional launcher APK still needs Termux.

---

## 2. Architecture

```
┌──────────────────── BROWSER (Chrome on phone, any browser on PC) ───────────────────┐
│  VS Code workbench (PWA)                                                             │
│   ├─ pocketcode-keys extension  → on-screen key row                                  │
│   └─ Continue extension         → AI tab autocomplete                                │
└───────────────────────────────────────▲──────────────────────────────────────────────┘
                                        │ http://127.0.0.1:8080
┌───────────────────────────────────────┴──────────────────────────────────────────────┐
│ code-server                                                                          │
│   ├─ extension host (extensions from Open VSX)                                       │
│   ├─ integrated terminal (bash)                                                      │
│   └─ runtimes: Python, Node.js, SQLite, PostgreSQL, Redis, git                       │
└──────────────┬─────────────────────────────────────────────┬─────────────────────────┘
               │ HTTPS (internet)                            │ HTTP (LAN / Tailscale / internet)
   Convex cloud, MongoDB Atlas                    Autocomplete model (Ollama on a PC, or a cloud API)
```

| Platform | Where code-server runs | How you open it |
|---|---|---|
| Android | Termux (from F-Droid) | Chrome → `http://127.0.0.1:8080` → Add to Home screen |
| Linux | Native | Any browser → `http://127.0.0.1:8080` |
| Windows | Inside WSL2 (code-server has no native Windows build) | Any browser → `http://127.0.0.1:8080` |

---

## 3. Hard limits

| Limit | Consequence |
|---|---|
| A phone cannot run a useful autocomplete model | AI autocomplete needs a model **somewhere else**: Ollama on your PC, or a cloud API key. Without one, you still get normal IntelliSense and snippets on Tab. |
| A VS Code extension cannot draw custom UI over the editor | The key row lives in the **status bar** (bottom strip). It sends keys and commands but cannot act as a held-down Ctrl modifier. Unexpected Keyboard covers real Ctrl combos. |
| Android is not Linux to code-server | Extensions refuse to install until the `android-as-linux.js` shim is loaded (section 6). |
| Extensions that bundle Linux binaries do not run on Android | Ruff is the known case: install Ruff from Termux and point the extension at it (section 7). |
| Tailwind v4 uses native binaries | May fail to install on Android. Fallback is Tailwind v3 or the Tailwind Play CDN script (section 7). |
| MongoDB server has no Termux package | Use MongoDB Atlas free tier. Redis and TinyDB cover offline NoSQL practice. |
| Convex needs internet | The dev deployment is in Convex's cloud. |
| Android kills background apps | Run `termux-wake-lock` and disable battery optimisation for Termux. |
| RAM | 6 GB or more recommended. 4 GB works for small files. |

---

## 4. Phone UI design

Principles: the editor gets the most pixels, one panel at a time, everything reachable by thumb.

### Editor (portrait)

```
┌──────────────────────────────────┐
│ app.py                    ▶  ⋮   │  single tab + Run button
├──────────────────────────────────┤
│  1  def greet(name):             │
│  2      return f"Hi {name}"      │
│  3                               │
│  4  for n in ["Ana", "Ben"]:     │
│  5      print(greet(n))░░░░░░░░  │  ░ = grey AI suggestion, Tab accepts
│                                  │
├──────────────────────────────────┤
│  📁    🔍    ⑂    🧩             │  activity bar (moved to bottom)
├──────────────────────────────────┤
│ ⇥  ✓  ←  ↓  ↑  →  ↶  ↷  ⌨  ⋯   │  key row (status bar), ⋯ = next page
├──────────────────────────────────┤
│        [ phone keyboard ]        │
└──────────────────────────────────┘
```

### Key row pages

| Page | Buttons |
|---|---|
| **1. Navigate** | `⇥` Tab · `✓` accept AI suggestion · `←` `↓` `↑` `→` · `↶` undo · `↷` redo · `⌨` mode (EDITOR/TERMINAL) · `⋯` next page |
| **2. Symbols** | `( )` · `[ ]` · `{ }` · `" "` · `:` · `=` · `_` · `#` · `/` · `⋯` |
| **3. Actions** | `Esc` · `💾` save · `▶` run file · `⌘` command palette · `//` toggle comment · `⇤` outdent · `>_` toggle terminal · `⋯` |
| **Terminal mode** (replaces page 1) | `⇥` Tab · `^C` · `^D` · `^L` · `↑` `↓` history · `←` `→` · `Esc` · `⌨` mode · `⋯` |

### Side panel and terminal

- Side panel (Explorer, Search, Git, Extensions) opens over the editor and closes when a file is tapped.
- Terminal opens as the bottom panel; maximise it with the panel's maximise button.
- At tablet or desktop width the normal VS Code layout applies. The key row can be turned off with the setting `pocketcode.keys.enabled`.

---

## 5. Repository structure

```
pocketcode/
├─ README.md
├─ installer/
│  ├─ install-termux.sh        # Android
│  ├─ install-linux.sh         # Debian/Ubuntu, also used inside WSL2
│  ├─ install-windows.ps1      # enables WSL2 + Ubuntu, then runs install-linux.sh
│  ├─ extensions.txt           # core extensions, one Open VSX ID per line
│  ├─ extensions-db.txt        # optional group: database tools
│  ├─ extensions-ai.txt        # optional group: AI autocomplete
│  ├─ android-as-linux.js      # platform shim for Termux
│  └─ android-cpus.js          # build-time fix for os.cpus() on Android
├─ config/
│  ├─ settings.json            # copied to code-server User/settings.json
│  ├─ settings.android.json    # phone layout overlay, merged in by install-termux.sh
│  ├─ keybindings.json
│  └─ continue-config.example.yaml
├─ pocketcode-keys/            # our VS Code extension (key row)
│  ├─ package.json
│  ├─ tsconfig.json
│  └─ src/extension.ts
├─ bin/
│  └─ pocketcode               # lite | start | stop | status | update | doctor | add | remove
├─ lite/                       # PocketCode Lite: the light phone-first editor
│  ├─ server.py                # Python standard library only: files, run, SQL, pip
│  └─ web/                     # the page: index.html, app.js, app.css, vendor/ (CodeMirror 5, MIT)
├─ android/                    # launcher app: starts PocketCode Lite through Termux, shows it in a WebView
├─ .github/workflows/
│  └─ android-apk.yml          # builds the launcher APK and publishes the apk-latest pre-release
├─ samples/                    # one runnable starter per language
│  ├─ python/hello.py
│  ├─ sql/practice.sql
│  ├─ nosql/redis_basics.py
│  ├─ nosql/tinydb_basics.py
│  ├─ tailwind/index.html
│  └─ convex/README.md
└─ docs/
   └─ troubleshooting.md
```

---

## 6. Installer spec

All three installers must be **idempotent** (safe to run twice) and must finish by printing the URL to open.

### Common steps (every platform)

1. Install packages (table below).
2. Install code-server.
3. Copy `config/settings.json` and `config/keybindings.json` into code-server's user data folder (`~/.local/share/code-server/User/`). Back up existing files first.
4. Install every ID in `installer/extensions.txt` with `code-server --install-extension <id>`. Log failures and continue; print a summary at the end.
5. Build `pocketcode-keys` into a `.vsix` and install it.
6. Copy `config/continue-config.example.yaml` to `~/.continue/config.yaml` only if that file does not exist.
7. Install `bin/pocketcode` onto the PATH.
8. Write code-server config: bind `127.0.0.1:8080`, auth `none` (localhost only).

### Packages

| | Termux (`pkg install`) | Debian/Ubuntu (`apt install`) |
|---|---|---|
| Editor | `tur-repo`, then `code-server` | `curl -fsSL https://code-server.dev/install.sh \| sh` |
| Python | `python`, `ruff` | `python3`, `python3-pip`, `python3-venv`; `pip install ruff` |
| Node | `nodejs-lts` | Node.js LTS (NodeSource or nvm) |
| SQL | `sqlite`, `postgresql` | `sqlite3`, `postgresql` |
| NoSQL | `redis`; `pip install redis tinydb pymongo` | `redis-server`; `pip install redis tinydb pymongo` |
| Tools | `git`, `ripgrep`, `openssh` | `git`, `ripgrep`, `curl` |

### Android-only steps

- Run `termux-setup-storage` and `termux-wake-lock`.
- Start code-server with the platform shim so server-side extensions install:

```bash
# installer/android-as-linux.js
Object.defineProperty(process, "platform", { get() { return "linux"; } });
```

```bash
NODE_OPTIONS="--require $PREFIX/share/pocketcode/android-as-linux.js" code-server
```

- Add to the settings: `"ruff.path": ["/data/data/com.termux/files/usr/bin/ruff"]`.

### Windows-only steps

`install-windows.ps1` checks for WSL2, runs `wsl --install -d Ubuntu` if missing (tells the user to reboot and re-run), then runs `install-linux.sh` inside WSL.

### `bin/pocketcode` commands

| Command | Behaviour |
|---|---|
| `pocketcode start` | Start PocketCode Lite, the phone editor, in the background and print the URL (`http://127.0.0.1:8081`). Plain `pocketcode` and `pocketcode lite` do the same. |
| `pocketcode ide` | Start the full IDE (code-server) in the background (with the shim on Android), print the URL (`http://127.0.0.1:8080`) |
| `pocketcode stop` | Stop both |
| `pocketcode status` | Running or not, port, version |
| `pocketcode update` | Update code-server and reinstall extensions |
| `pocketcode doctor` | Check each runtime and extension, print PASS/FAIL per item with the fix |
| `pocketcode add <group>` | Install an optional extension group: `db` or `ai` |
| `pocketcode remove <group>` | Uninstall an optional extension group |

---

## 7. Language setup

| Stack | Extensions (Open VSX IDs) | How to run | Sample |
|---|---|---|---|
| Python | `ms-python.python`, `ms-python.debugpy`, `detachhead.basedpyright`, `charliermarsh.ruff` | `python file.py` or the ▶ button | `samples/python/hello.py` |
| SQL | `mtxr.sqltools`, `mtxr.sqltools-driver-sqlite`, `mtxr.sqltools-driver-pg` | `sqlite3 practice.db < practice.sql`, or run queries from SQLTools | `samples/sql/practice.sql` |
| NoSQL | `cweijan.vscode-database-client2`, `mongodb.mongodb-vscode` | `redis-server &` then `python redis_basics.py`; TinyDB needs no server | `samples/nosql/` |
| Convex | none needed (TypeScript is built in) | `npm create convex@latest`, then `npx convex dev` | `samples/convex/README.md` |
| Tailwind | `bradlc.vscode-tailwindcss`, `ritwickdey.LiveServer` | Open `index.html` with Live Server | `samples/tailwind/index.html` |
| General | `esbenp.prettier-vscode`, `usernamehw.errorlens`, `christian-kohler.path-intellisense`, `mikestead.dotenv`, `Continue.continue` | | |

Verify each ID on [open-vsx.org](https://open-vsx.org) and replace any that are missing.

**Lite default (for low-end phones).** Only the core set in `installer/extensions.txt` is installed: Python, Tailwind and General, minus Continue. Two groups are opt-in because they load at startup whether or not you use them:

| Group | File | Extensions | RAM cost (measured on Linux x86-64) | Commands |
|---|---|---|---|---|
| `db` | `installer/extensions-db.txt` | SQLTools + both drivers, Database Client, MongoDB | about 315 MB | `pocketcode add db` / `pocketcode remove db` |
| `ai` | `installer/extensions-ai.txt` | Continue | about 230 MB | `pocketcode add ai` / `pocketcode remove ai` |

Measured with a Python file open at phone width: 1,809 MB of server-side memory with everything installed, 1,115 MB with the lite default. SQL, Redis and TinyDB practice work from the terminal without the `db` group. AI autocomplete (section 9) needs `pocketcode add ai` first.

**Tailwind on Android:** the sample uses the Tailwind Play CDN `<script>` tag so it works with no build step. For a real project try `npm install tailwindcss @tailwindcss/cli`; if the native binary fails on Android, use `tailwindcss@3`.

**NoSQL without internet:** Redis (key-value) and TinyDB (document store in a JSON file) run fully offline. MongoDB practice uses an Atlas free-tier connection string in `.env`.

---

## 8. Key row extension spec (`pocketcode-keys`)

A normal VS Code extension. No webviews, no DOM patching.

- **UI:** `vscode.window.createStatusBarItem` for each button, left-aligned, ordered by priority. Only the current page's buttons are shown.
- **Activation:** `onStartupFinished`.
- **State:** current page (1 to 3) and mode (`editor` or `terminal`), stored in `workspaceState`.
- **Settings:** `pocketcode.keys.enabled` (boolean, default `true`), `pocketcode.keys.symbols` (string array, to customise page 2), `pocketcode.keys.phoneLayout` (boolean, default `false`; the Android installer turns it on).
- **Phone layout:** with `pocketcode.keys.phoneLayout` on, the side bar closes whenever a file or the terminal takes focus, and the Chat side bar is closed at startup, so the editor and terminal get the full screen width.

| Button | Editor mode | Terminal mode |
|---|---|---|
| Tab | command `tab` | `sendSequence` `\t` |
| ✓ | `editor.action.inlineSuggest.commit` | hidden |
| ← ↓ ↑ → | `cursorLeft`, `cursorDown`, `cursorUp`, `cursorRight` | `sendSequence` `\u001b[D`, `\u001b[B`, `\u001b[A`, `\u001b[C` |
| Undo / Redo | `undo`, `redo` | hidden |
| Esc | `hideSuggestWidget`, `editor.action.inlineSuggest.hide`, `cancelSelection`, `closeFindWidget` (run all) | `sendSequence` `\u001b` |
| ^C ^D ^L | hidden | `sendSequence` `\u0003`, `\u0004`, `\u000c` |
| Symbols | command `type` with `{ "text": "<symbol>" }`; pairs like `( )` insert both and move the cursor between them | `sendSequence` with the symbol |
| Save | `workbench.action.files.save` | same |
| Run | `python.execInTerminal` for `.py`; otherwise `workbench.action.debug.run` | hidden |
| Palette | `workbench.action.showCommands` | same |
| Comment | `editor.action.commentLine` | hidden |
| Outdent | `outdent` | hidden |
| Terminal | `workbench.action.terminal.toggleTerminal` | same |
| ⌨ mode | toggle mode; also switch automatically on `window.onDidChangeActiveTerminal` and `window.onDidChangeActiveTextEditor` | same |
| ⋯ | next page | next page |

Terminal sequences are sent with `workbench.action.terminal.sendSequence` and `{ "text": "..." }`.

### Fallback: Unexpected Keyboard

The status-bar key row cannot hold Ctrl as a modifier. For real shortcuts (Ctrl+S, Ctrl+P, Ctrl+Shift+P, Ctrl+/), install **Unexpected Keyboard** from F-Droid or Play Store. It has Tab, Esc, Ctrl, Alt, and arrows on swipe gestures. `install-termux.sh` must print this recommendation at the end, and `docs/troubleshooting.md` must cover it. A Bluetooth keyboard also works with no setup.

---

## 9. AI tab autocomplete

Provided by the open-source **Continue** extension (`Continue.continue`). It is not installed by default: run `pocketcode add ai` first. It shows grey inline code as you type; **Tab** (or the `✓` key-row button) accepts it, **Esc** dismisses it.

Continue needs a model. Pick one and edit `~/.continue/config.yaml`.

### Option A: Ollama on your own PC (free, private, works on home Wi-Fi)

On the PC:

```bash
ollama pull qwen2.5-coder:1.5b
OLLAMA_HOST=0.0.0.0 ollama serve
```

`~/.continue/config.yaml` on the device running PocketCode:

```yaml
name: PocketCode
version: 1.0.0
schema: v1

models:
  - name: Autocomplete (PC Ollama)
    provider: ollama
    model: qwen2.5-coder:1.5b
    apiBase: http://192.168.1.50:11434   # your PC's LAN or Tailscale IP
    roles:
      - autocomplete
```

When PocketCode runs on the same PC as Ollama, use `apiBase: http://127.0.0.1:11434`.

### Option B: cloud API (works anywhere with internet)

```yaml
name: PocketCode
version: 1.0.0
schema: v1

models:
  - name: Autocomplete (Codestral)
    provider: mistral
    model: codestral-latest
    apiKey: YOUR_API_KEY
    roles:
      - autocomplete
```

Check the provider's current pricing and free allowance before relying on it. Never commit the API key.

### Clipboard permission

Continue reads the clipboard before every suggestion and shows nothing when that is refused. In Chrome, tap **Allow** when the page asks for clipboard access. The launcher app handles this itself.

### Option C: no AI

Skip the config. Tab still completes from IntelliSense (BasedPyright, TypeScript, Tailwind) and snippets.

`config/continue-config.example.yaml` ships Option A with a placeholder IP and Option B commented out.

**For learning:** autocomplete writes code you have not yet learned to write. Toggle it off from the Continue status-bar item when drilling fundamentals.

---

## 10. Default settings (`config/settings.json`)

```json
{
  "workbench.activityBar.location": "bottom",
  "workbench.editor.showTabs": "single",
  "workbench.startupEditor": "none",
  "workbench.colorTheme": "Default Dark Modern",
  "breadcrumbs.enabled": false,
  "editor.minimap.enabled": false,
  "editor.wordWrap": "on",
  "editor.fontSize": 14,
  "editor.glyphMargin": false,
  "editor.folding": false,
  "editor.inlineSuggest.enabled": true,
  "editor.tabCompletion": "on",
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "[python]": { "editor.defaultFormatter": "charliermarsh.ruff" },
  "terminal.integrated.fontSize": 13,
  "files.autoSave": "afterDelay",
  "python.terminal.activateEnvironment": true,
  "telemetry.telemetryLevel": "off",
  "security.workspace.trust.enabled": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "pocketcode.keys.enabled": true,

  "chat.disableAIFeatures": true,
  "editor.inlineSuggest.keepOnBlur": true,

  "continue.telemetryEnabled": false,
  "mdb.sendTelemetry": false,
  "database-client.telemetry.usesOnlineServices": false,

  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "extensions.ignoreRecommendations": true,
  "update.mode": "none",
  "workbench.enableExperiments": false,
  "workbench.reduceMotion": "on",
  "editor.smoothScrolling": false,
  "editor.cursorSmoothCaretAnimation": "off",
  "editor.stickyScroll.enabled": false,
  "editor.occurrencesHighlight": "off",
  "files.watcherExclude": {
    "**/.git/objects/**": true,
    "**/node_modules/**": true,
    "**/.venv/**": true,
    "**/__pycache__/**": true
  },
  "search.exclude": { "**/node_modules": true, "**/.venv": true },
  "typescript.tsserver.maxTsServerMemory": 1024,
  "typescript.disableAutomaticTypeAcquisition": true,
  "npm.autoDetect": "off",
  "task.autoDetect": "off"
}
```

---

## 11. Roadmap

| Milestone | Deliverable | Acceptance test |
|---|---|---|
| **M1** | `installer/install-linux.sh`, `extensions.txt`, `config/`, `bin/pocketcode` | Fresh Ubuntu: one command, then `pocketcode doctor` is all PASS |
| **M2** | `pocketcode-keys` extension | Every button in section 8 works in both modes; pages cycle; setting disables it |
| **M3** | `install-termux.sh` + shim | Fresh Termux on a real phone: one command, IDE opens in Chrome, extensions installed, `hello.py` runs |
| **M4** | `samples/` + `docs/troubleshooting.md` | Each sample runs by following only its own comments |
| **M5** | `install-windows.ps1` | Fresh Windows 11: script, reboot if asked, re-run, IDE opens |
| **M6** | Continue config + docs | Grey suggestion appears in `hello.py` with Option A; Tab accepts it |
| **Launcher APK** (pulled forward on request) | `android/` + `.github/workflows/android-apk.yml` | Tap the icon on a phone with PocketCode installed in Termux: the IDE starts and opens full screen |
| **Later** | Tauri desktop window | Not part of v1 |

A single APK with Linux bundled inside is deliberately excluded: Android blocks apps from running downloaded binaries, which is why Termux itself is distributed outside the normal Play Store rules.

---

## 12. Instructions for the coding agent

1. Build milestones **in order**, M1 to M6. Finish and self-test one before starting the next.
2. Everything in sections 5 to 10 is the spec. Do not add features, frameworks, or dependencies that are not listed.
3. Shell scripts: `bash`, `set -euo pipefail`, idempotent, no `sudo` in Termux, clear `[ OK ]` / `[FAIL]` output per step.
4. `pocketcode-keys`: TypeScript, VS Code Extension API only, zero runtime dependencies, packaged with `@vscode/vsce`.
5. Android cannot be tested from a PC. For M3, write the script, then give the user an exact checklist to run on the phone and wait for the results before changing anything.
6. Verify every extension ID in `extensions.txt` against open-vsx.org. If one is missing, propose a replacement instead of silently dropping it.
7. Never write real API keys or IP addresses into the repo. Use placeholders.
8. After each milestone, update the Status line at the top of this README and list what was verified and what was not.

---

## 13. Quick manual start (before anything is built)

Android (Termux from F-Droid):

```bash
pkg update -y && pkg upgrade -y
pkg install -y tur-repo
pkg install -y code-server python nodejs-lts git ripgrep sqlite postgresql redis ruff
termux-wake-lock
echo 'Object.defineProperty(process,"platform",{get(){return "linux"}})' > ~/android-as-linux.js
NODE_OPTIONS="--require $HOME/android-as-linux.js" code-server --bind-addr 127.0.0.1:8080 --auth none
```

Open `http://127.0.0.1:8080` in Chrome → menu → **Add to Home screen**. Install Unexpected Keyboard for Tab, Ctrl, and arrows.

Linux or WSL2:

```bash
curl -fsSL https://code-server.dev/install.sh | sh
code-server --bind-addr 127.0.0.1:8080 --auth none
```

---

## 14. Security and licensing

- Bind to `127.0.0.1` only. `--auth none` is acceptable only on localhost. Anyone who can reach the port gets a shell.
- Keep secrets in `.env` and keep `.env` in `.gitignore`.
- code-server and Code - OSS are MIT licensed. Extensions come from Open VSX only; each keeps its own licence.
- Do not use the "Visual Studio Code" name or logo.
- PocketCode Lite also listens on `127.0.0.1` only and has no password. It refuses requests that come from web pages on other sites. Your own HTML files are served from a second port (8082): for the browser that is a different site, so their scripts cannot call the editor on port 8081. Other apps on the same device can still reach it, exactly like the full IDE.
- PocketCode Lite's editor component is CodeMirror 5 (MIT), vendored in `lite/web/vendor/` with its licence.