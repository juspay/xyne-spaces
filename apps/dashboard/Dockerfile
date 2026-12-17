FROM node:22.23.4-slim AS builder

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

WORKDIR /repo

# Manifests + lockfile first so the install layer caches independently of source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/shared/package.json           packages/shared/
COPY packages/spec/package.json        packages/spec/
COPY packages/transform/package.json        packages/transform/
COPY packages/icons/package.json            packages/icons/
COPY apps/dashboard/package.json            apps/dashboard/
COPY apps/backend/package.json              apps/backend/
COPY apps/backend/eslint-rules/package.json apps/backend/eslint-rules/

# dashboard + its workspace deps; backend is included for the Prisma client the
# dashboard imports (@prisma/client, generated from backend's schema below).
# --ignore-scripts: only the manifests are present at this layer, so the
# `prepare` hooks on @xyne/shared and @xyne/icons (which run tsc) would fail
# with no sources or tsconfig.json. The explicit build steps after the source
# COPY below do that work instead.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts \
      --filter xyne-spaces-dashboard... --filter xyne-spaces-backend

COPY packages/shared packages/shared
COPY packages/spec packages/spec
COPY packages/transform packages/transform
COPY packages/icons  packages/icons

# dashboard consumes both from their built dist/
RUN pnpm --filter @xyne/spec --filter @xyne/transform --filter @xyne/shared --filter @xyne/icons run build

# Prisma client (schema only — cheap layer, changes rarely)
COPY apps/backend/prisma apps/backend/prisma
RUN pnpm --filter xyne-spaces-backend exec prisma generate

# Claw transit's browser side, imported by relative path (and the citation sanitizer and
# canonical JSON it uses).
COPY packages/xyne-claw-shared/browser packages/xyne-claw-shared/browser
COPY packages/xyne-claw-shared/src/citation-sanitizer.ts packages/xyne-claw-shared/src/citation-sanitizer.ts
COPY packages/xyne-claw-shared/src/mcp/canonical-json.ts packages/xyne-claw-shared/src/mcp/canonical-json.ts
# Card-click run rule, imported by relative path from flowActionService.
COPY packages/xyne-claw-shared/src/flow/card-runs.ts packages/xyne-claw-shared/src/flow/card-runs.ts

# Copy source code LAST to maximize caching
COPY apps/dashboard apps/dashboard

# logger.ts imports the version from the repo-root package.json (../../../package.json)
COPY package.json /package.json

ENV NODE_OPTIONS="--max-old-space-size=8192"

# NOTE: `validate:raw` (typecheck + prettier format:check + eslint) is intentionally
# NOT run here. Linting/formatting are CI quality gates, not requirements to produce
# the deployable bundle, and running eslint inside the (emulated) image build is very
# slow. Type safety is still enforced — the `build` script below is `tsc --noEmit &&
# vite build`, so a type error still fails the image. Run lint/format in CI (or the
# Jenkins validation stage) against the source, not in the image build.
# RUN pnpm --filter xyne-spaces-dashboard run validate:raw

# Accept build argument for source commit
ARG SOURCE_COMMIT
ENV REACT_APP_SOURCE_COMMIT=$SOURCE_COMMIT

# Accept build argument for API URL
ARG VITE_API_URL=
ENV VITE_API_URL=${VITE_API_URL}

ARG VITE_INTERNAL_XYNE_HOSTS=
ENV VITE_INTERNAL_XYNE_HOSTS=${VITE_INTERNAL_XYNE_HOSTS}
ARG VITE_TRUSTED_ORIGINS=
ENV VITE_TRUSTED_ORIGINS=${VITE_TRUSTED_ORIGINS}
ARG VITE_APPS_PUBLIC_BASE_URL=
ENV VITE_APPS_PUBLIC_BASE_URL=${VITE_APPS_PUBLIC_BASE_URL}
ARG VITE_LEGAL_CONTACT_EMAIL=
ENV VITE_LEGAL_CONTACT_EMAIL=${VITE_LEGAL_CONTACT_EMAIL}
ARG VITE_PRIVACY_CONTACT_EMAIL=
ENV VITE_PRIVACY_CONTACT_EMAIL=${VITE_PRIVACY_CONTACT_EMAIL}

# VITE_ZERO_SERVER is deliberately NOT set here. config.ts reads it when present,
# and baking an absolute URL made it win over the serving host — a bundle on
# app.example.org opened wss://example.org/zero. Unset, the
# URL derives from whatever host serves the bundle. Local dev, sandbox and the
# test compose file still set it themselves via their own .env files.

# Mixpanel token (public client-side analytics; injected at build time)
ARG VITE_MIXPANEL_TOKEN=""
ENV VITE_MIXPANEL_TOKEN=${VITE_MIXPANEL_TOKEN}

# PostHog key (public client-side analytics; injected at build time)
ARG VITE_POSTHOG_KEY=""
ENV VITE_POSTHOG_KEY=${VITE_POSTHOG_KEY}
ARG VITE_POSTHOG_HOST=""
ENV VITE_POSTHOG_HOST=${VITE_POSTHOG_HOST}

# Default workspace ID
ENV VITE_DEFAULT_WORKSPACE_ID=6642623f-cca7-43ad-9a6b-5e49c33226b4

# Build the Vite React app with increased memory
ENV NODE_OPTIONS="--max-old-space-size=8192"
RUN pnpm --filter xyne-spaces-dashboard run build

# Create ZIP of the built assets for Electron OTA updates
# The ZIP will be served at /releases/dashboard.zip
RUN apt-get update && apt-get install -y zip && \
    mkdir -p /repo/apps/dashboard/releases && \
    cd /repo/apps/dashboard/dist && zip -r ../releases/dashboard.zip .


FROM scratch AS bundle
COPY --from=builder /repo/apps/dashboard/dist /
COPY --from=builder /repo/apps/dashboard/releases /releases

# --- nginx -------------------------------------------------------------------
# nginx.org's Debian 13 package. Only the binary, mime.types, the config and the
# two shared libraries distroless lacks (pcre2, libcrypt) leave this stage, with
# their dpkg entries so image scanners can see them.
FROM nginx:1.30.7-trixie@sha256:7fad6c0dff97965adbddf28027d934b111fc0221a554315dc274712f3fba24d3 AS nginx
RUN set -eu; \
    mkdir -p /out/var/lib/dpkg/status.d /out/etc/nginx; \
    for pkg in libcrypt1:libcrypt.so.1 libpcre2-8-0:libpcre2-8.so.0; do \
      so="${pkg#*:}"; pkg="${pkg%%:*}"; \
      p="$(ldd /usr/sbin/nginx | awk -v so="$so" '$1 == so { print $3 }')"; \
      [ -n "$p" ] || { echo "nginx does not link $so" >&2; exit 1; }; \
      d="/out$(dirname "$(readlink -f "$p")")"; mkdir -p "$d"; cp -L "$p" "$d/$so"; \
      dpkg-query -s "$pkg" > "/out/var/lib/dpkg/status.d/$pkg"; \
    done; \
    dpkg-query -s nginx > /out/var/lib/dpkg/status.d/nginx; \
    cp /etc/nginx/mime.types /out/etc/nginx/mime.types; \
    # nginx's built-in log paths, pointed at the container's output as in the nginx image.
    mkdir -p /out/var/log/nginx; \
    ln -s /dev/stderr /out/var/log/nginx/error.log; \
    ln -s /dev/stdout /out/var/log/nginx/access.log

# nginx.conf is a template with one variable, ${ENABLE_MIGRATION}. There is no
# shell at run time to substitute it, so both values are rendered here (nginx's
# own $variables are left untouched by the explicit envsubst arg) and checked:
#   nginx.conf            /migration/ returns 404 (the default)
#   nginx-migration.conf  /migration/ is proxied to http://migration
COPY apps/dashboard/nginx.conf /tmp/nginx.conf.template
COPY apps/dashboard/nginx-security-headers.conf /out/etc/nginx/security-headers.conf
RUN set -eu; \
    ENABLE_MIGRATION=false envsubst '${ENABLE_MIGRATION}' < /tmp/nginx.conf.template > /out/etc/nginx/nginx.conf; \
    ENABLE_MIGRATION=true  envsubst '${ENABLE_MIGRATION}' < /tmp/nginx.conf.template > /out/etc/nginx/nginx-migration.conf; \
    cp /out/etc/nginx/security-headers.conf /etc/nginx/; \
    nginx -t -c /out/etc/nginx/nginx.conf; \
    nginx -t -c /out/etc/nginx/nginx-migration.conf

# --- runtime -----------------------------------------------------------------
# Distroless: no shell, package manager or coreutils. Everything is root-owned
# and read-only to nginx, which writes only under /tmp (pid file, logs, temp
# paths).
FROM gcr.io/distroless/base-debian13:nonroot@sha256:90ec1ffea069bc956aefca8e868eaf22db7126950e25fc63913c07a5c518ec75 AS runner
COPY --from=nginx /out/ /
COPY --from=nginx /usr/sbin/nginx /usr/sbin/nginx

# Static assets + Electron OTA releases.
COPY --from=builder /repo/apps/dashboard/dist /usr/share/nginx/html
COPY --from=builder /repo/apps/dashboard/releases /usr/share/nginx/html/releases

# Fails the build if nginx cannot load its libraries.
RUN ["/usr/sbin/nginx", "-V"]

# The uid of the old image's "nginx" user; the image runs as any uid.
USER 101:101

EXPOSE 8080

# No entrypoint, as in the nginx image. The migration proxy is chosen by config
# file, not by environment: to turn it on, run
#   nginx -c /etc/nginx/nginx-migration.conf -g "daemon off;"
CMD ["nginx", "-g", "daemon off;"]
