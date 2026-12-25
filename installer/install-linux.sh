#!/usr/bin/env bash
# PocketCode installer for Debian/Ubuntu (also used inside WSL2 on Windows).
# Safe to run more than once.
#
#   git clone https://github.com/dnggr/pocketcode.git && bash pocketcode/installer/install-linux.sh
set -euo pipefail

REPO_URL="${POCKETCODE_REPO_URL:-https://github.com/dnggr/pocketcode.git}"
SHARE="$HOME/.local/share/pocketcode"
BIN_DIR="$HOME/.local/bin"
LOG="$SHARE/install.log"
FAILED=()

mkdir -p "$SHARE" "$BIN_DIR"
: >"$LOG"
export PATH="$BIN_DIR:$PATH"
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

if [ "$(id -u)" -eq 0 ]; then
  SUDO=()
else
  command -v sudo >/dev/null 2>&1 || die "sudo is required when not running as root"
  SUDO=(sudo)
fi
command -v apt-get >/dev/null 2>&1 || die "apt-get not found. This installer supports Debian/Ubuntu only."

apt_install() { "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"; }

# --- Locate the repo (clone it when this script was piped from curl) ---------
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo "")
REPO=$(dirname "${SCRIPT_DIR:-/nonexistent/x}")
if [ ! -f "$REPO/lite/server.py" ]; then
  step "apt-get update" "${SUDO[@]}" apt-get update || true
  step "git" apt_install git || die "git is needed to download PocketCode"
  REPO="$SHARE/src"
  if [ -d "$REPO/.git" ]; then
    step "Update PocketCode source" git -C "$REPO" pull --ff-only || true
  else
    step "Download PocketCode source" git clone --depth 1 "$REPO_URL" "$REPO" || die "could not clone $REPO_URL"
  fi
fi

echo "== 1. Languages =="
step "apt-get update" "${SUDO[@]}" apt-get update || true
step "python3" apt_install python3 || die "Python is needed: PocketCode runs on it. See $LOG"
# build-essential: gcc and g++ for C and C++. nodejs: JavaScript.
for p in python3-pip python3-venv build-essential nodejs git curl; do
  step "$p" apt_install "$p" || true
done

# Ubuntu 23.04+ marks the system Python as externally managed; --user installs need the override.
pip_install() {
  python3 -m pip install --user "$@" || python3 -m pip install --user --break-system-packages "$@"
}
step "pip: tinydb" pip_install tinydb || true

if ! grep -qF '# pocketcode: PATH' "$HOME/.bashrc" 2>/dev/null; then
  printf '\nexport PATH="$HOME/.local/bin:$PATH" # pocketcode: PATH\n' >>"$HOME/.bashrc"
fi
ok "$BIN_DIR on PATH (~/.bashrc)"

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
  cp "$REPO/bin/pocketcode" "$BIN_DIR/pocketcode.new" || return 1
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
  echo "The full IDE from an older PocketCode is still installed."
  echo "PocketCode no longer uses it. Delete its data with: pocketcode remove-ide"
fi
echo
if running; then
  echo "PocketCode is running the new version: reload the editor page."
  echo "The editor now needs its key: if the page asks for it, run: pocketcode open"
  echo "Something wrong? pocketcode doctor"
else
  echo "Next:"
  echo "  1. Open a new terminal (or run: source ~/.bashrc)"
  echo "  2. pocketcode start"
  echo "  3. pocketcode open   (opens the editor in your browser; pocketcode url prints its address)"
  echo "  4. Something wrong? pocketcode doctor"
fi

if [ "${#FAILED[@]}" -gt 0 ]; then
  exit 1
fi
