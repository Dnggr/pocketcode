# PocketCode troubleshooting

Start here: run `pocketcode doctor`. Every line is PASS or FAIL, and each FAIL prints its fix.

Logs:

| What | Where |
|---|---|
| Installer | Linux/WSL2: `~/.local/share/pocketcode/install.log` · Android: `$PREFIX/share/pocketcode/install.log` |
| Running IDE | `~/.local/state/pocketcode/code-server.log` |

---

## Starting and stopping

**`pocketcode: command not found`**
Linux/WSL2: open a new terminal, or run `source ~/.bashrc`. The command lives in `~/.local/bin`.
Android: re-run `installer/install-termux.sh`.

**`pocketcode start` says something else is already answering**
Another code-server is using the port. Stop it, then start again:

```bash
pkill -f code-server
pocketcode start
```

**The page does not load at `http://127.0.0.1:8080`**

1. `pocketcode status` must say `running`.
2. If it says `stopped`, run `pocketcode start` and read the error it prints.
3. Use `http://`, not `https://`.
4. Open it on the same device that runs PocketCode. The server only listens on localhost on purpose.

**Android: the IDE stops when I switch apps or lock the screen**
Android is killing Termux.

1. Android Settings → Apps → Termux → Battery → **Unrestricted** (or turn off battery optimisation).
2. `pocketcode start` takes a wake lock. Check the Termux notification says "wake lock held".
3. Some phones (Xiaomi, Oppo, Vivo, Huawei, Samsung) have an extra "auto-start" or "sleeping apps"
   list. Take Termux off it.
4. On Android 12 and newer, if Termux shows `[Process completed (signal 9)]`, the system's phantom
   process killer is the cause. Search for "Termux phantom process killer" for the `adb` command
   that turns it off on your Android version.

**Slow, or the browser tab reloads by itself**
The phone is out of memory. Close other apps and browser tabs. If you added the optional groups,
remove the ones you are not using right now:

```bash
pocketcode remove db     # database tools, about 315 MB
pocketcode remove ai     # AI autocomplete, about 230 MB
```

Add them back any time with `pocketcode add db` or `pocketcode add ai`.

---

## Keyboard and key row

**No Tab, Esc, Ctrl or arrow keys on the phone keyboard**
Use the key row at the bottom of the IDE:

| Page | Keys |
|---|---|
| 1 | Tab, accept AI suggestion (✓), arrows, undo, redo, ⌨ mode, ⋯ next page |
| 2 | `( )` `[ ]` `{ }` `" "` `:` `=` `_` `#` `/` |
| 3 | Esc, save, run, command palette, comment, outdent, terminal |

In terminal mode page 1 becomes: Tab, `^C`, `^D`, `^L`, history ↑ ↓, ← →, Esc.

**I need real Ctrl shortcuts (Ctrl+S, Ctrl+P, Ctrl+Shift+P, Ctrl+/)**
The key row cannot hold Ctrl down. Install **Unexpected Keyboard** (F-Droid or Play Store):

1. Install it and enable it in Android Settings → System → Keyboard → On-screen keyboard.
2. Switch to it with the keyboard icon in the navigation bar.
3. Ctrl, Alt, Tab, Esc and the arrows are on the bottom row and on swipe gestures from the corners
   of keys. Tap Ctrl, then the letter.

A Bluetooth or USB keyboard also works with no setup.

**The key row is missing**

1. Settings → search `pocketcode.keys.enabled` → turn it on.
2. `pocketcode doctor` must show PASS for `pocketcode.pocketcode-keys`. If not, re-run the installer.
3. Reload the page.

**The key row is cut off on the right**
Hide other status bar items: long-press (right-click on a PC) the status bar and untick items you
do not need. Or remove symbols you do not use from the `pocketcode.keys.symbols` setting.

**The keys go to the wrong place (editor instead of terminal, or the reverse)**
Tap `⌨` on page 1 to switch between editor keys and terminal keys.

---

## Extensions

**An extension failed to install**
Run `pocketcode update`. It retries every extension. Failures are usually a dropped connection.

**Android: "extension is not compatible" or it refuses to install**
The platform shim is not loaded. Always start with `pocketcode start`, never plain `code-server`.
`pocketcode doctor` must show PASS for `android-as-linux.js shim`.

**I cannot find an extension I know from VS Code**
PocketCode uses the Open VSX registry, not Microsoft's marketplace. Some Microsoft extensions
(Pylance, C# Dev Kit, Remote SSH) are not available. PocketCode ships BasedPyright in place of
Pylance.

---

## Python

**`python: command not found` on Linux/WSL2**
Use `python3`. The ▶ button uses the right one by itself.

**Android: Ruff does not lint or format**
The Ruff extension's own binary cannot run on Android. PocketCode points it at Termux's:

```bash
pkg install -y ruff
```

Settings must contain `"ruff.path": ["/data/data/com.termux/files/usr/bin/ruff"]`. Re-running the
installer puts it back.

**`pip install` says "externally-managed-environment" (Linux/WSL2)**
Use a virtual environment for your project:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install <package>
```

**Android: `pip install <package>` fails while compiling**
The package needs native code. Look for a Termux build first: `pkg search python-` (for example
`pkg install python-numpy`).

---

## SQL

**SQLite: "no such table"**
You opened a different database file than the one you created. Run the sample from its own folder:
`cd samples/sql && sqlite3 -header -column practice.db < practice.sql`.

**PostgreSQL: start a server and create a practice database**

Linux / WSL2:

```bash
sudo service postgresql start
sudo -u postgres createuser -s "$USER"
createdb practice
psql -d practice -f samples/sql/practice.sql
```

Android (Termux):

```bash
initdb -D $PREFIX/var/lib/postgresql        # first time only
pg_ctl -D $PREFIX/var/lib/postgresql -l $HOME/postgres.log start
createdb practice
psql -d practice -f samples/sql/practice.sql
```

Stop it on Android with `pg_ctl -D $PREFIX/var/lib/postgresql stop`.

**PostgreSQL: "connection refused" or "No such file or directory ... .s.PGSQL.5432"**
The server is not running. Start it with the commands above.

**SQLTools: connect to a database**
SQLTools is in the optional `db` group: run `pocketcode add db` first, then reload the page.
SQLTools icon in the activity bar → Add New Connection → SQLite → Database File: the path to your
`.db` file. For PostgreSQL: server `127.0.0.1`, port `5432`, database `practice`, your username.

---

## NoSQL

**Redis: "Connection refused"**
Start it: `redis-server --daemonize yes`. Check with `redis-cli ping` (answers `PONG`).

**Redis: "Address already in use"**
It is already running. Carry on.

**MongoDB**
There is no MongoDB server for Termux, so PocketCode uses the Atlas free tier on every platform:

1. Create a free cluster at MongoDB Atlas and a database user.
2. Network Access → allow your current IP address.
3. Copy the connection string and put it in a `.env` file in your project (never commit it):
   `MONGODB_URI=mongodb+srv://USER:PASSWORD@YOUR_CLUSTER.mongodb.net/`
4. Read it in Python with `os.environ["MONGODB_URI"]` and connect with `pymongo.MongoClient`.

If the connection times out, your IP address changed (common on mobile data). Add the new one in
Network Access.

---

## Tailwind

**The sample page has no styling**
The sample loads Tailwind from a CDN and needs internet. Check the connection and reload.

**Live Server does not open the browser**
Open `http://127.0.0.1:5500/` yourself in a new tab. If the port is different, it is shown in the
status bar ("Port: ...").

**A real project (with a build step)**

```bash
npm install tailwindcss @tailwindcss/cli
npx @tailwindcss/cli -i ./src/input.css -o ./dist/output.css --watch
```

**Android: Tailwind v4 fails to install or run (native binary errors)**
Use version 3, which is plain JavaScript:

```bash
npm install -D tailwindcss@3
npx tailwindcss init
npx tailwindcss -i ./src/input.css -o ./dist/output.css --watch
```

---

## Convex

**`npx convex dev` cannot log in from the phone**
Copy the link it prints into Chrome, sign in, then return to the PocketCode tab. Keep the terminal
open while you do it.

**"Cannot find module ./_generated/server"**
`npx convex dev` is not running, or has not finished its first sync. Start it and wait for it to
say the functions are ready.

**Nothing happens when I save**
`npx convex dev` must stay running in its own terminal. It needs internet the whole time.

---

## AI autocomplete

**No grey suggestions appear**
AI autocomplete is not installed by default. Run `pocketcode add ai`, then reload the page.
After that it still shows nothing until you choose a model. Edit `~/.continue/config.yaml` (section 9 of the
main README). Without a model, Tab still completes from IntelliSense and snippets.

**Still no grey suggestions, and a message says "Unable to read from the browser's clipboard"**
Continue reads the clipboard before every suggestion and gives up when the browser refuses.

- In Chrome: tap **Allow** when the page asks for clipboard access. If you dismissed it, tap the
  lock or settings icon next to the address, open Site settings (Permissions), and allow Clipboard.
- In the PocketCode launcher app: nothing to do, the app provides the clipboard itself. If you
  still see the message, update the app to the latest build.

**Ollama on my PC is not reachable from the phone**

1. On the PC, start it with `OLLAMA_HOST=0.0.0.0 ollama serve`.
2. Phone and PC must be on the same Wi-Fi (or the same Tailscale network).
3. From the PocketCode terminal: `curl http://YOUR_PC_IP:11434/api/tags` must print JSON.
4. If it does not, allow port 11434 through the PC's firewall.

---

## Windows (WSL2)

**Install**
In PowerShell, from the folder that holds `install-windows.ps1`:

```powershell
powershell -ExecutionPolicy Bypass -File install-windows.ps1
```

If WSL2 or Ubuntu is missing it installs them (run PowerShell as administrator for that), then
asks you to restart Windows, create your Ubuntu username and password, and run it again.

**"Ubuntu has no user account yet"**
Open "Ubuntu" from the Start menu once and create the username and password it asks for. Then run
the script again.

**The IDE stops when I close the Ubuntu window**
Windows shuts WSL down when nothing is using it. Keep the Ubuntu window open while you work.

**The browser on Windows cannot open `http://127.0.0.1:8080`**
Run `pocketcode status` inside the Ubuntu (WSL) terminal first. If it is running and the page
still does not open, run `wsl --shutdown` in PowerShell, open Ubuntu again, and `pocketcode start`.

---

## Start over

Your own files are not touched by any of this.

```bash
pocketcode stop
# Linux/WSL2:
bash pocketcode/installer/install-linux.sh
# Android:
bash pocketcode/installer/install-termux.sh
```

Both installers are safe to run again. They back up `settings.json` before replacing it.

## PocketCode Lite

**The app says "PocketCode did not start".** Open Termux and run `pocketcode lite`. If the command does not know `lite`, your install is older than the editor: run `cd ~/pocketcode && git pull && bash installer/install-termux.sh`.

**A package will not install ("Failed building wheel", compiler errors).** It needs compiling, which usually fails on a phone. In Termux try `pkg search python-NAME`; if Termux has it, `pkg install python-NAME`. The Packages screen does this by itself when the package exists there.

**Autocomplete only suggests words from my file.** Install `jedi` from menu → Python packages. Without it the editor only knows keywords and words already in the file.

**Where is my SQL data?** Each `.sql` file uses a SQLite database file next to it with the same name (`shop.sql` → `shop.db`). Delete the `.db` file from the files drawer to start over.

**My program waits forever.** It is probably waiting for input: type in the box under the output and tap Send. Tap the red stop button to end it.

**Where are my files?** In `~/projects` inside Termux. Set `POCKETCODE_PROJECTS` before `pocketcode lite` to use another folder.

**My web page does not update in the browser.** It reloads by itself about a second after you stop typing (the editor saves first). If the tab was opened before you updated PocketCode, reload it once by hand.

**The output says "waiting for PocketCode…".** The page lost contact with Termux, usually because Android paused it. Your program is still running. Open Termux once (or run `pocketcode lite` there) and the output continues by itself. To stop Android pausing Termux, pull down the notification bar and tap **Acquire wakelock** on the Termux notification.

**"[… characters of output skipped …]" appears.** The program printed faster than a phone can show. The newest output is kept; write to a file if you need all of it.

**"… was changed somewhere else" appears.** The same file was changed in another browser tab, in the PocketCode app, or by a program, while this tab had edits of its own. **Keep mine** saves what is on this screen over it. **Cancel** loads the other version (Undo, the ↶ key, brings your text back). To avoid it, keep the editor open in one place only.

**The installer said code-server failed.** PocketCode Lite is installed anyway and needs only Python: run `pocketcode lite`. The full IDE is optional.

**My program waits forever for input.** Type the input in the box under the output and tap **Send**. If the program reads until the end of input (for example `sys.stdin.read()`), tap **End** after the last line.

**"Could not save" appears.** The editor keeps your text and tries again every few seconds. If Termux was closed, open it and run `pocketcode lite`; the save then goes through. Closing a tab that is not saved asks first.

**"That file is not UTF-8 text, so it cannot be edited here without damaging it".** The file is not UTF-8 text (an image, a database, or text in an old encoding). Lite refuses to open it so that saving cannot damage it.

**"PocketCode Lite cannot start: port 8081 or 8082 is in use".** Run `pocketcode stop`, then `pocketcode lite`. To use other ports: `POCKETCODE_LITE_PORT=9000 pocketcode lite` (previews then use 9001; the launcher app only knows 8081).
