# Labs and polish: design

## Why
PocketCode is mainly for students doing PocketLearn labs on a phone. The first lab worked end to end
on a real phone; this round makes the lab loop smoother and fixes rough edges seen there.

## What gets built
1. **Header never clips the language picker.** On narrow phones (the screenshot: 393 px) the `>_`
   button overlapped the Python dropdown. The picker gets the room it needs; below a width where the
   bar cannot fit everything, `>_` and New file move into the ⚙ menu (they stay in the bar on wider screens).
2. **Failed tests are easier to read.**
   - Expected and actual output are shown line by line, with the first differing line marked
     (also catches trailing spaces and a missing/extra line, said in words).
   - **Run with this input** on a failed test runs the file through ▶ with that test's arguments and
     input fed in, so the student sees their program's behaviour in the normal output panel.
   - Hints open one at a time: **Show a hint** reveals hint 1, then the button offers hint 2, and so on.
     The count of hints shown is kept per lab.
3. **Next lab, without losing progress.** Progress is only saved by PocketLearn
   (`/labs/<id>?result=pass`). A Next lab button inside the editor would skip that save, so
   instead: after **Back to PocketLearn ✓**, PocketLearn's "Solved in PocketCode" box shows
   **Next lab: <title> → Open in PocketCode** right there (today a Next lab link exists further down
   the page and leads to the web page, not the editor). Changed file: `pocketlearn/src/components/LabResult.tsx`
   and the lab page that renders it; no change to the lab JSON.
4. **Every file remembers its place.** Cursor and scroll position are kept per file (in the same
   browser storage as open tabs) and restored when the file is opened again — labs included.
5. **`pocketcode update` says what is new.** After a successful pull it prints the subjects of the
   new commits (up to 15, then "and N more"), or "Already up to date" when there were none.
6. **Help inside the editor.** ⚙ → **Help** opens a panel with short sections: Update PocketCode,
   Start / stop / restart, Something is wrong (doctor, selftest, where the log is), First install
   (Termux steps), the app (APK) and Pocket Labs. Each command is shown in a box with a **Copy**
   button, because they are typed in Termux, not in the editor. Where the editor can do it itself
   (run a shell command via ⚙ → Run a command), a **Run here** button runs it — but not for `update`,
   `stop` or `restart`, which would stop the editor mid-command; those say "type this in Termux".
   The panel shows the installed version (commit and date) so "am I up to date?" has an answer.
   `pocketcode help` in the terminal gets the same sections in plain text.

## Approaches considered
- Next lab in the editor using a `next` field in the lab JSON: simple, but the solved lab would not be
  saved on PocketLearn unless the student also tapped Back. Rejected for that reason.
- Next lab in the editor that opens PocketLearn to save and then bounces back to the app: two app
  switches per lab, and the `pocketcode://` app path is not yet verified on a phone. Rejected.
- Chosen: save on PocketLearn, offer the next lab there (above).

## Non-goals
No new languages, no APK rebuild, no change to how tests are judged.

## Left to the builder
Exact breakpoint for the header, wording of messages, the diff layout details.
Verify on a 393 px emulated phone in Chromium; update README "verified" notes for what was checked.
PocketLearn has uncommitted work of the user's (`progress.ts`, course files): commit only the files
this change touches there.
