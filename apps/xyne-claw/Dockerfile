# Pinned by digest; bump the tag and the digest together. This Node only builds: the service runs on
# the Node of the distroless image below (22.24.0 at its digest), which is bumped by itself.
FROM node:22.23.4-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS base
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# No Chromium, ffmpeg, curl, zip, gnupg or git: nothing in this pod runs them (git
# runs in the sandbox). Browser work runs in the sandbox, with its Chromium and
# Playwright MCP, and so does /record-skill's ffmpeg.

# Quarto removed 2026-07-14: its only consumers (pgm-* and workload-* tools)
# are hard-disabled in xyne-claw-shared/src/tools/registry.ts for security
# (process-local rendering of model-controlled documents). ~150MB image
# savings. If those tool sets are ever re-enabled, rendering belongs in the
# SANDBOX image, not here.


FROM base AS builder
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@10.15.0+sha512.486ebc259d3e999a4e8691ce03b5cac4a71cbeca39372a9b762cb500cfdf0873e2cb16abe3d951b1ee2cf012503f027b98b6584e4df22524e0c7450d9ec7aa7b --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/kata-sdk/package.json         packages/kata-sdk/
COPY packages/icons/package.json            packages/icons/
COPY packages/litellm-client/package.json   packages/litellm-client/
COPY packages/storage/package.json          packages/storage/
COPY packages/redis-iam/package.json        packages/redis-iam/
COPY packages/xyne-claw-shared/package.json packages/xyne-claw-shared/
COPY packages/brain-core/package.json packages/brain-core/
COPY apps/xyne-claw/package.json            apps/xyne-claw/

# `...` pulls in litellm-client, xyne-claw-shared, and kata-sdk automatically.
# --ignore-scripts: only manifests are present at this cacheable layer, so
# litellm-client's `prepare` build has no sources or tsconfig yet. Its explicit
# build runs after the source COPY below.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter xyne-claw...

COPY packages/kata-sdk         packages/kata-sdk
COPY packages/icons            packages/icons
COPY packages/litellm-client   packages/litellm-client
COPY packages/storage          packages/storage
COPY packages/redis-iam        packages/redis-iam
COPY packages/xyne-claw-shared packages/xyne-claw-shared
COPY packages/brain-core packages/brain-core
COPY apps/xyne-claw/tsconfig.json apps/xyne-claw/
COPY apps/xyne-claw/src           apps/xyne-claw/src
COPY apps/xyne-claw/skills        apps/xyne-claw/skills
COPY apps/xyne-claw/design-skills apps/xyne-claw/design-skills
COPY apps/xyne-claw/brand-skills  apps/xyne-claw/brand-skills
COPY apps/xyne-claw/understanding-skills apps/xyne-claw/understanding-skills
COPY apps/xyne-claw/review-skills apps/xyne-claw/review-skills
COPY apps/xyne-claw/learn-skills  apps/xyne-claw/learn-skills
COPY apps/xyne-claw/spec-skills   apps/xyne-claw/spec-skills
COPY apps/xyne-claw/scripts       apps/xyne-claw/scripts
# @xyne/storage, @xyne/redis-iam and @xyne/icons ship built output (dist/); --ignore-scripts
# skipped their prepare hooks, so build them explicitly before the typecheck.
# @xyne/icons is here for its React-free `meta` entrypoint, which
# xyne-claw-shared's react-artifact tool imports to validate icon names.
RUN pnpm --filter @xyne/litellm-client run build && \
    pnpm --filter @xyne/storage run build && \
    pnpm --filter @xyne/redis-iam run build && \
    pnpm --filter @xyne/icons run build && \
    pnpm --filter @xyne/brain-core run build && \
    pnpm --filter xyne-claw-shared run build:reader && \
    pnpm --filter xyne-claw run typecheck

# The tree the service runs from: production dependencies (tsx starts it), the built workspace
# packages and the sources tsx reads. Tests, compiler and scripts/ stay in the builder.
FROM builder AS runtime-tree
WORKDIR /repo
RUN rm -rf node_modules packages/*/node_modules apps/xyne-claw/node_modules \
    && CI=true pnpm install --frozen-lockfile --prod --ignore-scripts --filter xyne-claw... \
    && find apps packages -path '*/node_modules' -prune -o -type f -name '*.test.ts' -exec rm {} + \
    && rm -rf apps/xyne-claw/scripts packages/*/test packages/*/eslint* .npmrc patches pnpm-lock.yaml pnpm-workspace.yaml \
    && mkdir /empty

# Production image: Node, the service and nothing else (no shell, no package manager).
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533 AS runner

# Owned by root: the service only reads it, and writes under data/ and /repos.
COPY --from=runtime-tree /repo /repo
# After the copy: the base image's user would own a folder made here.
WORKDIR /repo/apps/xyne-claw
# Each folder by itself: a copy of a tree would give its parent folders to that user as well.
COPY --from=runtime-tree --chown=1001:1001 /empty/ /repos/
COPY --from=runtime-tree --chown=1001:1001 /empty/ /home/claw/
COPY --from=runtime-tree --chown=1001:1001 /empty/ /repo/apps/xyne-claw/data/

# The uid prod's securityContext also sets. `node` is on the PATH for deployments that name it.
USER 1001:1001
ENV NODE_ENV=production \
    HOME=/home/claw \
    PATH=/nodejs/bin \
    XYNE_REPO_WORKSPACE=/repos

EXPOSE 3002

# Every module loads in this image, as its own user: without settings, the service asks for them and
# exits with status 1. Its folders belong to root, except the three it writes to.
RUN ["node", "-e", "const r = require('child_process').spawnSync('node', ['--import', 'tsx/esm', 'src/main.ts'], { encoding: 'utf8', timeout: 120000 }); const out = r.stdout + r.stderr; if (r.status !== 1 || !out.includes('Refusing to boot')) { console.error(out, 'start check: exit status', r.status, r.signal); process.exit(1); } const fs = require('fs'); for (const d of ['/repo', '/repo/apps', '/repo/apps/xyne-claw', '/repo/apps/xyne-claw/src']) if (fs.statSync(d).uid !== 0) { console.error(d, 'is not owned by root'); process.exit(1); } for (const d of ['/repos', '/home/claw', '/repo/apps/xyne-claw/data']) fs.accessSync(d, fs.constants.W_OK); for (const f of fs.readdirSync('/tmp')) fs.rmSync('/tmp/' + f, { recursive: true, force: true });"]

CMD ["--import", "tsx/esm", "src/main.ts"]
