# PocketCode troubleshooting

Start here: run `pocketcode doctor`. Every line is PASS or FAIL, and each FAIL prints its fix.

In the editor, ⚙ → **Help** has these commands with Copy buttons, and runs `doctor`, `status` and `selftest` for you (Run here).

Logs:

| What | Where |
|---|---|
| Installer | Linux/WSL2: `~/.local/share/pocketcode/install.log` · Android: `$PREFIX/share/pocketcode/install.log` |
| Editor | `~/.local/state/pocketcode/lite.log` (the older part of a long one: `lite.log.old`) |

---

## Starting and stopping

**`pocketcode: command not found`**
Linux/WSL2: open a new terminal, or run `source ~/.bashrc`. The command lives in `~/.local/bin`.
Android: run the installer again: `bash ~/pocketcode/installer/install-termux.sh`.

**The app says "PocketCode did not start"**
Open Termux and run `pocketcode start`, then read what it prints. If the command is missing or old,
run `cd ~/pocketcode && git pull && bash installer/install-termux.sh`.

**`pocketcode update` says "git pull ... did not work"**
The line after it says why and gives the command that fixes it: no internet, files of PocketCode itself
that were changed, an update that was cut off, or a branch that no longer exists. The installed editor
keeps working meanwhile.

**The page does not load at `http://127.0.0.1:8081`**

1. `pocketcode status` must say `running`.
2. If it says `stopped`, run `pocketcode start` and read the error it prints.
3. Use `http://`, not `https://`.
4. Open it on the same device that runs PocketCode. The editor only listens on this device, on purpose.

**"Another program already uses port 8081"**
Close that program, or start PocketCode on another port: `POCKETCODE_LITE_PORT=8085 pocketcode start`.
Previews then use the next port (8086). The app only knows 8081, so use Chrome with another port.

**I still see VS Code / "Untitled-1" / port 8080**
That is the old full IDE, which PocketCode no longer uses. Close that tab and open
`http://127.0.0.1:8081`. `pocketcode stop` also stops an old full IDE that is still running, and
`pocketcode remove-ide` deletes it (about 500 MB; your files are not touched).

**Android: PocketCode stops when I switch apps or lock the screen**
Android is killing Termux.

1. Android Settings → Apps → Termux → Battery → **Unrestricted** (or turn off battery optimisation).
2. While a program runs, PocketCode holds Termux's wake lock (the Termux notification says "wake lock
   held") and lets go when the last run ends, so the phone can sleep. To keep it all the time, run
   `termux-wake-lock` in Termux yourself (`termux-wake-unlock` ends it).
3. Some phones (Xiaomi, Oppo, Vivo, Huawei, Samsung) have an extra "auto-start" or "sleeping apps"
   list. Take Termux off it.
4. On Android 12 and newer, if Termux shows `[Process completed (signal 9)]`, the system's phantom
   process killer is the cause. Search for "Termux phantom process killer" for the `adb` command
   that turns it off on your Android version.

**The output says "waiting for PocketCode…"**
The page lost contact with Termux, usually because Android paused it. Your program is still running.
Open Termux once (or run `pocketcode start` there) and the output continues by itself.
A run whose output no page asks for during 5 minutes (the tab was closed, or the browser was paused
in the background) is stopped, and its output ends with "PocketCode stopped this run".

**"Could not save" appears**
The editor keeps your text and tries again every few seconds. If Termux was closed, open it and run
`pocketcode start`; the save then goes through. Closing a tab that is not saved asks first.

---

## Running programs

**My program waits forever.**
It is probably waiting for input: type in the box under the output and tap **Send**. If the program
reads until the end of input (for example `sys.stdin.read()`), tap **End** after the last line. The
red stop button ends it.

**"No C compiler" / "No C++ compiler"**
Android: `pkg install clang` (about 300 MB). Linux/WSL2: `sudo apt install build-essential`.

**"Node.js is not installed"**
Android: `pkg install nodejs-lts`. Linux/WSL2: `sudo apt install nodejs`.

**"[… characters of output skipped …]" appears**
The program printed faster than a phone can show. The newest output is kept; write to a file if you
need all of it.

**"The program crashed" after a C or C++ run**
The line says why (memory that is not yours, a division by zero, an abort). Most often it is an array index past
the end, a pointer that was never set, or `scanf("%d", n)` without the `&`.

**"Nothing after BEGIN was saved" in SQL**
The file starts a transaction with `BEGIN` and never ends it. Add `COMMIT;` at the end.

**My web page does not update in the browser**
It reloads by itself about a second after you stop typing (the editor saves first). If the tab was
opened before you updated PocketCode, reload it once by hand.

---

## Python

**`No module named ...`**
Tap the Install button that appears under the error, or ⚙ → Python packages and type the name.

**A package will not install ("Failed building wheel", compiler errors)**
It needs compiling, which usually fails on a phone. In Termux try `pkg search python-NAME`; if
Termux has it, `pkg install python-NAME`. The Packages screen does this by itself when the package
exists there.

**`pip install` says "externally-managed-environment" (Linux/WSL2)**
Use a virtual environment for your project (⚙ → Run a command, or a terminal):

```bash
python3 -m venv .venv
.venv/bin/pip install <package>
```

**Autocomplete only suggests words from my file**
Install `jedi` from ⚙ → Python packages. Without it the editor only knows keywords and words already
in the file.

---

## SQL

**Where is my data?**
Each `.sql` file uses a SQLite database file next to it with the same name (`shop.sql` → `shop.db`).
Delete the `.db` file from the files drawer to start over.

**"no such table"**
The table was created in another `.sql` file, so it lives in that file's database. Put the
`CREATE TABLE` and the queries in the same file, or open the `.db` file in the files drawer to see
which tables it has.

**TinyDB sample: "No module named 'tinydb'"**
⚙ → Python packages → install `tinydb` (the installer normally does this).

---

## Files

**"That file is not UTF-8 text, so it cannot be edited here without damaging it"**
The file is not UTF-8 text (an image, a database, or text in an old encoding). The editor refuses to
open it so that saving cannot damage it.

**"… was changed somewhere else"**
The same file was changed in another browser tab, in the PocketCode app, or by a program, while
this tab had edits of its own. **Keep mine** saves what is on this screen over it. **Cancel** loads
the other version (Undo, the ↶ key, brings your text back). To avoid it, keep the editor open in one
place only.

**Where are my files?**
In `~/projects` inside Termux (or your Linux home). Set `POCKETCODE_PROJECTS` before
`pocketcode start` to use another folder.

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

**PocketCode stops when I close the Ubuntu window**
Windows shuts WSL down when nothing is using it. Keep the Ubuntu window open while you work.

**The browser on Windows cannot open `http://127.0.0.1:8081`**
Run `pocketcode status` inside the Ubuntu (WSL) terminal first. If it is running and the page
still does not open, run `wsl --shutdown` in PowerShell, open Ubuntu again, and `pocketcode start`.

---

## Start over

Your own files in `~/projects` are not touched by any of this.

```bash
pocketcode stop
# Linux/WSL2:
bash ~/pocketcode/installer/install-linux.sh
# Android:
bash ~/pocketcode/installer/install-termux.sh
```

Both installers are safe to run again.
