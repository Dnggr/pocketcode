# PocketCode (working name)

A small code editor for **practising coding fundamentals on a phone**. It runs on **Android (inside Termux)**, **Linux** and **Windows (WSL2)**, and you use it in a browser or in the PocketCode app at `http://127.0.0.1:8081`.

It is our own editor (PocketCode Lite, in `lite/`): a Python server that uses only the standard library, plus one web page. The server takes about 22 MB of memory, so it runs on low-end phones. Write Python, JavaScript, C, C++, SQL, shell and HTML, then tap ▶.

> **Status:** PocketCode is PocketCode Lite only. The full IDE (code-server, port 8080) was removed on request. Nothing in this repository installs or starts it any more, and `pocketcode remove-ide` deletes an old copy.
>
> | Part | State | Verified | Not verified |
> |---|---|---|---|
> | **Editor** (`lite/`) | Done; **every language confirmed on a real phone** | **Real phone (Android 12, arm64; Python 3.13, Node 24, clang 21): `pocketcode selftest` 20 of 20 in 8 s** — Python (run, input, errors, standard library, tinydb, syntax check), JavaScript (run, input, errors), C (first compile 0.7 s, unchanged file 0.0 s, scanf, math.h, compile error line), C++ (first compile 3.2 s), Shell, SQL, HTML preview port, JSON format, zip backup. Linux: Chromium emulating a 393 px phone with touch: 200 of 201 checks pass (the one miss is a deliberate bad request the test sends itself). Covered: open/edit/autosave, tabs restored after reload, key row typing without taking focus, Run with keyboard input and Stop, error exit codes and traceback links, SQL result tables, errors, selections and transactions, JavaScript, C with `math.h`, HTML previews on their own port that cannot call the editor, new/rename/delete/duplicate/move, import, download, zip backup, search in all files, find and replace, package install (pip), Python completion with jedi, syntax-error bar, database browser, Python console, shell command, two places editing one file, the language dropdown and New file, the Create table form, Back and Esc closing panels, share and keep-screen-on through the app bridge. Chrome reports the page installable (manifest and icons). Every sample runs from its own comments (Python, JavaScript, C, SQL, TinyDB, HTML). **Per-language check, 90 of 90 pass** (each through New file → language → ▶ on the emulated phone): Python (input, arguments, traceback link, syntax bar, standard library, tinydb, missing-module button, streaming, Unicode, `random.py` explained, your own module's error not mistaken for it), JavaScript (readline input, arguments, error link, syntax error, fs, async), C (scanf, arguments, compile error with line link, `math.h`, exit code, no leftover binary, `Compiling…` replaced by the output, an unchanged file runs without compiling, a changed header compiles again), C++ (getline, vector/sort/map, compile error), SQL (starter table, `.db` next to the file, errors, NULL, several statements), Shell (read, arguments, error and exit code, tappable error line), HTML (opens on the preview port, reloads after an edit, linked CSS applies), CSS, JSON (Format, syntax bar), Markdown, Text, and switching an untouched file's language. Requests from other sites, other Host names and paths outside the projects folder are refused. | `pkg install python-*` for compiled packages. |
> | **`pocketcode` command** | Done | **Real phone (Android, Termux):** `doctor` all PASS (node, clang, clang++, pip, git), `remove-ide` deleted the old code-server and its folders, `update` pulled, reinstalled and restarted the running editor. Linux: start, start again, status, restart, stop (twice), doctor, help, `ide` (says it is gone), `remove-ide` (yes, no, nothing to remove), a port already taken by another program, finding the source folder for `update`. shellcheck 0.12 on the command and both installers (25 Dec 2026): only notes, no warnings. Two starts at once, an editor on another port, and updates while offline, with changed files, after a cut-off update or from a deleted branch are in `tests/test_cli.py`. | `restart`, `stop` and `start` on the phone. |
> | **Linux installer** | Done | Ubuntu 24.04 container, run twice: all steps OK; a second run while PocketCode was running restarts it on the new version. `tests/test_cli.py` runs it in a home folder with a space in its name (apt-get and pip replaced by stand-ins): the restart, and a full disk that keeps the installed editor. | A non-root run with `sudo`. A machine without Node.js preinstalled. |
> | **Termux installer** | Done | **Real phone:** run through `pocketcode update`, every step OK (python, pip, nodejs-lts, sqlite, git, curl, clang, tinydb, the editor, restart, storage, the app's Termux setting). | A first install on a phone that never had PocketCode; `POCKETCODE_SKIP_CLANG=1`. |
> | **Windows installer** (`install-windows.ps1`) | Written, **never run on Windows** | PowerShell 7 parses it; 15 logic checks pass against a simulated `wsl` command. | Everything on real Windows. |
> | **APK signing** (Dec 2026) | Done | The release key and the four secrets are set (14 Dec 2026). A manual run on a scratch branch built `assembleRelease` signed with it (`CN=PocketCode`, SHA-256 `00:8A:F4:A4:…:AD:BE`) without publishing; `claude/**` no longer publishes (`main` only, also for manual runs). **`apk-latest` is now release-signed:** built from `main` at `73a79e8` on 14 Dec 2026 (run 49245424374); the downloaded file verifies with `apksigner` as `CN=PocketCode`, SHA-256 `00:8A:F4:A4:…:AD:BE`. | Installing the release-signed APK on a phone (the first one needs one uninstall of the old, debug-signed app). |
> | **Launcher APK** | Done, **used on a real phone** | Android 12: the app starts the editor through Termux; key-row taps type without closing the keyboard; program input with Send; Back closes the files drawer instead of leaving the app. Found there and fixed: an HTML page handed to the browser (Brave) was refused as Forbidden, because browsers mark pages opened from another app as cross-site; page opens and downloads are now allowed, while scripts, frames and data requests from other sites are still refused. After the fix, confirmed on the phone: HTML opens in the browser, Download to phone and Back up all files work from inside the app. | Share; recovery after Android kills the page. |
> | **Pocket Labs** (link from [PocketLearn](https://pocketlearn.vercel.app)) | Written | **Linux:** in Chromium the editor at `#lab=py-greeting` downloaded the lab (from a local build of the site), created `labs/py-greeting/greeting.py` and showed the lab bar; Check ran 2 tests (0 of 2 with the starter, 2 of 2 after the fix, then *Back to PocketLearn*). Against the live site, `/api/lab/open` and `/api/lab/check` for `c-sum` worked (starter: 0 of 4). All 258 PocketLearn labs (26 Dec 2026) checked with this server's checker (every solution passes, every starter fails); PocketLearn's CI runs this check on every push. A program that prints forever is stopped after 1 MB (server stays at 27 MB); a silent endless loop after 10 s. | **The app part, on a phone:** `pocketcode://lab/<id>` opening the app (cold start, already open, Termux not yet running); Back to PocketLearn opening the browser. The current `apk-latest` (built from `main` on 14 Dec 2026, run 49245424374) has these changes and the editor key, but has not been tried on a phone; see [docs/phone-test-checklist.md](docs/phone-test-checklist.md). |
> | **Editor key (token)** (Dec 2026) | Server, command, page and sign-in page done; **app part built (in `apk-latest` since 14 Dec 2026), not yet run on a phone** | **Linux, `bash tests/run.sh` after the key moved out of the cookie: 55 Python tests OK, the lab diff unit test, 21 of 21 browser tests (headless Chromium, phone-sized):** without the key `/api` (GET and POST), `/download`, `/zip` answer 401 and nothing runs; a wrong key is refused; the key works only as the `X-PocketCode-Token` header (a cookie with the right key is refused); Host, Origin (including the preview port) and `X-PocketCode` are still checked with a valid key; the key file is 0600 and the same after a restart (also through `pocketcode start`/`stop`/`start`); `/?token=…` stores the key in the page's own storage (localStorage of `http://127.0.0.1:8081`) and replaces the address with `/` keeping `#lab=…`: no cookie is set, Back skips the address with the key, and every 8081 answer says `Referrer-Policy: no-referrer` (Chromium); a page on the preview port finds no key in its storage, no cookie, and its call to the API is refused; a server on another `127.0.0.1` port opened in the same browser receives no key; a key cookie from the earlier version is expired by the editor's first answer (also for other ports) and never accepted; a link from another site (`localhost` → `127.0.0.1`) to `#lab=…` opens the lab straight away; without the key the sign-in page shows `pocketcode url <lab>` and a paste box that keeps the lab; an old app (bridge present) is told to update; download links (`/api/ticket`) work without the key, only for that file and 5 minutes; `pocketcode url [lab]`, `lite --app-token KEY` (0600, last 5 kept), `pocketcode selftest` with the key. **App** (`MainActivity.java`): compiles with `javac` against the Android 14 API classes (Robolectric's `android-all` jar), and its HMAC gives the same answer as the server's; it treats 8081 as PocketCode only when `/healthz` names `pocketcode-lite`, sends its key only after the server proves it knows it (HMAC of a fresh challenge), and gives the clipboard and share bridges only to that page. | The whole app side on a phone: the APK is built by CI, but nothing ran on a phone yet. On a phone: first start, app registering its key with a running server, old app + new server, new app + old server, downloads handed to the browser, a Chrome home-screen icon after a restart. `pocketcode open` (never run: it opens a browser). Whether Chrome's history list (⋮ → History) still shows the address with the key (the tab's Back list does not). |
> | **Tests in CI** (`.github/workflows/tests.yml`) | Done | Passes on GitHub (25 Dec 2026), and locally through `bash tests/run.sh`. | |
> | **Hardening** (Dec 2026) | Done on Linux | **Linux, `bash tests/run.sh`:** the preview port refuses hidden files and folders anywhere in the path (`.env`, `.git/…`, `%2Eenv`), also through a link (`pub → .git`), and databases (`.db`, `.sqlite`, `.sqlite3`, `-wal`…, any case, also through a link); its folder list leaves them out. A run whose output nobody asked for during 5 minutes is stopped (and says so), a watched one keeps running (tested with a 1 s limit); package installs (`pip`, `pkg`) are never stopped this way. The server takes Termux's wake lock when the first run starts and lets go when the last one ends, only where `termux-wake-lock` exists (tested with stand-in commands); `pocketcode start` no longer holds it all the time. **Lab Check:** after a test that runs too long the rest are marked *Not run* (3 endless tests take 1 timeout, not 3); a program that never reads its input but prints more than a pipe holds no longer hangs the check (the old code hung forever: confirmed); error output is capped at 64 KB; Check runs in the background and its button becomes **Stop** (Chromium: stopped within 4 s, *Stopped: 0 of 2 pass*); `check_lab(id)` still works directly: PocketLearn's own `scripts/check-labs.py` run against this `server.py` (labs exported from its working copy on 2026-12-14) says *all labs ok* for all 70 labs (every solution passes, every starter fails). **Lab safety:** SQL lab tests cannot ATTACH a file, VACUUM INTO a file or call `load_extension` (no file appears; the lab's own SQL file cannot either); a lab whose `rows` are not lists of plain values, whose `contains` pattern is over 500 characters or whose query is over 5000 is refused. **Start this lab over** (Task): the file is kept as `<file>.bak` and the starter written again (also in Chromium: no autosave puts the old code back). Downloads and previews are sent in pieces (3 MB file byte for byte, HEAD has no body, the preview's reload script counted in Content-Length). **`pocketcode start`** waits for an editor that is alive but slow to answer instead of killing it (the app's start request could restart a busy phone's editor); a stuck one is left alone with *fix: pocketcode restart*, and `restart` replaces it (tested with stand-in editors that answer late or never). | On a phone: the real `termux-wake-lock`, and whether Android pauses the idle editor more often without the permanent lock. |
> | **Labs and polish** (Dec 2026) | Done | **Linux, Chromium at 393 px and 360 px with touch, `bash tests/run.sh` (all pass):** the language picker is never covered (New file and Output move into ⚙ below 420 px); a failed lab test shows Expected and *Your program gave* line by line with the first different line marked and said in words; **Run with this input** runs that test's input and arguments through ▶ (arguments with spaces and quotes arrive unchanged); hints open one at a time and stay open after a reload; every file reopens at its cursor and scroll, also when it got shorter; ⚙ → **Help** has Update, Start/stop, Something is wrong (Run here for status, doctor, selftest; never for update/start/stop/restart), First install, the app and Pocket Labs, and shows the installed version; `pocketcode update` lists what is new (up to 15, then *and N more*). PocketLearn (its branch `labs-next-in-pocketcode`): the *Solved in PocketCode* box offers **Next lab → Open in PocketCode** (Android: app link; desktop: editor tab); type check, lint and build pass. | All of it on a real phone; the Help version line after a real `pocketcode update` (the installer writes `VERSION`). PocketLearn change is not deployed. |
> | **Data safety and small fixes** (25 Dec 2026) | Done on Linux | **`bash tests/run.sh`: 70 Python tests, the lab diff unit test, 35 of 35 browser tests.** Edits survive a stopped PocketCode and a reload; Check and Duplicate no longer use an older version when the save failed; imported files are saved before a run; saves, imports and lab files are written in one step (tested with a file-size limit standing in for a full disk); SQL never says OK for changes that were not saved; changed `#include "..."` files compile again; input nobody reads no longer blocks; one stray Windows line ending no longer converts the file; Back closes Python packages; a lab link closes whatever covers the editor. Labels for screen readers and stronger contrast for line numbers and comments. | On a phone: all of it, including the bar while Termux is stopped. |
> | **App 0.2.0, command, server and editor fixes** (25 Dec 2026) | Done on Linux; **app not yet run on a phone** | **`bash tests/run.sh`: 93 Python tests, the lab diff unit test, 47 of 47 browser tests.** **App:** a lab link is kept while the editor starts or had stopped, and an old one is not opened again from the recent apps; coming back from Termux checks again by itself; a Termux that is too old or switched off is said at once; a page that keeps crashing stops after 3 tries; several files can be imported at once; the start screen and ⚙ → Help show the app's version. 21 checks of the app's code in Robolectric (a simulated Android 14, not part of `tests/run.sh`): 19 fail on 0.1.0, all pass on 0.2.0. GitHub builds the APK. **Server:** videos and sound can be moved forward in a preview (parts of a file); a crash in C or C++ says why; SQL says when BEGIN was never finished, shows 2.0 as 2.0, and drops a table after a long SELECT; Stop also ends what the program started; downloads keep names such as `café.txt`. **Editor:** tabs survive a page closed while they open; one file that is too large does not stop an import; downloads have the last edits; tabs with one name show their folder; Ctrl-F; Replace all of 20,000 matches no longer freezes the page; light theme text has a contrast of 4.5 or more. | All of the app on a real phone. |

---

## Install on an Android phone

PocketCode runs inside **Termux**, which you install once:

1. Download the Termux APK from F-Droid: **<https://f-droid.org/packages/com.termux/>** (scroll to "Download APK"). Or from the Termux project's own releases: <https://github.com/termux/termux-app/releases> (pick the `arm64-v8a` file for most phones).
   Do **not** use the Play Store version. It is outdated and the installer will fail.
2. Open the downloaded file and allow your browser to install apps when Android asks.
3. Open Termux and paste:

```bash
pkg update -y && pkg install -y git
git clone https://github.com/dnggr/pocketcode.git
bash pocketcode/installer/install-termux.sh
pocketcode start
```

4. Install the PocketCode app (below), or open the address `pocketcode start` prints in Chrome. It looks like `http://127.0.0.1:8081/?token=…`: the end is the editor's key. Chrome remembers it, so you only do this once; `pocketcode url` prints it again.

**Installed from the old `claude/trusting-thompson-jlv1if` branch?** Move to `main` once: `cd ~/pocketcode && git fetch origin && git checkout main && git pull && bash installer/install-termux.sh`. After that `pocketcode update` follows `main`.

**Updating later:** `pocketcode update` downloads the newest PocketCode and installs it (it restarts the editor if it was running).

**Had the full IDE before?** It takes about 500 MB. `pocketcode remove-ide` deletes it; your files in `~/projects` are not touched.

### The PocketCode app (APK)

The app gives PocketCode its own icon. Tap it: it asks Termux to start the editor and shows it full screen. Web pages you build and outside links open in your phone's browser.

It does **not** replace Termux: Android does not let an app run downloaded programs such as Python or Node from its own storage, so the editor keeps running inside Termux.

1. Finish the Termux install above first (the installer turns on the Termux setting the app needs).
2. Download: **<https://github.com/dnggr/pocketcode/releases/download/apk-latest/pocketcode-launcher.apk>**
3. Open the file and install it. On first start, allow "Run commands in Termux environment".

   **Had an older PocketCode app before 14 Dec 2026?** Those were signed with a test key, so Android will refuse this one as an update ("App not installed" or "conflicts with an existing package"). Uninstall the old app once, then install this one; your files live in Termux and are not touched. Later updates install over it normally.

Inside the app the phone's **Back** button closes whatever is open (menu, dialog, files, settings, find bar, output) before it hides the app. **Share…** opens the phone's share sheet. The screen stays on while a program runs, and a long run ends with a short buzz.

**No APK? Install it from Chrome instead.** With `pocketcode start` running, open the address it prints (`pocketcode url` prints it again) in Chrome, then tap **⋮ → Add to Home screen → Install**. You get a PocketCode icon that opens the editor full screen, without the browser bar. Unlike the APK it cannot start PocketCode by itself: if it shows "This site can't be reached", run `pocketcode start` in Termux first.

Notes:
- Builds are signed with the PocketCode release key once the repository has the signing secrets (see *Signing the app* below); until then they are debug-signed test builds. If Android refuses to install a newer build over an older one, uninstall the old PocketCode app first. **The first release-signed build always needs this one uninstall**, because Android only updates an app signed with the same key. Your code lives in Termux and is not affected.
- Security: the installer sets `allow-external-apps = true` in `~/.termux/termux.properties`. With it, an app can run commands in Termux, but only after you grant that app the Termux run-command permission. Do not grant it to apps you do not trust.
- Source: `android/`. Built by `.github/workflows/android-apk.yml`, published (`apk-latest`) only from `main`.

#### Signing the app (for the repository owner)

Android updates an installed app only with an APK signed by the same key. The workflow signs with a release key kept in GitHub secrets; without them it falls back to a debug build so it keeps working (forks, before the secrets exist). Once, on your own computer (JDK's `keytool`):

```bash
keytool -genkeypair -v -keystore pocketcode-release.jks -alias pocketcode \
  -keyalg RSA -keysize 4096 -validity 10000      # asks for a password and a name
base64 -w0 pocketcode-release.jks > keystore.b64    # macOS: base64 -i pocketcode-release.jks -o keystore.b64
gh secret set ANDROID_KEYSTORE_B64 < keystore.b64
gh secret set ANDROID_KEYSTORE_PASSWORD             # the keystore password
gh secret set ANDROID_KEY_ALIAS --body pocketcode
gh secret set ANDROID_KEY_PASSWORD                  # the key password (keytool's default: the same)
rm keystore.b64
```

Keep `pocketcode-release.jks` and its password somewhere safe and **never commit it** (`.gitignore` lists `*.jks`). Losing it, or switching keys, means everyone uninstalls the app once more. The next push to `main` that touches `android/` (or *Run workflow* on the Actions tab) builds the signed APK; the run log prints the certificate (`apksigner verify --print-certs`) and the release notes say *Signed with the PocketCode release key*.

## Install on Linux or Windows

**Linux (Debian/Ubuntu):**

```bash
git clone https://github.com/dnggr/pocketcode.git
bash pocketcode/installer/install-linux.sh
source ~/.bashrc
pocketcode start
```

Then open the address it prints (`pocketcode open` does that for you).

**Windows 10/11:** PocketCode runs inside WSL2 (Ubuntu), because it runs programs through a Linux terminal. In PowerShell, from the folder that holds the script:

```powershell
powershell -ExecutionPolicy Bypass -File install-windows.ps1
```

It installs WSL2 and Ubuntu if they are missing (restart Windows and run it again when it asks), then runs the Linux installer inside Ubuntu. Then in Ubuntu run `pocketcode start` and open the address it prints in your Windows browser.

---

## Pocket Labs (PocketLearn)

[PocketLearn](https://pocketlearn.vercel.app) teaches the fundamentals of every language here. Its **Pocket Labs** open in PocketCode: tap **Open in PocketCode** on a lab page and the app opens the editor with the lab's file in `~/projects/labs/<lab>/`. The bar above the editor has **Task** (what to do, hints) and **Check** (runs the lab's tests on the phone). When every test passes, **Back to PocketLearn** opens the lab in your browser, which saves it to your PocketLearn account. Opening a lab again keeps your work.

The link carries only the lab's name; PocketCode downloads the lab from `https://pocketlearn.vercel.app/api/labs/<name>` (`POCKETCODE_LEARN_URL` changes the address). Without the app, open `http://127.0.0.1:8081/#lab=<name>` in a browser that is signed in to the editor (see *The editor's key* below); otherwise the page shows `pocketcode url <name>`, which prints the address with the key and the lab.

## Using the editor

**The screen.** Top bar, left to right: **☰** your files · **🔍** find and replace · **Python ▾** the language of the open file (pick another and `hello.py` becomes `hello.js`) · **>_** output · **▶** run (turns into a red stop button while running) · **+** new file · **⚙** settings and tools. Below it: tabs, the editor, the output, and a key row above the keyboard whose first keys match the language of the open file. The first start shows a short welcome; **⚙ → Help** shows it again.

Your files live in `~/projects`. The first start puts runnable samples in `~/projects/samples`.

- **Run** works for `.py`, `.js`, `.sh`, `.c`, `.cpp` and `.sql`. `.html` opens in your phone's browser (from `http://127.0.0.1:8082`), and that browser tab reloads by itself whenever you change a file in the editor.
- **Input**: when a program asks for input, type it in the box under the output and tap **Send**. **End** is for programs that read until the end of input.
- **SQL**: a `.sql` file runs on a SQLite database file next to it with the same name (`shop.sql` → `shop.db`). Results show as tables right under the code. Statements that only change things are summed up in one line (tap it for the list). When the changes could not be saved (another program is using the database, no space left) it says *Nothing was saved* and why. Tap a cell that is cut short to see all of it. **Select part of the file and tap ▶** to run only that part.
- **Create a table without typing SQL**: in a `.sql` file tap the **+ table** key. Fill in the table name and columns (type, primary key, not empty, auto number, unique), then tap **Create**: the `CREATE TABLE` is written into the file and run.
- **New file** (+): pick the language from a list, type a name, tap Create. The ending (`.py`, `.sql`...) is added for you, and the file starts with a small runnable example.
- **Python packages** (⚙ → Python packages): install any package on pypi.org by name (`pip install NAME` works too), or tap one from the list of popular ones. On Android, packages that need compiling (numpy, pandas...) are installed from Termux's own `python-*` packages when Termux has them. Install `jedi` there for smarter Python autocomplete.
- **Errors point at the line.** While you type, Python and JSON syntax errors show in a red bar above the editor; tap it to jump there. After a run, tap the underlined `File "...", line N` in a traceback to open that line.
- **Missing module?** When a run ends with `No module named ...`, the output shows an Install button for it. A file named like one of Python's own modules (`random.py`, `string.py`...) hides that module; the output says so and how to fix it.
- **C and C++** compile into Termux's temporary folder, never next to your file, so files in phone storage run too. An unchanged file (with unchanged `.h` files next to it and unchanged `#include "..."` files of yours) runs again without compiling, which saves seconds on a phone; the output says `Compiling…` while it compiles.
- **The pencil key (✎)** at the start of the key row opens edit actions that are fiddly with a finger: Create table (SQL), Insert snippet, Run with arguments, Format file, Share, Wrap long lines, select all, copy, cut, paste, duplicate, delete or move a line, go to line. **⇥ ⇤** indent and unindent.
- **Find and replace** (🔍): a bar with previous/next, a match count, Replace and All (Ctrl-F on a keyboard). **All files** searches every file in `~/projects`, and file names; tap a result to open it at that line.
- **Run with arguments** (✎): type command-line arguments for the open file, for example `data.csv --verbose`. Run keeps using them for that file until you empty them.
- **⚙ Settings**: text size and dark or light theme (light is easier to read in sunlight). Tools: Python packages, Python console, Run a command, Back up all files, Help. **Help** has the update, start/stop, fix-a-problem and install commands with Copy buttons (Run here for the safe ones) and shows which version is installed.
- **Python console** (⚙): an interactive Python prompt in the output panel. **Run a command** (⚙): one shell command in the current folder, for example `git status`, `npm install lodash` or `python -m pytest`. Programs started here or with ▶ get `PAGER=cat` and `GIT_PAGER=cat`, so `git log` and `git diff` print everything instead of waiting in a pager.
- **Pocket Labs**: a failed test shows your output and the expected output line by line, with the first different line marked. While Check runs, its button is **Stop**; after a test that runs too long (10 s) the remaining tests are not run. **Run with this input** runs that test with ▶ so you can watch it. Hints open one at a time (Task → Show a hint). **Task → Start this lab over** puts the lab's starting code back and keeps yours as `<file>.bak` (starting over again right away keeps that backup).
- **Your place is kept**: each file reopens where the cursor and scroll were.
- **Database browser**: tap a `.db` file in the files drawer to see its tables, then tap a table to see its columns and rows.
- **Files**: **Import** (files drawer) copies files from the phone into the current folder (up to 8 MB each). **Download to phone**, **Duplicate** and **Move…** are in each file's `⋯` menu. A folder's `⋯` menu has **Download as zip**, and **⚙ → Back up all files** saves all of `~/projects` as a zip (everything except `node_modules` and `__pycache__`).
- **Two places, one file**: if the same file is changed in another tab, in the app, or by a program while you have your own edits, the editor asks which version to keep (**Keep mine** or **Use the other**) instead of overwriting. Back or Esc leaves both as they are; it asks again at the next save.
- **PocketCode stopped while you type?** A bar above the editor says the file is not saved yet. Your changes are kept in the page's own storage, saved as soon as PocketCode answers, and brought back when the page had to be loaded again. If the file changed on disk meanwhile, you are asked which one to keep.
- **Curly quotes** (“ ” ‘ ’) typed in a code file become straight ones. Pasted ones, and odd spaces from web pages, show in the red error bar (Python, JSON): tap it to fix them all, or use ✎ → **Fix curly quotes and odd spaces**. Text, Markdown and HTML files are left alone.
- Open tabs follow the disk: when your program or a command changes an open file, the tab updates, unless you have unsaved edits in it.
- **Copy** (output bar) copies the whole output, for example to ask someone for help.
- While a program runs the screen stays on (in the app, or where the browser allows it), and the phone vibrates when a run longer than 10 seconds ends. On Android, Termux holds a wake lock only while a program runs.
- When Android closes the page during a run, opening it again shows the run, also when it ended in the meantime. Files you edited in other tabs are saved before a program runs.
- A run is stopped when no page has asked for its output for 5 minutes (a closed tab, a paused browser). Package installs (⚙ → Python packages) are never stopped this way. A long run with the screen off can be stopped too if Android pauses the page that shows it; keep the screen on (the app does this while a program runs) or run long jobs in Termux itself.
- **Back** (in the app) or **Esc** (on a keyboard) closes the open menu, dialog or panel.

### What the installer puts on the phone, per language

| Language in the dropdown | Installed | Libraries included | Add more |
|---|---|---|---|
| Python | `python`, `pip` | Full standard library (sqlite3, json, csv, math, random, datetime, re, urllib...) plus `tinydb` | ⚙ → Python packages (any name from pypi.org; numpy, pandas... come from Termux's own packages) |
| JavaScript | Node.js LTS | Node's built-in modules (fs, http, path, crypto...) | `npm install <name>` in ⚙ → Run a command, inside your project folder |
| C, C++ | clang (Termux) / gcc and g++ (Linux) | C and C++ standard libraries, `math.h` linked | `pkg install <library>` in Termux |
| SQL | Python's built-in SQLite | All of SQLite | – |
| Shell | bash | Termux's usual command-line tools | `pkg install <tool>` |
| HTML, CSS | nothing needed | Opens in the phone's browser | – |
| JSON, Markdown, Text | nothing needed | Edit only (JSON can be formatted and checked) | – |

clang is about 300 MB once installed. On a phone short of space, install without it: `POCKETCODE_SKIP_CLANG=1 bash pocketcode/installer/install-termux.sh`. C and C++ then say "No C compiler" until you run `pkg install clang`.

### `pocketcode` commands

| Command | What it does |
|---|---|
| `pocketcode start` | Start the editor in the background and print its address with the key (`http://127.0.0.1:8081/?token=…`). Plain `pocketcode` does the same. |
| `pocketcode url [lab]` | Print the address with the key, optionally with `#lab=<lab>`. Open it once in a browser to sign that browser in |
| `pocketcode open [lab]` | Start if needed, then open that address in the browser (`termux-open-url`, `wslview` or `xdg-open`) |
| `pocketcode stop` | Stop it (and any full IDE left running from an older PocketCode) |
| `pocketcode restart` | Stop, then start. The only command that replaces a running editor: `start` waits (up to 30 s) for one that is alive but slow to answer, and never kills it |
| `pocketcode status` | Running or not, where your files are, where the log is |
| `pocketcode update` | Download the latest PocketCode (`git pull` in the folder you installed from), list what is new, and run the installer again |
| `pocketcode help` | The commands, and the common tasks: update, the editor does not load, asking for help |
| `pocketcode doctor` | Check Python, the languages and the editor. Every line is PASS or FAIL, and a FAIL prints its fix |
| `pocketcode selftest` | Run every language (Python, JavaScript, C, C++, Shell, SQL, HTML, JSON) and a backup through the editor running on this device, with timings. One PASS/FAIL line per check; paste the report when asking for help |
| `pocketcode remove-ide` | Delete the full IDE that older PocketCode versions installed (asks first; frees about 500 MB) |

Settings by environment variable: `POCKETCODE_PROJECTS` (your files, default `~/projects`), `POCKETCODE_LITE_PORT` (default `8081`; previews use the next port; the app only knows 8081).

---

## Repository structure

```
pocketcode/
├─ README.md
├─ installer/
│  ├─ install-termux.sh        # Android (Termux): languages, the editor, the app's Termux setting
│  ├─ install-linux.sh         # Debian/Ubuntu, also used inside WSL2
│  └─ install-windows.ps1      # enables WSL2 + Ubuntu, then runs install-linux.sh
├─ bin/
│  └─ pocketcode               # start | stop | restart | status | update | doctor | selftest | remove-ide
├─ lite/                       # the editor
│  ├─ server.py                # Python standard library only: files, run, SQL, pip, previews
│  ├─ selftest.py              # pocketcode selftest: every language through the running editor
│  └─ web/                     # the page: index.html, app.js, app.css, manifest, icons, vendor/ (CodeMirror 5, MIT)
├─ android/                    # the app: starts the editor through Termux, shows it in a WebView
├─ tests/                      # bash tests/run.sh (needs Python 3, Node and Playwright with Chromium)
├─ .github/workflows/
│  ├─ android-apk.yml          # builds the APK (release-signed when the secrets exist), publishes apk-latest from main
│  └─ tests.yml                # bash tests/run.sh: Python unittest, Node unit tests, headless Chromium
├─ samples/                    # copied to ~/projects/samples on first start; each runs with ▶
│  ├─ python/hello.py
│  ├─ javascript/hello.js
│  ├─ c/hello.c
│  ├─ sql/practice.sql
│  ├─ nosql/tinydb_basics.py
│  └─ tailwind/index.html
└─ docs/
   ├─ troubleshooting.md
   └─ phone-test-checklist.md   # what to try on a real phone after an app or server change
```

## How it fits together

- `pocketcode start` runs `lite/server.py` as a background process. It listens on `127.0.0.1:8081` (the editor) and `127.0.0.1:8082` (your own web pages).
- The page talks to the server over a small JSON API. Programs run in a pseudo-terminal, so `input()` and progress lines behave as in a terminal. Output streams to the page by long polling.
- The app is a WebView on `127.0.0.1:8081`. It starts the server through Termux's run-command service when it is not answering, and gives the page what a WebView lacks: the clipboard, the share sheet and keeping the screen on.
- The editor's key lives in `~/.local/state/pocketcode/token` (made once, readable by you only, kept across restarts). The app cannot read Termux's files, so it makes its own key, keeps it in its private storage, and registers it by running `pocketcode lite --app-token KEY` through Termux (kept in `~/.local/state/pocketcode/app-tokens`).

A single APK with Python and the compilers inside is deliberately not attempted: Android blocks apps from running downloaded binaries, which is why the editor runs in Termux.

---

## Rules for changes

1. Shell scripts: `bash`, `set -euo pipefail`, idempotent, no `sudo` in Termux, clear `[ OK ]` / `[FAIL]` output per step.
2. The editor's server uses the Python standard library only. The page is plain JavaScript with no build step.
3. Android cannot be tested from a PC: write the change, then give the user an exact checklist to run on the phone ([docs/phone-test-checklist.md](docs/phone-test-checklist.md)).
4. Never write real API keys or IP addresses into the repo. Use placeholders.
5. After each change, update the Status table at the top of this README with what was verified and what was not.

## Security and licensing

### The editor's key

- The editor listens on `127.0.0.1` only. Other apps on the phone can reach that address, so the editor, its API and downloads need a key: `pocketcode start` and `pocketcode url` print the address with it (`http://127.0.0.1:8081/?token=…`). Opening it once stores the key in the editor page's own storage and removes the address from the address bar and the tab's Back list. Browsers keep page storage apart by origin, port included, so neither your preview pages (8082) nor a server another app runs on some other `127.0.0.1` port can read it. The page sends the key with each request as a header; no cookie is used (cookies are shared by every port on `127.0.0.1`; a key cookie from an earlier version is deleted on the first visit and not accepted). The key is kept across restarts, so open tabs and home-screen icons keep working. Clearing the browser's data for `127.0.0.1` forgets it: open the address again. Chrome's own history list may still show the address you opened; delete that entry if others use your browser. To make a new key (for example after sharing the address by mistake): delete `~/.local/state/pocketcode/token` and run `pocketcode restart`; every browser then has to open the new address once.
- Without the key the page explains how to get in (and keeps a `#lab=` link). `/healthz` needs no key, so `pocketcode` and the app can see whether the editor runs.
- The key is not the only check: requests from web pages on other origins are refused (Origin, `Sec-Fetch-Site` and a custom header). Your own HTML files are served from a second port (8082): for the browser that is a different origin, so their scripts cannot read the editor's storage, and their requests are refused by the editor on port 8081.
- The preview port (8082) needs no key: it serves the files in your projects folder to any app on the phone, like a local web server. It never serves hidden files or folders (`.env`, `.git`) or databases (`.db`, `.sqlite`).
- Downloads ("Download to phone", "Back up all files") use a link that works for 5 minutes for that one file, because the app hands them to the phone's browser, and a plain link cannot carry the key.
- **What the key does not protect against:** a script running in the editor page itself could read the key (it is in that page's storage, not in an HttpOnly cookie). The editor shows your files and program output as text, never as HTML, and such a script could use the API directly anyway.
- **App and Termux of different ages:** a new app with an older PocketCode in Termux just works (without the clipboard and share bridges until you run `pocketcode update`). An old app with a new PocketCode shows a page that says to update the app.

### Other
- Keep secrets in `.env` and keep `.env` in `.gitignore`.
- CodeMirror 5 (in `lite/web/vendor/`) is MIT licensed.
