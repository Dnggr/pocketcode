# Phone test checklist

What cannot be tested from a PC: run these on a real Android phone after a change to the app
(`android/`) or to how the app and the editor talk (`/healthz`, the key, `bin/pocketcode`).
Write down the phone, the Android version and the result of every step (OK, or what happened),
then put the results in the README status table.

You need: the newest `pocketcode-launcher.apk` (from `apk-latest`, or the artifact of the
workflow run you are testing), Termux from F-Droid, and a PocketLearn lab link
(`pocketcode://lab/py-greeting` opens from the lab page's **Open in PocketCode** button).

## 1. First install on a fresh phone

Use a phone (or a new Android user profile) that never had PocketCode or Termux.

1. Install Termux from F-Droid. Open it and run the four lines from the README
   (`pkg update`, `git clone`, `install-termux.sh`, `pocketcode start`).
   - Every installer step says `[ OK ]`. Android asked for storage permission once.
   - `pocketcode start` prints `Open: http://127.0.0.1:8081/?token=…`.
2. `ls -l ~/.local/state/pocketcode/token` shows `-rw-------`.
3. Install the APK. Android may ask to allow installs from the browser.
4. Open the app. It asks "Run commands in Termux environment": tap **Allow**.
   - The editor appears (not the sign-in page). Copy and paste with the ✎ key work (clipboard bridge).
   - `cat ~/.local/state/pocketcode/app-tokens` in Termux shows one line (the app's key).
5. Close the app (swipe it away) and open it again: the editor appears without asking anything.

## 2. Pocket Labs link (pocketcode://lab/<id>)

Do each with the lab page open in the phone's browser and tap **Open in PocketCode**.

1. **Cold start:** swipe the PocketCode app away first. The app opens, shows the editor with
   the lab's file and the lab bar.
2. **App already open:** open the app, go to the browser, tap the link. The same app window
   switches to the lab (no second copy of the app, no reload of everything).
3. **Termux not running:** in Termux run `pocketcode stop`, then `exit`, and swipe Termux away.
   Tap the link. The app says *Starting PocketCode…*, then shows the lab (allow up to a minute).
4. Tap **Check**. Write a wrong answer: the failed test shows *Your program gave*. Fix it: all pass.
5. Write `while True: pass` and tap **Check**: the button turns into **Stop**; tap it. The status
   says *Stopped: 0 of N pass* within a few seconds.
6. **An old link stays closed:** open a lab from its link, open another file, press Home, let Android close
   the app (or turn on *Don't keep activities*), and open PocketCode from the recent apps: your file is
   shown, not the lab again.
7. **Task → Start this lab over → Start over:** the starting code is back, and the files drawer
   shows `<file>.bak` with your code.
8. Make every test pass, tap **Back to PocketLearn ✓**: the lab opens in the phone's browser
   (where you are signed in to PocketLearn) and shows it as solved.

## 3. Start, stop, restart

1. With the app open, run `pocketcode stop` in Termux. Go back to the app: it starts the editor
   again by itself (or after **Try again**).
2. `pocketcode restart` while the app is open: switch back to the app; it works after a moment.
3. Run a program that takes long (`import time; time.sleep(120); print("done")`), switch to
   Termux: the notification says *wake lock held*. When the program ends it no longer does.
4. Leave a program waiting for input, close the app, wait 6 minutes, open the app: the output says
   *PocketCode stopped this run: nobody looked at its output for 5 minutes*.
5. Slow phone check: while a C++ file compiles (first run), swipe the app away and open it again.
   The editor must not be restarted (the compile finishes; `pocketcode status` still shows the
   same process; the log has no new start).
6. Answer **Deny** to the Termux permission: the app says what to do. Allow it in the phone's settings and go
   back to the app: it goes on by itself, without **Try again**.
7. Disable Termux (phone settings → Apps → Termux → Disable) and open the app: it says so at once, not after two
   minutes. Enable it again.
8. While the app says *Starting PocketCode…*, turn the phone sideways: the text can be scrolled, and the start goes on.
9. The start screen and ⚙ → **Help** show the app's version (0.2.0 or later).
10. Files drawer → **Import**: pick two or more files at once; all of them arrive.

## 4. The key (sign-in)

1. In Chrome on the phone, open `http://127.0.0.1:8081`: the page says it has no key yet and
   shows `pocketcode url`. Run it in Termux, copy the address, open it in Chrome: the editor opens,
   the address bar shows no `token=`, and Back does not return to the address with the key.
   ⋮ → History: note whether the address with the key is listed (expected: it may be).
2. Close Chrome, run `pocketcode restart`, open `http://127.0.0.1:8081` again: still signed in.
3. Chrome **⋮ → Add to Home screen → Install**. Open the icon: the editor (no sign-in page).
   After `pocketcode restart` the icon still opens the editor.
4. The desktop lab link in Chrome on the phone: type `http://127.0.0.1:8081/#lab=py-greeting`,
   or tap a link to it from another site. When Chrome is signed in, the lab opens straight away.
   In an incognito tab the page shows
   `pocketcode url py-greeting`. Pasting that command's address into the box opens the lab.
5. In the app: ⋯ on a file → **Download to phone**, and ⚙ → **Back up all files**. The browser
   downloads the file / the zip (the link works without the app's key for 5 minutes).
6. **Old app, new PocketCode:** install the previous `apk-latest` (before the key), keep the new
   PocketCode in Termux. Opening the app shows *Update the PocketCode app* with the download link.
7. **New app, old PocketCode:** in Termux check out a commit from before the key
   (`cd ~/pocketcode && git checkout 46461aa && bash installer/install-termux.sh`), open the new
   app: the editor works (copy/paste through the app's clipboard bridge does not, by design).
   Go back with `git checkout main && bash installer/install-termux.sh`.
8. Delete the key: `rm ~/.local/state/pocketcode/token && pocketcode restart`. Chrome now shows
   the sign-in page (open the new `pocketcode url`); the app keeps working (its own key).

## 5. Renderer recovery

Android may kill the WebView's page to free memory; the app must reload the editor, not close.

1. Open the app with a file that has unsaved typing; wait for the autosave (a second).
2. Make Android reclaim the page: switch to other apps and open many heavy ones (games, the camera,
   a dozen Chrome tabs) until going back to PocketCode reloads it. On a low-memory phone this
   happens on its own.
3. Back in the app: it shows *Starting PocketCode…* briefly, then the editor with your file and
   text. The app did not close. Copy and paste still work (the new page got the bridges again).
4. Also: Developer options → **Don't keep activities** on, switch to another app and back: the
   app starts again and shows the editor. Turn the option off afterwards.

## 6. Back button

1. Open the files drawer, press Back: the drawer closes, the app stays.
2. With nothing open, press Back: the app goes to the background (not closed); opening it again
   shows the same file.
