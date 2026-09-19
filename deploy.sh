#!/usr/bin/env bash
#
# Builds and restarts the app on the server, in one command.
#
#   KULDVILLAK_HOST=user@server ./deploy.sh
#
# The server fetches the commit from origin and builds the image itself.
# Nothing about the app lands there outside the image: no node_modules, no
# compiler, no registry login, and nothing whose ownership has to be argued
# with.
set -euo pipefail

: "${KULDVILLAK_HOST:?set KULDVILLAK_HOST, e.g. user@server}"
REMOTE_PATH=${KULDVILLAK_PATH:-/srv/kuldvillak}

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$here"

branch=$(git rev-parse --abbrev-ref HEAD)

# The server deploys a commit, so anything not pushed would put something live
# that is not the thing being looked at. Both of these are refusals rather than
# warnings: a deploy that quietly differs from the working tree is the kind of
# difference found hours later.
if [ -n "$(git status --porcelain)" ]; then
    echo "working tree is dirty -- commit or stash before deploying" >&2
    exit 1
fi
if [ -n "$(git log --oneline "origin/$branch..$branch" 2>/dev/null)" ]; then
    echo "$branch has commits origin does not -- push before deploying" >&2
    exit 1
fi

target=$(git rev-parse HEAD)
echo "→ deploying $branch at ${target:0:8}"

# Reset to the exact commit rather than to origin/$branch: someone else pushing
# between the check above and this line should not change what goes live.
#
# .env and config/ are untracked and ignored, so this leaves them alone. That
# is the whole reason this is a fetch rather than a file sync -- there is no
# --delete to exclude them from and nothing to check survived.
ssh "$KULDVILLAK_HOST" "
    set -e
    cd '$REMOTE_PATH'
    git fetch --prune origin
    git reset --hard '$target'
    docker compose up -d --build
"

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
echo "✓ deployed ${target:0:8}"
