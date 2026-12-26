# Pinned by digest; bump the tag and the digest together.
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
    pnpm --filter xyne-claw run typecheck

# The tree the service runs from: production dependencies (tsx starts it), the built workspace
# packages and the sources tsx reads. Tests, compiler and scripts/ stay in the builder.
FROM builder AS runtime-tree
WORKDIR /repo
RUN rm -rf node_modules packages/*/node_modules apps/xyne-claw/node_modules \
    && CI=true pnpm install --frozen-lockfile --prod --ignore-scripts --filter xyne-claw... \
    && find apps packages -path '*/node_modules' -prune -o -type f -name '*.test.ts' -exec rm {} + \
    && rm -rf apps/xyne-claw/scripts packages/*/test packages/*/eslint* .npmrc patches pnpm-lock.yaml pnpm-workspace.yaml

# Production image
FROM base AS runner
WORKDIR /repo/apps/xyne-claw

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs --create-home claw && \
    rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Owned by root: the service only reads it, and writes under data/ and /repos.
COPY --from=runtime-tree /repo /repo

RUN mkdir -p data /repos && chown claw:nodejs data /repos

COPY --chmod=0755 apps/xyne-claw/infra/kata/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Non-root by default (uid 1001, the uid prod's securityContext also sets). A pod
# that still forces runAsUser 0 gets dropped to `claw` by the entrypoint.
USER claw

EXPOSE 3002

ENV NODE_ENV=production
ENV XYNE_REPO_WORKSPACE=/repos

# Every module loads in this image, as its own user: without settings, the service asks for them and
# exits with status 1.
RUN status=0; \
    timeout --kill-after=10 120 docker-entrypoint.sh node --import tsx/esm src/main.ts > /tmp/load.log 2>&1 || status=$?; \
    if [ "$status" != 1 ] || ! grep -q "Refusing to boot" /tmp/load.log; then \
      cat /tmp/load.log; echo "start check: exit status $status"; exit 1; \
    fi; \
    rm -rf /tmp/load.log /tmp/tsx-*

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--import", "tsx/esm", "src/main.ts"]
