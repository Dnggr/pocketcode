#!/usr/bin/env bash
# PocketCode installer for Debian/Ubuntu (also used inside WSL2).
# Safe to run more than once.
#
#   git clone https://github.com/dnggr/pocketcode.git && bash pocketcode/installer/install-linux.sh
set -euo pipefail

REPO_URL="${POCKETCODE_REPO_URL:-https://github.com/dnggr/pocketcode.git}"
SHARE="$HOME/.local/share/pocketcode"
BIN_DIR="$HOME/.local/bin"
CS_USER_DIR="$HOME/.local/share/code-server/User"
CS_CONFIG_DIR="$HOME/.config/code-server"
LOG="$SHARE/install.log"
STAMP=$(date +%Y%m%d-%H%M%S)
FAILED=()
EXT_FAILED=()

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
if [ ! -f "$REPO/installer/extensions.txt" ]; then
  step "apt-get update" "${SUDO[@]}" apt-get update || true
  step "git" apt_install git || die "git is needed to download PocketCode"
  REPO="$SHARE/src"
  if [ -d "$REPO/.git" ]; then
    step "Update PocketCode source" git -C "$REPO" pull --ff-only || true
  else
    step "Download PocketCode source" git clone --depth 1 "$REPO_URL" "$REPO" || die "could not clone $REPO_URL"
  fi
fi

echo "== 1. Packages =="
step "apt-get update" "${SUDO[@]}" apt-get update || true
# build-essential: gcc and g++, so C and C++ files run in PocketCode Lite.
for p in python3 python3-pip python3-venv sqlite3 build-essential postgresql redis-server git ripgrep curl; do
  step "$p" apt_install "$p" || true
done

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
install_node() {
  curl -fsSL https://deb.nodesource.com/setup_lts.x | "${SUDO[@]}" bash - && apt_install nodejs
}
if [ "$(node_major)" -ge 20 ] && command -v npm >/dev/null 2>&1; then
  ok "Node.js $(node -v) (already installed)"
else
  step "Node.js LTS (NodeSource)" install_node || true
fi

# Ubuntu 23.04+ marks the system Python as externally managed; --user installs need the override.
pip_install() {
  python3 -m pip install --user "$@" || python3 -m pip install --user --break-system-packages "$@"
}
for m in ruff redis tinydb pymongo; do
  step "pip: $m" pip_install "$m" || true
done

if ! grep -qF '# pocketcode: PATH' "$HOME/.bashrc" 2>/dev/null; then
  printf '\nexport PATH="$HOME/.local/bin:$PATH" # pocketcode: PATH\n' >>"$HOME/.bashrc"
fi
ok "$BIN_DIR on PATH (~/.bashrc)"

install_cli() {
  install -m 755 "$REPO/bin/pocketcode" "$BIN_DIR/pocketcode"
  cp "$REPO/installer/extensions.txt" "$REPO/installer/extensions-db.txt" "$REPO/installer/extensions-ai.txt" "$SHARE/"
  # PocketCode Lite (the small phone-first editor) and the samples it copies on first start.
  mkdir -p "$SHARE/lite" "$SHARE/samples"
  cp -R "$REPO/lite/." "$SHARE/lite/"
  cp -R "$REPO/samples/." "$SHARE/samples/"
}
# PocketCode Lite needs only Python. If the full IDE cannot be installed, still leave the user
# with a working editor instead of nothing.
lite_fallback() {
  mkdir -p "$BIN_DIR" "$SHARE"
  if install_cli >>"$LOG" 2>&1; then
    echo "[ OK ] PocketCode Lite (the light editor) is installed anyway. Start it with: pocketcode lite"
  fi
}

echo "== 2. code-server =="
install_code_server() { curl -fsSL https://code-server.dev/install.sh | sh; }
if command -v code-server >/dev/null 2>&1; then
  ok "code-server $(code-server --version 2>/dev/null | head -n 1 | cut -d' ' -f1) (already installed)"
else
  step "code-server" install_code_server || { lite_fallback; die "code-server did not install. See $LOG"; }
fi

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
step "settings.json" install_config "$REPO/config/settings.json" "$CS_USER_DIR/settings.json" || true
step "keybindings.json" install_config "$REPO/config/keybindings.json" "$CS_USER_DIR/keybindings.json" || true

echo "== 4. Extensions (Open VSX, core set) =="
while IFS= read -r id; do
  if code-server --install-extension "$id" >>"$LOG" 2>&1; then
    ok "$id"
  else
    printf '[FAIL] %s\n' "$id"
    EXT_FAILED+=("$id")
  fi
done < <(grep -v '^[[:space:]]*\(#\|$\)' "$REPO/installer/extensions.txt" | tr -d '\r' | sed 's/[[:space:]]*$//')

echo "== 5. Key row extension =="
# --ignore-scripts: the packaging tool's signing helper has an install script that rejects
# unsupported platforms. Signing is only for publishing, not for a local .vsix.
build_keys() {
  (cd "$REPO/pocketcode-keys" && npm install --ignore-scripts --no-audit --no-fund && npm run package -- --out "$SHARE/pocketcode-keys.vsix")
}
if [ -f "$REPO/pocketcode-keys/package.json" ]; then
  if step "Build pocketcode-keys.vsix" build_keys; then
    step "Install pocketcode-keys" code-server --install-extension "$SHARE/pocketcode-keys.vsix" --force || true
  fi
else
  fail "pocketcode-keys source not found in $REPO"
fi

echo "== 6. AI autocomplete config =="
if [ -f "$HOME/.continue/config.yaml" ]; then
  ok "~/.continue/config.yaml already exists (left untouched)"
else
  mkdir -p "$HOME/.continue"
  step "~/.continue/config.yaml (example, edit it to enable AI)" \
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
echo
echo "Optional, not installed by default to save memory:"
echo "  pocketcode add db    database tools (SQLTools, Database Client, MongoDB)"
echo "  pocketcode add ai    AI tab autocomplete (Continue)"
echo
echo "Next:"
echo "  1. Open a new terminal (or run: source ~/.bashrc)"
echo "  2. pocketcode doctor"
echo "  3. Editor:    pocketcode start   then open http://127.0.0.1:8081"
echo "     Full IDE:  pocketcode ide     then open http://127.0.0.1:8080"

if [ "${#FAILED[@]}" -gt 0 ] || [ "${#EXT_FAILED[@]}" -gt 0 ]; then
  exit 1
fi
