#!/usr/bin/env bash
#
# Builds and restarts the app on the server, in one command.
#
# The source is synced and the image is built there. Nothing about the app
# lands on the server outside the image: no node_modules, no compiler, no
# registry login, and nothing whose ownership has to be argued with.
#
#   KULDVILLAK_HOST=user@server ./deploy.sh
#
# Once this repository has a remote, replace the rsync with a `git pull` in the
# same place; nothing else here changes.
set -euo pipefail

: "${KULDVILLAK_HOST:?set KULDVILLAK_HOST, e.g. user@server}"
REMOTE_PATH=${KULDVILLAK_PATH:-/srv/kuldvillak}

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

echo "→ syncing source to $KULDVILLAK_HOST:$REMOTE_PATH"
# Everything the image build makes for itself is excluded: sending it would be
# slower and, for node_modules, actively wrong across two machines.
rsync -a --delete \
    --exclude .git \
    --exclude node_modules \
    --exclude dist \
    --exclude .env \
    --exclude 'apps/server/data' \
    "$here/" "$KULDVILLAK_HOST:$REMOTE_PATH/"

echo "→ building and restarting"
ssh "$KULDVILLAK_HOST" "cd '$REMOTE_PATH' && docker compose up -d --build"

echo "→ waiting for the container to report healthy"
# The container publishes no ports -- Caddy reaches it over the proxy network --
# so its own healthcheck is what there is to ask.
ssh "$KULDVILLAK_HOST" '
    for _ in $(seq 1 30); do
        status=$(docker inspect --format "{{.State.Health.Status}}" kuldvillak 2>/dev/null || echo missing)
        case "$status" in
            healthy) echo "healthy"; exit 0 ;;
            unhealthy) echo "unhealthy"; docker logs --tail 40 kuldvillak; exit 1 ;;
        esac
        sleep 2
    done
    echo "timed out waiting; last status: $status"
    docker logs --tail 40 kuldvillak
    exit 1
'
echo "✓ deployed"
