FROM node:22.23.4-slim AS base

# Install build dependencies for native modules and OpenSSL
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    git \
    openssl \
    libssl-dev \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
FROM base AS builder
WORKDIR /repo

# tsc + prisma generate are heap-heavy on this codebase; without this the `tsc`
# build OOMs (V8 heap, exit 134) under a container's default heap. Builder only.
ENV NODE_OPTIONS="--max-old-space-size=8192"

# Manifests + lockfile first so the install layer caches independently of source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/shared/package.json           packages/shared/
COPY packages/spec/package.json        packages/spec/
COPY packages/transform/package.json        packages/transform/
COPY packages/crypto/package.json           packages/crypto/
COPY packages/storage/package.json          packages/storage/
COPY packages/cache/package.json            packages/cache/
COPY packages/brain-core/package.json       packages/brain-core/
COPY packages/redis-iam/package.json        packages/redis-iam/
COPY packages/litellm-client/package.json   packages/litellm-client/
COPY packages/orchestrator/package.json     packages/orchestrator/
COPY packages/file-extract/package.json     packages/file-extract/
COPY apps/backend/package.json              apps/backend/
COPY apps/backend/eslint-rules/package.json apps/backend/eslint-rules/

# devDependencies are required below for prisma generate and tsc.
# --ignore-scripts: only the manifests are present at this layer, so the
# `prepare` hooks on @xyne/shared and @xyne/icons (which run tsc) would fail
# with no sources or tsconfig.json. The explicit build steps after the source
# COPY below do that work instead.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter xyne-spaces-backend...

# Linux-native canvas binary; optional, tolerated if unavailable for the arch.
RUN pnpm --filter xyne-spaces-backend add -O @napi-rs/canvas-linux-arm64-gnu || true
RUN npm install -g @xyne/xyne-cli@latest || echo "xyne-cli installation failed, continuing..."

COPY packages/shared        packages/shared
COPY packages/spec     packages/spec
COPY packages/transform     packages/transform
COPY packages/crypto        packages/crypto
COPY packages/storage       packages/storage
COPY packages/cache         packages/cache
COPY packages/brain-core    packages/brain-core
COPY packages/redis-iam     packages/redis-iam
COPY packages/litellm-client packages/litellm-client
COPY packages/orchestrator  packages/orchestrator
COPY packages/file-extract  packages/file-extract
COPY apps/backend           apps/backend
COPY scripts                scripts

# backend consumes both from their built dist/
RUN pnpm --filter @xyne/spec --filter @xyne/transform --filter @xyne/crypto --filter @xyne/shared --filter @xyne/storage --filter @xyne/cache --filter @xyne/brain-core --filter @xyne/redis-iam --filter @xyne/litellm-client --filter @xyne/orchestrator --filter @xyne/file-extract run build

# Cache-busting argument to ensure db:generate always runs
ARG CACHEBUST=1
RUN pnpm --filter xyne-spaces-backend run db:generate
RUN pnpm --filter xyne-spaces-backend run db:common:generate
RUN pnpm --filter xyne-spaces-backend run build

# ---------------------------------------------------------------------------
# PROD-SLIM via `pnpm deploy` -> /app
# ---------------------------------------------------------------------------
# This is what removes the dev-tree CVEs. An in-place `pnpm prune/install --prod`
# does NOT work: pnpm's isolated linker leaves dev packages in node_modules/.pnpm,
# so the CVEs (semantic-release -> npm -> tar/pacote/sigstore/brace-expansion/
# http-cache-semantics, plus eslint/prettier/test tooling) and the image size both
# persist. `pnpm deploy` instead builds a FRESH, flat, prod-only node_modules with
# none of that. @prisma/client and tsx are prod deps and are kept.
#
# Two Prisma clients must be re-attached, because deploy reinstalls node_modules
# and skips the gitignored generated output:
#   - main schema   -> default output node_modules/.prisma/client; copied into the
#                      deploy's flat node_modules/.prisma (@prisma/client reads it)
#   - common schema -> custom output prisma-common/generated/client (source tree);
#                      copied back (deploy drops gitignored dirs)
# The root's @y-sweet/client patch is dashboard-only, so it is unused here; allowed for this deploy only.
RUN pnpm --filter xyne-spaces-backend --prod --legacy deploy --config.allow-unused-patches=true /app && \
    cp -r "$(find node_modules/.pnpm -path '*@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma' -type d | head -1)" /app/node_modules/.prisma && \
    cp -r apps/backend/prisma-common/generated /app/prisma-common/generated

# Static ffmpeg (no shared libraries, no shell needed) for the recording stitch worker:
# ENABLE_STITCH_WORKER runs `ffmpeg -c copy` to join a recording's HLS pieces into an MP4
# (utils/ffmpeg.ts, spawned directly, no shell). Pinned by digest.
FROM mwader/static-ffmpeg:7.1.1@sha256:11a44711684c0b9f754c047dcd64235b8b52deab251bd0e0a86f22faa160749c AS ffmpeg

# ---------------------------------------------------------------------------
# Production image
# ---------------------------------------------------------------------------
# Distroless runtime (chat-only hardening). Attack-surface reduction: no shell,
# no package manager, no apt, no coreutils/curl/wget — so an RCE can't spawn
# bash, dump env via `env | grep`, curl the metadata server, or run psql, the
# way the Oct-2026 incident's command-executor did. Also drops libreoffice
# (Office-doc PREVIEW + Office->PDF->OCR INGESTION — PPTX degrades to native
# text, docx/xlsx conversion fails; upload + DOWNLOAD of originals and plain
# chat are unaffected). The builder stage above stays a full Node image; only
# this final runtime stage is distroless.
#
# NOTE (debugging): distroless has no shell, so `kubectl exec … -- sh` won't
# work. For a one-off debug session swap this tag to :debug-nonroot (adds a
# busybox shell) and rebuild — never ship :debug to prod.
#
# Includes by default: Node 22 runtime, glibc, libssl3t64 (Prisma targets
# debian-openssl-3.0.x, ABI-compatible with openssl 3.5), CA certs, /tmp, and a
# built-in `nonroot` user (UID 65532). Entrypoint is `node`.
# Debian 13 distroless: ships openssl 3.5.10 and glibc 2.41-12+deb13u6, so no
# hand-patched libssl overlay is needed. Pinned by digest.
#
# Pinning by digest freezes the OS package set, so this pin goes STALE as Debian
# publishes security updates — the previous digest (10747a13) sat on openssl
# 3.5.7-1~deb13u3 / glibc +deb13u4 and carried 5 HIGH OS CVEs (CVE-2026-107494,
# -124709 libssl3t64; -136270 libc6; -85091 zlib1g; -124851 libzstd1), all of
# which already had Debian fixes. Re-resolve this digest against
# `gcr.io/distroless/nodejs22-debian13:nonroot` whenever a scan flags OS
# packages; it is a one-line change and only the final stage rebuilds.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533 AS runner
WORKDIR /app

# The prod-slim `pnpm deploy` tree from the builder: a flat, prod-only
# node_modules + dist + both Prisma clients — no dev tree, no .pnpm store.
# Owned by the distroless nonroot uid/gid (65532) so the process owns what it reads.
COPY --from=builder --chown=65532:65532 /app /app

# logger.ts reads the version from the repo-root package.json; with the app root
# at /app, its ../../../package.json resolves to /package.json.
COPY --chown=65532:65532 package.json /package.json

# The one binary added to distroless: ffmpeg for the stitch worker (see the ffmpeg stage).
COPY --from=ffmpeg --chmod=0555 /ffmpeg /usr/local/bin/ffmpeg

USER nonroot

EXPOSE 3001

ENV NODE_ENV=production

# Entrypoint is `node`, so this becomes: node --import tsx dist/index.js.
# `tsc && tsc-alias --resolve-full-paths` makes OUR code plain-node-ready, but a
# few deps (e.g. @juspay-jaf/jaf) ship ESM with extensionless imports that bare
# node ESM rejects; tsx is kept purely as the loader that resolves them. tsx is
# a runtime dependency so it survives the --prod prune above; the heavy dev tree
# (semantic-release/npm, eslint, test tooling) does not — that's the CVE win.
CMD ["--import", "tsx", "dist/index.js"]
