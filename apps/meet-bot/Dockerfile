# syntax=docker/dockerfile:1
# The Meet bot's controller (apps/meet-bot): sign-in and the course of each meeting. It has no browser:
# Chrome is in apps/meet-bot-runner's image. Build from the repo root.
# Distroless runtime: no shell or package manager, non-root, pinned by digest.
ARG BUILD_IMAGE=docker.io/library/node:22.23.4-trixie-slim@sha256:2117f713a417f3aff682ac8f5bc2ebbdf1beed51f36e67ab1e0fd3866b6d2d8f
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

FROM ${BUILD_IMAGE} AS builder
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY apps/meet-bot/package.json apps/meet-bot/
# A test checks that both sides of the browser use the same Playwright.
COPY apps/meet-bot-runner/package.json apps/meet-bot-runner/
# Drop the root workspace package's deps (release tooling etc.); the lockfile stays frozen for everything else.
RUN awk 'BEGIN{skip=0} /^importers:/{imp=1} imp&&/^  \.:/{print "  .: {}"; skip=1; next} skip&&/^  [^ ]/{skip=0} skip&&/^[^ ]/{skip=0} !skip{print}' pnpm-lock.yaml > /tmp/lock \
    && mv /tmp/lock pnpm-lock.yaml \
    && node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('package.json'));delete j.dependencies;delete j.devDependencies;delete j.optionalDependencies;delete j.scripts;fs.writeFileSync('package.json',JSON.stringify(j,null,2))"
RUN pnpm install --frozen-lockfile --ignore-scripts --filter meet-bot
COPY apps/meet-bot apps/meet-bot
RUN pnpm --filter meet-bot run typecheck && pnpm --filter meet-bot run test && pnpm --filter meet-bot run build
# Reinstall with production deps only.
RUN rm -rf node_modules apps/meet-bot/node_modules \
    && pnpm install --frozen-lockfile --prod --ignore-scripts --filter meet-bot

FROM ${RUNTIME_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /repo/apps/meet-bot
# Root-owned; pnpm symlinks are relative, so the /repo layout is kept.
COPY --from=builder --chown=0:0 /repo/node_modules               /repo/node_modules
COPY --from=builder --chown=0:0 /repo/apps/meet-bot/package.json ./package.json
COPY --from=builder --chown=0:0 /repo/apps/meet-bot/node_modules ./node_modules
COPY --from=builder --chown=0:0 /repo/apps/meet-bot/dist         ./dist
USER 65532:65532
EXPOSE 3010
# ENTRYPOINT is /nodejs/bin/node.
CMD ["dist/main.js"]
