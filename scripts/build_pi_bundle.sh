#!/usr/bin/env bash
# Builds .cache/pi-1.8.0-node22.tgz: Node 22 and Pi 1.8.0 copied out of the local trp-pi:1.8.0 image,
# laid out under .nvm/ so Harbor's run command (". ~/.nvm/nvm.sh; pi ...") finds them unchanged.
# harbor_agent/local_pi.py uploads this file instead of downloading nvm, Node and Pi in every task
# container, which failed repeatedly on a slow connection. Needs no network.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$REPO/.cache"

# Docker needs a Windows path for the mount when run from Git Bash.
OUT="$(cd "$REPO/.cache" && pwd -W 2>/dev/null || pwd)"
MSYS_NO_PATHCONV=1 docker run --rm --user 0 -v "$OUT:/out" --entrypoint sh trp-pi:1.8.0 -c '
  set -eu
  B=/b/.nvm/local
  mkdir -p "$B/bin" "$B/lib"
  cp -a /usr/local/bin/node "$B/bin/"
  cp -a /usr/local/lib/node_modules "$B/lib/"
  ln -s ../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js "$B/bin/pi"
  ln -s ../lib/node_modules/npm/bin/npm-cli.js "$B/bin/npm"
  printf "%s\n" "# Not nvm: puts the bundled Node 22 and Pi 1.8.0 on PATH (see scripts/build_pi_bundle.sh)." \
    "export NVM_DIR=\"\$HOME/.nvm\"" "export PATH=\"\$NVM_DIR/local/bin:\$PATH\"" > /b/.nvm/nvm.sh
  tar -czf /out/pi-1.8.0-node22.tgz -C /b .nvm
'
ls -l "$REPO/.cache/pi-1.8.0-node22.tgz"
