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
#
# The leading slash anchors these to the top of the transfer, so `/config` means
# the deployment's own config directory and not some directory of that name
# further down the tree.
rsync -a --delete \
    --exclude .git \
    --exclude node_modules \
    --exclude dist \
    --exclude /.env \
    --exclude /config \
    "$here/" "$KULDVILLAK_HOST:$REMOTE_PATH/"

# --delete plus a mistaken exclude is how a deployment quietly loses the two
# things that are not in the repository. Checking costs one round trip and
# turns that into a stop rather than a surprise.
echo "→ checking the local configuration survived"
ssh "$KULDVILLAK_HOST" "
    missing=
    for f in .env config/allowed-emails; do
        [ -e '$REMOTE_PATH'/\$f ] || missing=\"\$missing \$f\"
    done
    if [ -n \"\$missing\" ]; then
        echo \"missing from $REMOTE_PATH:\$missing\" >&2
        exit 1
    fi
"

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
