# Multi-stage build for dashboard-external.
# Serves the public call-join flow (ExternalLobbyPage) without mTLS.
# Imports dashboard/src via Vite alias — no component copies required.

# Stage 1: Build dashboard-external inside the workspace.
# The separate shared-builder stage is gone: one workspace install resolves
# @xyne/shared through its workspace:* link.
FROM node:22.23.4-slim AS builder

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

WORKDIR /repo

# Manifests + lockfile first so the install layer caches independently of source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/shared/package.json            packages/shared/
COPY packages/spec/package.json         packages/spec/
COPY packages/transform/package.json         packages/transform/
COPY packages/icons/package.json             packages/icons/
COPY apps/dashboard/package.json             apps/dashboard/
COPY apps/dashboard-external/package.json    apps/dashboard-external/

# dashboard is installed alongside so the resolveFromDashboardExternal Vite
# plugin can fall back to its dependency tree for bare imports from dashboard/src.
# --ignore-scripts: only the manifests are present at this layer, so the
# `prepare` hooks on @xyne/shared and @xyne/icons (which run tsc) would fail
# with no sources or tsconfig.json. The explicit build steps after the source
# COPY below do that work instead.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts \
      --filter xyne-spaces-dashboard-external... --filter xyne-spaces-dashboard...

COPY packages/shared packages/shared
COPY packages/spec packages/spec
COPY packages/transform packages/transform
RUN pnpm --filter @xyne/spec --filter @xyne/transform --filter @xyne/shared run build

# dashboard/src imports @xyne/icons (workspace dep of dashboard), consumed from dist/
COPY packages/icons packages/icons
RUN pnpm --filter @xyne/icons run build

# dashboard/src is aliased as @/ in vite.config.ts
COPY apps/dashboard/src apps/dashboard/src
COPY apps/dashboard/postcss.config.js apps/dashboard/postcss.config.js

# Claw transit's browser side, imported by relative path from dashboard/src (and the citation
# sanitizer and canonical JSON it uses).
COPY packages/xyne-claw-shared/browser packages/xyne-claw-shared/browser
COPY packages/xyne-claw-shared/src/citation-sanitizer.ts packages/xyne-claw-shared/src/citation-sanitizer.ts
COPY packages/xyne-claw-shared/src/mcp/canonical-json.ts packages/xyne-claw-shared/src/mcp/canonical-json.ts
# Card-click run rule, imported by relative path from flowActionService.
COPY packages/xyne-claw-shared/src/flow/card-runs.ts packages/xyne-claw-shared/src/flow/card-runs.ts

# Copy remaining source LAST to maximise layer caching
COPY apps/dashboard-external apps/dashboard-external

# Root package.json (some transitive deps resolve ../../../package.json)
COPY package.json /package.json

ARG SOURCE_COMMIT
ENV REACT_APP_SOURCE_COMMIT=$SOURCE_COMMIT

# Target deployment — pass at build time with --build-arg (no built-in defaults)
ARG API_BASE_URL=
ARG CALL_INVITE_BASE_URL=
ARG INTERNAL_DASHBOARD_BASE_URL=
ENV VITE_API_BASE_URL=$API_BASE_URL
ENV VITE_CALL_INVITE_BASE_URL=$CALL_INVITE_BASE_URL
ENV VITE_INTERNAL_DASHBOARD_BASE_URL=$INTERNAL_DASHBOARD_BASE_URL

ENV NODE_OPTIONS="--max-old-space-size=4096"
RUN pnpm --filter xyne-spaces-dashboard-external run build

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

# Minimal SPA-only nginx config (no bundle-branch proxy, no migration service).
# Checked here, where there is a shell to run the check in.
COPY apps/dashboard-external/nginx.conf /out/etc/nginx/nginx.conf
COPY apps/dashboard/nginx-security-headers.conf /out/etc/nginx/security-headers.conf
RUN cp /out/etc/nginx/security-headers.conf /etc/nginx/ \
    && nginx -t -c /out/etc/nginx/nginx.conf

# --- runtime -----------------------------------------------------------------
# Deployed without Istio mTLS for public access.
# Distroless: no shell, package manager or coreutils. Everything is root-owned
# and read-only to nginx, which writes only under /tmp (pid file, logs, temp
# paths).
FROM gcr.io/distroless/base-debian13:nonroot@sha256:90ec1ffea069bc956aefca8e868eaf22db7126950e25fc63913c07a5c518ec75 AS runner
COPY --from=nginx /out/ /
COPY --from=nginx /usr/sbin/nginx /usr/sbin/nginx

COPY --from=builder /repo/apps/dashboard-external/dist /usr/share/nginx/html/external
COPY apps/dashboard/public/sounds /usr/share/nginx/html/external/sounds
COPY apps/dashboard/public/images /usr/share/nginx/html/external/images

# Fails the build if nginx cannot load its libraries.
RUN ["/usr/sbin/nginx", "-V"]

# Matches the chart's runAsUser.
USER 1001:1001

EXPOSE 8080

# No entrypoint, as in the nginx image, so a deployment that sets its own
# arguments ("nginx", "-g", "daemon off;") keeps working.
CMD ["nginx", "-g", "daemon off;"]
