# Two stages on the same base, deliberately. better-sqlite3 compiles a binding
# against a particular Node ABI and libc, so the image that runs it has to be
# the image that built it -- swapping the runtime to alpine here is the classic
# way to get a module that installs cleanly and then cannot be loaded.
FROM node:22-bookworm-slim AS build

# better-sqlite3 prefers a prebuilt binding and falls back to compiling one.
# Without these, that fallback fails and the failure reads as a network error.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Corepack fetches the pnpm named in package.json's packageManager field, and
# will sit waiting for a confirmation nobody is there to give.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /src

# Manifests first: this layer is what lets an edit to a .vue file reuse the
# dependency install instead of repeating it.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

# The build emits a manifest of runtime dependencies pinned to exact versions,
# and a pnpm-workspace.yaml that lets better-sqlite3 build its binding.
# Installing it here rather than on the server is the point of all this: the
# server needs no Node, no pnpm, no compiler and no registry.
#
# Copied out of the workspace first. Installed in place, pnpm would be resolving
# inside a directory that still has a workspace root above it, and the whole
# claim being made here is that this directory stands on its own.
RUN cp -r /src/apps/server/dist /out && cd /out && pnpm install --prod

FROM node:22-bookworm-slim AS runtime

# Runs as the unprivileged user the base image already ships.
WORKDIR /app
COPY --from=build --chown=node:node /out ./

ENV NODE_ENV=production
# Inside a container the network namespace is the boundary, so binding every
# interface exposes nothing that the published ports do not already.
ENV HOST=0.0.0.0
ENV PORT=3000
ENV DATABASE_PATH=/data/kuldvillak.db

USER node
EXPOSE 3000

# node rather than curl: the slim image has no HTTP client, and adding one to
# ask a question the runtime can answer itself is a strange trade.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--enable-source-maps", "index.js"]
