#!/usr/bin/env bash
# Deploy the Obsidian Notes sync service to a server over SSH.
#
# Usage:
#   ./deploy.sh <user@host> [port]
#
# What it does:
#   1. rsyncs server.js + systemd unit to the host (~/obsidian-sync is
#      copied to /srv/obsidian-sync by the remote install steps below)
#   2. creates the obsidian-sync system user + /srv/obsidian-sync/data
#   3. generates a sync token on first deploy (/etc/obsidian-sync.env)
#      — or keeps the existing one on redeploys
#   4. installs + starts the systemd service
#
# The service binds to 127.0.0.1:8787 by default. Put nginx (or any reverse
# proxy with TLS) in front of it for browser access — see server/README.md.

set -euo pipefail

DEST="${1:?usage: ./deploy.sh <user@host> [port]}"
PORT="${2:-22}"

REMOTE_DIR="/srv/obsidian-sync"
SSH_OPTS=(-p "$PORT" -o StrictHostKeyChecking=accept-new)

echo "==> Deploying to $DEST (ssh port $PORT)…"

# 1. Copy the service files.
rsync -avz -e "ssh ${SSH_OPTS[*]}" \
  --exclude data --exclude node_modules --exclude .git \
  "$(dirname "$0")/" "$DEST:~/obsidian-sync-staging/"

# 2. Install on the remote.
ssh "${SSH_OPTS[@]}" "$DEST" bash -s <<'REMOTE'
set -euo pipefail

if [ "$(id -u)" -ne 0 ] && ! sudo -n true 2>/dev/null; then
  echo "NOTE: no passwordless sudo — run the remote steps manually (see README)."
fi
SUDO=""
[ "$(id -u)" -eq 0 ] || SUDO="sudo"

command -v node >/dev/null 2>&1 || { echo "ERROR: node is not installed on the server"; exit 1; }

$SUDO mkdir -p /srv/obsidian-sync/data
$SUDO cp ~/obsidian-sync-staging/server.js /srv/obsidian-sync/server.js
$SUDO cp ~/obsidian-sync-staging/package.json /srv/obsidian-sync/package.json

if ! id obsidian-sync >/dev/null 2>&1; then
  $SUDO useradd --system --home /srv/obsidian-sync --shell /usr/sbin/nologin obsidian-sync
fi
$SUDO chown -R obsidian-sync:obsidian-sync /srv/obsidian-sync

# First deploy: generate the token. Redeploys keep the existing file.
if [ ! -f /etc/obsidian-sync.env ]; then
  TOKEN=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")
  $SUDO tee /etc/obsidian-sync.env >/dev/null <<EOF
SYNC_TOKENS=$TOKEN
PORT=8787
HOST=127.0.0.1
DATA_FILE=/srv/obsidian-sync/data/sync.json
EOF
  $SUDO chmod 600 /etc/obsidian-sync.env
  echo "==> Generated sync token (also kept in /etc/obsidian-sync.env):"
  echo "    $TOKEN"
fi

$SUDO cp ~/obsidian-sync-staging/obsidian-sync.service /etc/systemd/system/obsidian-sync.service
$SUDO systemctl daemon-reload
$SUDO systemctl enable --now obsidian-sync
sleep 1
$SUDO systemctl --no-pager --lines=5 status obsidian-sync || true

echo "==> Remote install done."
REMOTE

echo "==> Deploy complete."
echo "    Health check (on the server): curl http://127.0.0.1:8787/api/health"
