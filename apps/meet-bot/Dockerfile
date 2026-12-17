# Xyne Automatic notetaker bot: a real (headed) browser on a virtual screen.
# Build from the repo root:  docker build -f apps/meet-bot/Dockerfile .
FROM mirror.gcr.io/library/node:22.22.3-slim AS base

# Retry flaky package downloads instead of failing the build.
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries

# Xvfb gives Chrome a screen (Meet refuses headless Chrome). PulseAudio gives it an
# audio output device; without one, WebRTC never decodes the meeting's audio.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg xvfb xauth pulseaudio dbus-x11 \
      fonts-liberation fonts-noto-core fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

# Google Chrome on amd64. Google ships no Linux arm64 Chrome (Apple-silicon Macs
# build arm64 images), so arm64 uses Debian's Chromium.
ARG TARGETARCH
RUN if [ "$TARGETARCH" = "amd64" ]; then \
      curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
      && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
         > /etc/apt/sources.list.d/google-chrome.list \
      && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
      && ln -s /usr/bin/google-chrome-stable /usr/local/bin/meet-bot-chrome-real; \
    else \
      apt-get update && apt-get install -y --no-install-recommends chromium \
      && ln -s /usr/bin/chromium /usr/local/bin/meet-bot-chrome-real; \
    fi \
    && rm -rf /var/lib/apt/lists/*

# The netlink shim Chrome needs under gVisor (chrome/netlink_groups_shim.c). Built on the
# same base as the runner, so it links against the same glibc.
FROM base AS shim
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY apps/meet-bot/chrome/netlink_groups_shim.c /src/
RUN gcc -O2 -Wall -Werror -shared -fPIC -o /src/netlink_groups_shim.so /src/netlink_groups_shim.c -ldl

FROM base AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# The lockfile references patches/ (pnpm patchedDependencies); a frozen install reads them.
COPY patches ./patches
COPY apps/meet-bot/package.json apps/meet-bot/
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter meet-bot...
COPY apps/meet-bot/tsconfig.json apps/meet-bot/vitest.config.ts apps/meet-bot/
COPY apps/meet-bot/src apps/meet-bot/src
COPY apps/meet-bot/test apps/meet-bot/test
RUN pnpm --filter meet-bot run typecheck && pnpm --filter meet-bot run test

FROM base AS runner
RUN groupadd --system --gid 1001 bot && useradd --system --uid 1001 --gid bot --create-home bot
COPY --from=builder --chown=bot:bot /repo /repo
COPY apps/meet-bot/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# meet-bot-chrome starts the real Chrome with the netlink shim preloaded.
COPY --from=shim /src/netlink_groups_shim.so /usr/local/lib/meet-bot/netlink_groups_shim.so
COPY apps/meet-bot/chrome/meet-bot-chrome.sh /usr/local/bin/meet-bot-chrome
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/meet-bot-chrome \
    && chmod 644 /usr/local/lib/meet-bot/netlink_groups_shim.so
WORKDIR /repo/apps/meet-bot
USER bot

ENV NODE_ENV=production \
    PORT=3010 \
    DISPLAY=:99 \
    CHROME_PATH=/usr/local/bin/meet-bot-chrome
# Configure with env (see .env.example): MEET_BOT_API_KEY, BACKEND_URL, SSO_EMAIL,
# SSO_GOOGLE_ENTITY_ID, SSO_GOOGLE_ACS_URL, SSO_SIGN_IN_URL, and the signing key and
# certificate as mounted secrets (SSO_PRIVATE_KEY_FILE / SSO_CERTIFICATE_FILE).
# Nothing is kept on disk. Each meeting is one Chrome: ~1 GB memory, shm >= 1 GB.
EXPOSE 3010
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--import", "tsx/esm", "src/main.ts"]
