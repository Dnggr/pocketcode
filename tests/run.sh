#!/usr/bin/env bash
# Every PocketCode test: server and CLI (Python), the lab diff (Node), the editor in a browser.
set -u
cd "$(dirname "$0")/.."
status=0
python3 -m unittest discover -s tests -p 'test_*.py' || status=1
for f in tests/*.unit.js; do
  [ -e "$f" ] || continue
  node "$f" || status=1
done
node tests/browser.test.js || status=1
bash -n bin/pocketcode installer/install-termux.sh installer/install-linux.sh || status=1
exit $status
