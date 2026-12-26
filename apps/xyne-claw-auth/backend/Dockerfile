FROM node:22.23.4-slim AS base
WORKDIR /repo

RUN apt-get update && apt-get install -y \
    openssl \
    ca-certificates \
    python3 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# pnpm workspace build (same pattern as apps/xyne-claw/Dockerfile): the build
# context is the repo root; workspace deps (@xyne/kata-sdk, @xyne/storage,
# xyne-claw-shared) resolve via pnpm instead of per-package npm ci.
FROM base AS builder
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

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

# Production image
FROM base AS runner
WORKDIR /repo/apps/xyne-claw-auth/backend

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs --create-home clawauth

COPY --from=builder --chown=clawauth:nodejs /repo /repo

USER clawauth

EXPOSE 3003

ENV NODE_ENV=production

CMD ["node", "--import", "tsx/esm", "src/main.ts"]
