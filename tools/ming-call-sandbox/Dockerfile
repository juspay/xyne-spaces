# A throwaway desktop for the Ming call bot: a virtual screen (Xvfb), a window
# manager, Chromium, a virtual sound card (PulseAudio) and noVNC so you can
# watch the screen from your own browser.
FROM mirror.gcr.io/library/node:22-bookworm

# deb.debian.org can be very slow (we saw ~200 kB/s); the AWS CDN mirror was ~20x faster.
RUN sed -i 's#deb.debian.org#cdn-aws.deb.debian.org#g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
      chromium xvfb fluxbox x11vnc novnc websockify \
      pulseaudio pulseaudio-utils xdotool procps x11-utils socat \
      fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /agent
COPY agent/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY agent/ ./
COPY entrypoint.sh /entrypoint.sh
# No wallpaper: otherwise fluxbox pops up an xmessage about it, which would show in the screen share.
RUN mkdir -p /home/node/.fluxbox && echo 'background: none' > /home/node/.fluxbox/overlay \
    && echo 'session.styleOverlay: ~/.fluxbox/overlay' > /home/node/.fluxbox/init
RUN chmod +x /entrypoint.sh && mkdir -p /home/node/profile && chown -R node:node /home/node /agent

USER node
ENV DISPLAY=:99 \
    XDG_RUNTIME_DIR=/tmp/runtime-node \
    SCREEN_W=1440 SCREEN_H=900
ENTRYPOINT ["/entrypoint.sh"]
