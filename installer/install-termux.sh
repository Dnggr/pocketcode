#!/data/data/com.termux/files/usr/bin/bash
# PocketCode installer for Android (Termux from F-Droid). No root, no sudo.
# Safe to run more than once.
#
#   pkg install -y git && git clone https://github.com/dnggr/pocketcode.git && bash pocketcode/installer/install-termux.sh
#
# Set POCKETCODE_SKIP_CLANG=1 to leave out the C/C++ compiler (about 300 MB installed).
set -euo pipefail

if [ -z "${PREFIX:-}" ] || [ ! -d /data/data/com.termux/files/usr ]; then
  echo "[FAIL] This script must run inside Termux on Android. On Linux or WSL2 use install-linux.sh."
  exit 1
fi

REPO_URL="${POCKETCODE_REPO_URL:-https://github.com/dnggr/pocketcode.git}"
SHARE="$PREFIX/share/pocketcode"
BIN_DIR="$PREFIX/bin"
LOG="$SHARE/install.log"
FAILED=()

mkdir -p "$SHARE"
: >"$LOG"
export DEBIAN_FRONTEND=noninteractive

ok() { printf '[ OK ] %s\n' "$*"; }
fail() {
  printf '[FAIL] %s\n' "$*"
  FAILED+=("$*")
}
die() {
  printf '[FAIL] %s\n' "$*"
  echo "Install stopped. Full log: $LOG"
  exit 1
}
# step "description" command...   -> prints [ OK ] or [FAIL], returns the command's status
step() {
  local desc=$1
  shift
  printf '\n===== %s =====\n' "$desc" >>"$LOG"
  if "$@" >>"$LOG" 2>&1; then
    ok "$desc"
  else
    fail "$desc"
    return 1
  fi
}

pkg_install() { pkg install -y -o Dpkg::Options::=--force-confold "$@"; }

# --- Locate the repo (clone it when this script was piped from curl) ---------
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo "")
REPO=$(dirname "${SCRIPT_DIR:-/nonexistent/x}")
if [ ! -f "$REPO/lite/server.py" ]; then
  step "git" pkg_install git || die "git is needed to download PocketCode"
  REPO="$SHARE/src"
  if [ -d "$REPO/.git" ]; then
    step "Update PocketCode source" git -C "$REPO" pull --ff-only || true
  else
    step "Download PocketCode source" git clone --depth 1 "$REPO_URL" "$REPO" || die "could not clone $REPO_URL"
  fi
fi

echo "== 1. Languages =="
step "pkg update" pkg update -y || true
step "pkg upgrade" pkg upgrade -y -o Dpkg::Options::=--force-confold || true
# Python runs the editor itself and Python files; SQL uses Python's own sqlite3.
step "python" pkg_install python || die "Python is needed: PocketCode runs on it. See $LOG"
LANGS="python-pip nodejs-lts sqlite git curl"
if [ "${POCKETCODE_SKIP_CLANG:-0}" = "1" ]; then
  echo "       C/C++ compiler left out (POCKETCODE_SKIP_CLANG=1). Add it later: pkg install clang"
else
  LANGS="$LANGS clang"
fi
for p in $LANGS; do
  step "$p" pkg_install "$p" || true
done
# A small database library the samples use; anything else installs from the editor (Python packages).
step "pip: tinydb" pip install tinydb || true

echo "== 2. PocketCode =="
# Every step says "or stop": bash ignores set -e in a function whose result is tested, and a full
# disk must leave the installed PocketCode as it is, not half of a new one.
install_files() {
  # A fresh copy each time, so files removed from PocketCode do not linger.
  rm -rf "$SHARE/lite.new" "$SHARE/samples.new" "$SHARE/lite.old" "$SHARE/samples.old"
  cp -R "$REPO/lite" "$SHARE/lite.new" || return 1
  # Which PocketCode this is, for the editor's Help (the copy has no .git to ask).
  git -C "$REPO" log -1 --format='%h %cs' >"$SHARE/lite.new/VERSION" 2>/dev/null || rm -f "$SHARE/lite.new/VERSION"
  cp -R "$REPO/samples" "$SHARE/samples.new" || return 1
  # Termux has no /usr/bin/env; point the shebang at Termux's bash.
  sed "1s|.*|#!$PREFIX/bin/bash|" "$REPO/bin/pocketcode" >"$BIN_DIR/pocketcode.new" || return 1
  chmod 755 "$BIN_DIR/pocketcode.new" || return 1
  # All of it is there: swap. The old folders go last.
  if [ -e "$SHARE/lite" ]; then mv "$SHARE/lite" "$SHARE/lite.old" || return 1; fi
  if [ -e "$SHARE/samples" ]; then mv "$SHARE/samples" "$SHARE/samples.old" || return 1; fi
  mv "$SHARE/lite.new" "$SHARE/lite" || return 1
  mv "$SHARE/samples.new" "$SHARE/samples" || return 1
  mv -f "$BIN_DIR/pocketcode.new" "$BIN_DIR/pocketcode" || return 1
  rm -rf "$SHARE/lite.old" "$SHARE/samples.old"
  # pocketcode update pulls this folder and runs this installer again.
  (cd "$REPO" && pwd -P) >"$SHARE/repo-path"
}
step "pocketcode -> $BIN_DIR/pocketcode, editor -> $SHARE/lite" install_files || die "could not install PocketCode. See $LOG"
# Already running: restart it, or it keeps serving the old version from memory.
# (Not "status | grep -q": grep leaves at the first match, status dies on the closed pipe, and
# with pipefail the answer is always no.)
running() { [[ "$("$BIN_DIR/pocketcode" status 2>/dev/null)" == *"running at"* ]]; }
if running; then
  step "restart PocketCode (loads the new version)" "$BIN_DIR/pocketcode" restart || true
fi

echo "== 3. Android =="
if [ -d "$HOME/storage" ]; then
  ok "shared storage already set up (~/storage)"
else
  echo "       Android will ask for storage permission: tap Allow."
  step "termux-setup-storage" termux-setup-storage || true
fi
# The PocketCode launcher app starts the editor by asking Termux to run "pocketcode lite".
# Termux only accepts that when this setting is on, and only from apps you have granted the
# "Run commands in Termux environment" permission.
allow_external_apps() {
  local f="$HOME/.termux/termux.properties"
  mkdir -p "$HOME/.termux"
  touch "$f"
  if grep -qE '^[[:space:]]*allow-external-apps[[:space:]]*=[[:space:]]*true' "$f"; then
    return 0
  fi
  sed -i -E '/^[[:space:]]*#?[[:space:]]*allow-external-apps[[:space:]]*=/d' "$f"
  printf '\n# PocketCode launcher app: lets apps you grant the Termux run-command permission start commands.\nallow-external-apps = true\n' >>"$f"
  termux-reload-settings || true
}
step "allow-external-apps (for the PocketCode launcher app)" allow_external_apps || true

echo
echo "== Summary =="
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "Steps that failed (${#FAILED[@]}):"
  printf '  - %s\n' "${FAILED[@]}"
  echo "Full log: $LOG"
else
  echo "Steps: all OK."
fi
if command -v code-server >/dev/null 2>&1 || [ -d "$HOME/.local/share/code-server" ]; then
  echo
  echo "The full IDE from an older PocketCode is still installed (about 500 MB)."
  echo "PocketCode no longer uses it. Free the space with: pocketcode remove-ide"
fi
if running; then
  cat <<'NEXT'

PocketCode is running the new version: reload the editor page (or reopen the app).
The editor now needs its key: if the page asks for it, run: pocketcode url
Something wrong? pocketcode doctor
NEXT
else
  cat <<'NEXT'

Next:
  1. pocketcode start
  2. Install the PocketCode app (see the README): one tap starts and opens the editor.
     Or open the address "pocketcode start" prints (it has the editor's key) in Chrome.
  3. Something wrong? pocketcode doctor
NEXT
fi
cat <<'NEXT'

Battery: Android stops background apps. In Android Settings -> Apps -> Termux -> Battery,
choose "Unrestricted" (or turn off battery optimisation) so PocketCode keeps running.
NEXT

if [ "${#FAILED[@]}" -gt 0 ]; then
  exit 1
fi
