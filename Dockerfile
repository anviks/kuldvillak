# node:22-bookworm-slim reads as: the official Node image, Node 22, on Debian 12
# ("bookworm"), in the trimmed variant that drops the build tools and manuals the
# full image carries.
#
#   22        matches the esbuild target and package.json engines.
#   bookworm  pinned rather than the bare `-slim`, which follows whatever Debian
#             the image maintainers move to next.
#   slim      nothing here needs a compiler.
#
# There are no native modules left. The database driver is plain JavaScript, so
# the build stage installs no toolchain, the two stages are not obliged to share
# a libc, and an image that installs cleanly cannot fail to load at runtime --
# which is the whole class of problem better-sqlite3 used to bring with it.
FROM node:22-bookworm-slim AS build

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

# The build emits a manifest of runtime dependencies pinned to exact versions.
# Installing it here rather than on the server is the point of all this: the
# server needs no Node, no pnpm and no registry. Nothing in it runs an install
# script, so there is no build-script allowlist to carry either.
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

USER node
EXPOSE 3000

# node rather than curl: the slim image has no HTTP client, and adding one to
# ask a question the runtime can answer itself is a strange trade.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--enable-source-maps", "index.js"]
