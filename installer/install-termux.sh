#!/data/data/com.termux/files/usr/bin/bash
# PocketCode installer for Android (Termux from F-Droid). No root, no sudo.
# Safe to run more than once.
#
#   pkg install -y git && git clone https://github.com/dnggr/pocketcode.git && bash pocketcode/installer/install-termux.sh
set -euo pipefail

if [ -z "${PREFIX:-}" ] || [ ! -d /data/data/com.termux/files/usr ]; then
  echo "[FAIL] This script must run inside Termux on Android. On Linux or WSL2 use install-linux.sh."
  exit 1
fi

REPO_URL="${POCKETCODE_REPO_URL:-https://github.com/dnggr/pocketcode.git}"
SHARE="$PREFIX/share/pocketcode"
BIN_DIR="$PREFIX/bin"
SHIM="$SHARE/android-as-linux.js"
CS_USER_DIR="$HOME/.local/share/code-server/User"
CS_CONFIG_DIR="$HOME/.config/code-server"
LOG="$SHARE/install.log"
STAMP=$(date +%Y%m%d-%H%M%S)
FAILED=()
EXT_FAILED=()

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

# The code-server package runs on its own bundled Node.js (nodejs-24 from tur-repo), which can be
# built against a newer C++ runtime than Termux ships ("CANNOT LINK EXECUTABLE"). When that
# happens, run code-server on Termux's own node instead. Decided in step 2.
CS_ENTRY="$PREFIX/lib/code-server/out/node/entry.js"
CS_MODE=launcher
cs_raw() {
  if [ "$CS_MODE" = node ]; then
    node "$CS_ENTRY" "$@"
  else
    code-server "$@"
  fi
}
pick_cs_mode() {
  if code-server --version; then
    CS_MODE=launcher
  elif node "$CS_ENTRY" --version; then
    CS_MODE=node
  else
    return 1
  fi
}

# code-server with the platform shim, so extensions install and load on Android.
cs() { NODE_OPTIONS="--require $SHIM" cs_raw "$@"; }

# --- Locate the repo (clone it when this script was piped from curl) ---------
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo "")
REPO=$(dirname "${SCRIPT_DIR:-/nonexistent/x}")
if [ ! -f "$REPO/installer/extensions.txt" ]; then
  step "git" pkg_install git || die "git is needed to download PocketCode"
  REPO="$SHARE/src"
  if [ -d "$REPO/.git" ]; then
    step "Update PocketCode source" git -C "$REPO" pull --ff-only || true
  else
    step "Download PocketCode source" git clone --depth 1 "$REPO_URL" "$REPO" || die "could not clone $REPO_URL"
  fi
fi

install_cli() {
  install -m 755 "$REPO/bin/pocketcode" "$BIN_DIR/pocketcode"
  # Termux has no /usr/bin/env; point the shebang at Termux's bash.
  sed -i "1s|.*|#!$PREFIX/bin/bash|" "$BIN_DIR/pocketcode"
  cp "$REPO/installer/extensions.txt" "$REPO/installer/extensions-db.txt" "$REPO/installer/extensions-ai.txt" "$SHARE/"
  # PocketCode Lite (the small phone-first editor) and the samples it copies on first start.
  mkdir -p "$SHARE/lite" "$SHARE/samples"
  cp -R "$REPO/lite/." "$SHARE/lite/"
  cp -R "$REPO/samples/." "$SHARE/samples/"
}
# The languages PocketCode Lite runs: Python, JavaScript (Node.js), C and C++ (clang), SQL
# (Python's own sqlite3) and shell. Set POCKETCODE_SKIP_CLANG=1 to leave out the C/C++ compiler
# (about 300 MB installed) on a phone that is short of space.
lite_languages() {
  local p
  local list="python python-pip nodejs-lts sqlite"
  [ "${POCKETCODE_SKIP_CLANG:-0}" = "1" ] || list="$list clang"
  for p in $list; do
    step "$p" pkg_install "$p" || true
  done
}
# PocketCode Lite needs only Python. If the full IDE cannot be installed, still leave the user
# with a working editor (and the languages it runs) instead of nothing.
lite_fallback() {
  mkdir -p "$BIN_DIR" "$SHARE"
  lite_languages
  if install_cli >>"$LOG" 2>&1; then
    echo "[ OK ] PocketCode Lite (the light editor) is installed anyway. Start it with: pocketcode start"
  fi
}

echo "== 1. Packages =="
step "pkg update" pkg update -y || true
step "pkg upgrade" pkg upgrade -y -o Dpkg::Options::=--force-confold || true
step "tur-repo" pkg_install tur-repo || { lite_fallback; die "tur-repo is required for code-server"; }
step "pkg update (with tur-repo)" pkg update -y || true
lite_languages
for p in ruff postgresql redis git ripgrep openssh curl; do
  step "$p" pkg_install "$p" || true
done
for m in redis tinydb pymongo; do
  step "pip: $m" pip install "$m" || true
done

echo "== 2. code-server =="
if command -v code-server >/dev/null 2>&1; then
  ok "code-server (already installed)"
else
  step "code-server" pkg_install code-server || { lite_fallback; die "code-server did not install. See $LOG"; }
fi
if pick_cs_mode >>"$LOG" 2>&1; then
  if [ "$CS_MODE" = node ]; then
    ok "code-server starts (using Termux's node: the bundled one does not link on this device)"
  else
    ok "code-server starts"
  fi
else
  lite_fallback
  die "code-server does not start, with its own node or with Termux's. See $LOG"
fi
step "android-as-linux.js shim" cp "$REPO/installer/android-as-linux.js" "$SHIM" || die "could not install the platform shim"
step "code-server runs with the shim" cs --version || true

echo "== 3. Settings =="
# install_config <source> <destination>: back up a different existing file, then copy.
install_config() {
  local src=$1 dest=$2
  mkdir -p "$(dirname "$dest")"
  if [ -f "$dest" ] && ! cmp -s "$src" "$dest"; then
    cp "$dest" "$dest.bak-$STAMP"
    echo "       backed up existing $(basename "$dest") to $dest.bak-$STAMP"
  fi
  cp "$src" "$dest"
}
# Android settings = repo settings + the phone layout overlay + the Termux ruff binary
# (the extension's bundled ruff cannot run here).
make_android_settings() {
  node -e '
    const fs = require("fs");
    const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
    const s = Object.assign(read(process.argv[1]), read(process.argv[2]));
    s["ruff.path"] = [process.argv[3]];
    fs.writeFileSync(process.argv[4], JSON.stringify(s, null, 2) + "\n");
  ' "$REPO/config/settings.json" "$REPO/config/settings.android.json" "$PREFIX/bin/ruff" "$SHARE/settings.android.json"
}
if step "phone layout + ruff.path -> $PREFIX/bin/ruff" make_android_settings; then
  step "settings.json" install_config "$SHARE/settings.android.json" "$CS_USER_DIR/settings.json" || true
fi
step "keybindings.json" install_config "$REPO/config/keybindings.json" "$CS_USER_DIR/keybindings.json" || true

echo "== 4. Extensions (Open VSX, core set) =="
while IFS= read -r id; do
  if cs --install-extension "$id" >>"$LOG" 2>&1; then
    ok "$id"
  else
    printf '[FAIL] %s\n' "$id"
    EXT_FAILED+=("$id")
  fi
done < <(grep -v '^[[:space:]]*\(#\|$\)' "$REPO/installer/extensions.txt" | tr -d '\r' | sed 's/[[:space:]]*$//')

echo "== 5. Key row extension =="
# The packaging tool (@vscode/vsce) pulls in a signing helper whose optional native binaries and
# install script reject Android. Signing is only for publishing to a marketplace, not for a local
# .vsix, so skip both. android-cpus.js works around os.cpus() being empty on Android, which
# otherwise breaks the packaging tool's secret scan.
build_keys() {
  (cd "$REPO/pocketcode-keys" && npm install --omit=optional --ignore-scripts --no-audit --no-fund &&
    NODE_OPTIONS="--require $REPO/installer/android-cpus.js" npm run package -- --out "$SHARE/pocketcode-keys.vsix")
}
if [ -f "$REPO/pocketcode-keys/package.json" ]; then
  if step "Build pocketcode-keys.vsix" build_keys; then
    step "Install pocketcode-keys" cs --install-extension "$SHARE/pocketcode-keys.vsix" --force || true
  fi
else
  fail "pocketcode-keys source not found in $REPO"
fi

echo "== 6. AI autocomplete config =="
if [ -f "$HOME/.continue/config.yaml" ]; then
  ok "$HOME/.continue/config.yaml already exists (left untouched)"
else
  mkdir -p "$HOME/.continue"
  step "$HOME/.continue/config.yaml (example, edit it to enable AI)" \
    cp "$REPO/config/continue-config.example.yaml" "$HOME/.continue/config.yaml" || true
fi

echo "== 7. pocketcode command =="
step "pocketcode -> $BIN_DIR/pocketcode" install_cli || true

echo "== 8. code-server config =="
write_cs_config() {
  local dest="$CS_CONFIG_DIR/config.yaml" tmp
  mkdir -p "$CS_CONFIG_DIR"
  tmp=$(mktemp)
  printf 'bind-addr: 127.0.0.1:8080\nauth: none\ncert: false\ndisable-telemetry: true\ndisable-update-check: true\n' >"$tmp"
  if [ -f "$dest" ] && ! cmp -s "$tmp" "$dest"; then
    cp "$dest" "$dest.bak-$STAMP"
  fi
  mv "$tmp" "$dest"
}
step "bind 127.0.0.1:8080, auth none (localhost only)" write_cs_config || true

echo "== 9. Android =="
if [ -d "$HOME/storage" ]; then
  ok "shared storage already set up (~/storage)"
else
  echo "       Android will ask for storage permission: tap Allow."
  step "termux-setup-storage" termux-setup-storage || true
fi
step "termux-wake-lock" termux-wake-lock || true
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
if [ "${#EXT_FAILED[@]}" -gt 0 ]; then
  echo "Extensions that failed (${#EXT_FAILED[@]}): ${EXT_FAILED[*]}"
  echo "  retry later with: pocketcode update"
else
  echo "Extensions: all installed."
fi
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "Steps that failed (${#FAILED[@]}):"
  printf '  - %s\n' "${FAILED[@]}"
  echo "Full log: $LOG"
else
  echo "Steps: all OK."
fi
cat <<'NEXT'

Optional, not installed by default to save memory:
  pocketcode add db    database tools (SQLTools, Database Client, MongoDB)
  pocketcode add ai    AI tab autocomplete (Continue)

Next:
  1. pocketcode doctor
  2. Install the PocketCode launcher app (see the README): one tap opens the editor.
     Without the app: run  pocketcode start  and open http://127.0.0.1:8081 in Chrome.
  3. Only if you need it, the full IDE (heavy, about 1 GB of memory): pocketcode ide,
     then http://127.0.0.1:8080, or in the editor: settings -> Open the full IDE.

Keyboard: the key row at the bottom of the IDE covers Tab, Esc, arrows and symbols.
For real Ctrl shortcuts (Ctrl+S, Ctrl+P, Ctrl+/), install the "Unexpected Keyboard"
app from F-Droid or the Play Store. A Bluetooth keyboard also works with no setup.

Battery: Android stops background apps. In Android Settings -> Apps -> Termux -> Battery,
choose "Unrestricted" (or turn off battery optimisation) so the IDE keeps running.
NEXT

if [ "${#FAILED[@]}" -gt 0 ] || [ "${#EXT_FAILED[@]}" -gt 0 ]; then
  exit 1
fi
