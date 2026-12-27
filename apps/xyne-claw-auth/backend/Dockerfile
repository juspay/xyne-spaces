# Pinned by digest; bump the tag and the digest together.
FROM node:22.23.4-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS base
WORKDIR /repo

RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# pnpm workspace build (same pattern as apps/xyne-claw/Dockerfile): the build
# context is the repo root; workspace deps (@xyne/kata-sdk, @xyne/storage,
# xyne-claw-shared) resolve via pnpm instead of per-package npm ci.
FROM base AS builder
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@10.15.0+sha512.486ebc259d3e999a4e8691ce03b5cac4a71cbeca39372a9b762cb500cfdf0873e2cb16abe3d951b1ee2cf012503f027b98b6584e4df22524e0c7450d9ec7aa7b --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/kata-sdk/package.json           packages/kata-sdk/
COPY packages/icons/package.json              packages/icons/
COPY packages/storage/package.json            packages/storage/
COPY packages/redis-iam/package.json          packages/redis-iam/
COPY packages/shared/package.json             packages/shared/
COPY packages/spec/package.json          packages/spec/
COPY packages/transform/package.json          packages/transform/
COPY packages/crypto/package.json             packages/crypto/
COPY packages/xyne-claw-shared/package.json   packages/xyne-claw-shared/
COPY packages/brain-core/package.json          packages/brain-core/
COPY apps/xyne-claw-auth/backend/package.json apps/xyne-claw-auth/backend/

# `...` pulls the workspace deps in automatically. --ignore-scripts: only the
# manifests exist at this layer, so prepare/postinstall hooks that need sources
# would fail; the explicit steps after the source COPY do that work instead.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter xyne-claw-auth...

COPY packages/kata-sdk         packages/kata-sdk
COPY packages/icons            packages/icons
COPY packages/storage          packages/storage
COPY packages/redis-iam        packages/redis-iam
COPY packages/shared           packages/shared
COPY packages/spec        packages/spec
COPY packages/transform        packages/transform
COPY packages/crypto           packages/crypto
COPY packages/xyne-claw-shared packages/xyne-claw-shared
COPY packages/brain-core packages/brain-core
COPY apps/xyne-claw-auth/backend/prisma        apps/xyne-claw-auth/backend/prisma
COPY apps/xyne-claw-auth/backend/tsconfig.json apps/xyne-claw-auth/backend/
COPY apps/xyne-claw-auth/backend/src           apps/xyne-claw-auth/backend/src
COPY apps/xyne-claw-auth/backend/scripts       apps/xyne-claw-auth/backend/scripts
# SandboxTemplate names for the sandbox profile editor's template list (lib/sandbox-templates.ts).
COPY claw-deployments/kata-infra               claw-deployments/kata-infra

WORKDIR /repo/apps/xyne-claw-auth/backend
RUN npx prisma generate
# @xyne/storage, @xyne/redis-iam, @xyne/shared and @xyne/icons ship built output (dist/);
# --ignore-scripts skipped their prepare hooks, so build them explicitly before
# the typecheck. @xyne/icons is here for its React-free `meta` entrypoint, which
# src/routes/artifact-apps.ts and xyne-claw-shared's react-artifact tool import
# to validate icon names.
RUN pnpm --filter @xyne/storage run build
RUN pnpm --filter @xyne/brain-core run build
RUN pnpm --filter @xyne/redis-iam run build
RUN pnpm --filter @xyne/spec run build
RUN pnpm --filter @xyne/transform run build
RUN pnpm --filter @xyne/crypto run build
RUN pnpm --filter @xyne/shared run build
RUN pnpm --filter @xyne/icons run build
# The process files are read in (xyne-claw-shared/reader), bundled: production starts it without tsx.
RUN pnpm --filter xyne-claw-shared run build:reader
RUN npx tsc --noEmit
# The ACL lint (eslint-rules/acl.mjs): CI doesn't run claw-auth's lint, so the image build does.
COPY apps/xyne-claw-auth/backend/eslint.config.mjs apps/xyne-claw-auth/backend/eslint-suppressions.json ./
COPY apps/xyne-claw-auth/backend/eslint-rules ./eslint-rules
RUN npx eslint .
# Every mounted route has its guard() (src/acl/route-guards.ts); needs no database.
RUN npx tsx scripts/check-route-guards.ts
# The ACL rules can't be switched off in place: no eslint-disable naming acl/, no suppressed acl/ rule.
RUN ! grep -rnE "eslint-disable.*acl/" src && ! grep -q '"acl/' eslint-suppressions.json

# The tree the service runs from: production dependencies (tsx starts it; the Helm chart's migration
# job runs the Prisma CLI and prisma/seed.ts from this image), the built workspace packages and the
# sources tsx reads. Lint, tests, compiler and scripts/ stay in the builder, except the three
# operator scripts still needed in a cluster (`node --import tsx/esm scripts/<name>.ts`).
FROM builder AS runtime-tree
WORKDIR /repo
RUN rm -rf node_modules packages/*/node_modules apps/xyne-claw-auth/backend/node_modules \
    && CI=true pnpm install --frozen-lockfile --prod --ignore-scripts --filter xyne-claw-auth... \
    && cd apps/xyne-claw-auth/backend \
    && find scripts -mindepth 1 -maxdepth 1 ! -name g4-backfill-texts.ts ! -name g4-backfill-run-text.ts ! -name g4-redis-cleanup.ts -exec rm -rf {} + \
    && rm -rf eslint-rules eslint.config.mjs eslint-suppressions.json \
    && ./node_modules/.bin/prisma generate \
    && ./node_modules/.bin/prisma version \
    && cd /repo \
    && find apps packages -path '*/node_modules' -prune -o -type f -name '*.test.ts' -exec rm {} + \
    && rm -rf packages/*/test packages/*/eslint* .npmrc patches pnpm-lock.yaml pnpm-workspace.yaml
# @xyne/crypto takes yjs from whoever uses it; here that is @xyne/transform's copy.
RUN ln -s ../../transform/node_modules/yjs packages/crypto/node_modules/yjs

# Production image
FROM base AS runner
WORKDIR /repo/apps/xyne-claw-auth/backend

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs --create-home clawauth && \
    rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Owned by root: the service only reads it.
COPY --from=runtime-tree /repo /repo

USER clawauth

EXPOSE 3003

ENV NODE_ENV=production

# Every module loads in this image, as its own user: without settings, the service asks for them and
# exits with status 1.
RUN status=0; \
    timeout --kill-after=10 120 node --import tsx/esm src/main.ts > /tmp/load.log 2>&1 || status=$?; \
    if [ "$status" != 1 ] || ! grep -q "Missing required env" /tmp/load.log; then \
      cat /tmp/load.log; echo "start check: exit status $status"; exit 1; \
    fi; \
    rm -rf /tmp/load.log /tmp/tsx-*

CMD ["node", "--import", "tsx/esm", "src/main.ts"]
