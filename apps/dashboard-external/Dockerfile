# Multi-stage build for dashboard-external.
# Serves the public call-join flow (ExternalLobbyPage) without mTLS.
# Imports dashboard/src via Vite alias — no component copies required.

# Both base images are pinned by digest: update tag and digest together, in a reviewed change.

# Stage 1: Build dashboard-external inside the workspace.
# The separate shared-builder stage is gone: one workspace install resolves
# @xyne/shared through its workspace:* link.
FROM node:22.23.4-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS builder

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

WORKDIR /repo

# Manifests + lockfile first so the install layer caches independently of source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY packages/shared/package.json            packages/shared/
COPY packages/spec/package.json         packages/spec/
COPY packages/transform/package.json         packages/transform/
COPY packages/crypto/package.json            packages/crypto/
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
COPY packages/crypto    packages/crypto
RUN pnpm --filter @xyne/spec --filter @xyne/transform --filter @xyne/crypto --filter @xyne/shared run build

# dashboard/src imports @xyne/icons (workspace dep of dashboard), consumed from dist/
COPY packages/icons packages/icons
RUN pnpm --filter @xyne/icons run build

# dashboard/src is aliased as @/ in vite.config.ts
COPY apps/dashboard/src apps/dashboard/src
COPY apps/dashboard/postcss.config.js apps/dashboard/postcss.config.js

# Claw transit's browser side, imported by relative path from dashboard/src (and the citation
# sanitizer, canonical JSON, task command names, text markers and lists of stored texts it uses).
COPY packages/xyne-claw-shared/browser packages/xyne-claw-shared/browser
COPY packages/xyne-claw-shared/src/citation-sanitizer.ts packages/xyne-claw-shared/src/citation-sanitizer.ts
COPY packages/xyne-claw-shared/src/mcp/canonical-json.ts packages/xyne-claw-shared/src/mcp/canonical-json.ts
COPY packages/xyne-claw-shared/src/mcp/connector-address.ts packages/xyne-claw-shared/src/mcp/connector-address.ts
COPY packages/xyne-claw-shared/src/task-command-names.ts packages/xyne-claw-shared/src/task-command-names.ts
COPY packages/xyne-claw-shared/src/text-refs.ts packages/xyne-claw-shared/src/text-refs.ts
COPY packages/xyne-claw-shared/src/agent-config-texts.ts packages/xyne-claw-shared/src/agent-config-texts.ts
COPY packages/xyne-claw-shared/src/built-in-agents.ts packages/xyne-claw-shared/src/built-in-agents.ts
COPY packages/xyne-claw-shared/src/agent-reminders.ts packages/xyne-claw-shared/src/agent-reminders.ts
COPY packages/xyne-claw-shared/src/stored-texts.ts packages/xyne-claw-shared/src/stored-texts.ts
# Card-click run rule and scheduled job approval, imported by relative path from flowActionService
# and FlowRenderer.
COPY packages/xyne-claw-shared/src/flow/card-runs.ts packages/xyne-claw-shared/src/flow/card-runs.ts
COPY packages/xyne-claw-shared/src/flow/job-approval.ts packages/xyne-claw-shared/src/flow/job-approval.ts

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

# Stage 3: nginx — deployed without Istio mTLS for public access
FROM nginx:1.30.7-alpine-slim@sha256:8c950211a641ec5b23f265450517001f6bcca533666120ebe36cb4cff3d00a55 AS runner

RUN addgroup --system --gid 1001 frontend && \
    adduser --system --uid 1001 frontend

# Minimal SPA-only nginx config (no bundle-branch proxy, no migration service)
COPY --chown=frontend:frontend apps/dashboard-external/nginx.conf /etc/nginx/nginx.conf
COPY --chown=frontend:frontend apps/dashboard/nginx-security-headers.conf /etc/nginx/security-headers.conf

COPY --from=builder --chown=frontend:frontend /repo/apps/dashboard-external/dist /usr/share/nginx/html/external
COPY --chown=frontend:frontend apps/dashboard/public/sounds /usr/share/nginx/html/external/sounds
COPY --chown=frontend:frontend apps/dashboard/public/images /usr/share/nginx/html/external/images

RUN chown -R frontend:frontend /var/cache/nginx && \
    chown -R frontend:frontend /var/log/nginx && \
    chown -R frontend:frontend /etc/nginx/conf.d && \
    touch /var/run/nginx.pid && \
    chown frontend:frontend /var/run/nginx.pid

# Last step that needs a shell: nginx doesn't, so drop it and the package manager.
RUN rm -rf /sbin/apk /docker-entrypoint.sh /docker-entrypoint.d /bin/busybox

USER frontend

EXPOSE 8080

ENTRYPOINT ["/usr/sbin/nginx", "-e", "stderr", "-g", "daemon off;"]
