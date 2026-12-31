# syntax=docker/dockerfile:1
# Chrome for one Google Meet (apps/meet-bot-runner): a headed browser on a virtual screen, and no secrets.
# Build from the repo root.
ARG NODE_IMAGE=mirror.gcr.io/library/node:22.22.3-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752

# Chrome, by version and checksum. To update it, take both from
# https://dl.google.com/linux/chrome/deb/dists/stable/main/binary-amd64/Packages
FROM scratch AS chrome-deb
ADD --checksum=sha256:41145cd1d7b45a1e6138cb5dd57af3ceadd500693c011638c9befc8be8cede84 \
    https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_159.0.8154.112-1_amd64.deb /chrome.deb

# Xvfb gives Chrome a screen (Meet refuses headless Chrome). PulseAudio gives it an audio output;
# without one, WebRTC never decodes the audio it gets.
FROM ${NODE_IMAGE} AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates xvfb xauth pulseaudio pulseaudio-utils dbus-x11 \
      fonts-liberation fonts-noto-core fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

FROM base AS chrome-amd64
RUN --mount=type=bind,from=chrome-deb,source=/chrome.deb,target=/tmp/chrome.deb \
    apt-get update && apt-get install -y --no-install-recommends /tmp/chrome.deb \
    && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/google-chrome* /etc/cron.daily/google-chrome \
    && ln -s /usr/bin/google-chrome-stable /usr/local/bin/meet-bot-chrome-real

# Google ships no Linux arm64 Chrome (Apple-silicon Macs build arm64 images): Debian's Chromium, for local use.
FROM base AS chrome-arm64
RUN apt-get update && apt-get install -y --no-install-recommends chromium \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/chromium /usr/local/bin/meet-bot-chrome-real

# The netlink shim Chrome needs under gVisor (chrome/netlink_groups_shim.c), against the same glibc.
FROM ${NODE_IMAGE} AS shim
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY apps/meet-bot-runner/chrome/netlink_groups_shim.c /src/
RUN gcc -O2 -Wall -Werror -shared -fPIC -o /src/netlink_groups_shim.so /src/netlink_groups_shim.c -ldl

FROM ${NODE_IMAGE} AS builder
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY apps/meet-bot-runner/package.json apps/meet-bot-runner/
# Drop the root workspace package's deps (release tooling etc.); the lockfile stays frozen for everything else.
RUN awk 'BEGIN{skip=0} /^importers:/{imp=1} imp&&/^  \.:/{print "  .: {}"; skip=1; next} skip&&/^  [^ ]/{skip=0} skip&&/^[^ ]/{skip=0} !skip{print}' pnpm-lock.yaml > /tmp/lock \
    && mv /tmp/lock pnpm-lock.yaml \
    && node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('package.json'));delete j.dependencies;delete j.devDependencies;delete j.optionalDependencies;delete j.scripts;fs.writeFileSync('package.json',JSON.stringify(j,null,2))"
RUN pnpm install --frozen-lockfile --ignore-scripts --filter meet-bot-runner
COPY apps/meet-bot-runner apps/meet-bot-runner
RUN pnpm --filter meet-bot-runner run typecheck && pnpm --filter meet-bot-runner run test && pnpm --filter meet-bot-runner run build
RUN rm -rf node_modules apps/meet-bot-runner/node_modules \
    && pnpm install --frozen-lockfile --prod --ignore-scripts --filter meet-bot-runner

FROM chrome-${TARGETARCH} AS runtime
RUN groupadd --system --gid 1001 bot && useradd --system --uid 1001 --gid bot --create-home bot
WORKDIR /repo/apps/meet-bot-runner
# Root-owned: the page Chrome loads can't change what runs here.
COPY --from=builder --chown=0:0 /repo/node_modules                      /repo/node_modules
COPY --from=builder --chown=0:0 /repo/apps/meet-bot-runner/package.json ./package.json
COPY --from=builder --chown=0:0 /repo/apps/meet-bot-runner/node_modules ./node_modules
COPY --from=builder --chown=0:0 /repo/apps/meet-bot-runner/dist         ./dist
COPY --chmod=755 apps/meet-bot-runner/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --chmod=755 apps/meet-bot-runner/chrome/meet-bot-chrome.sh /usr/local/bin/meet-bot-chrome
COPY --from=shim --chmod=644 /src/netlink_groups_shim.so /usr/local/lib/meet-bot/netlink_groups_shim.so
USER 1001:1001
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    DISPLAY=:99 \
    CHROME_PATH=/usr/local/bin/meet-bot-chrome
EXPOSE 3011 3012
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/main.js"]
