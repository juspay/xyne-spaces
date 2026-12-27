# syntax=docker/dockerfile:1.4@sha256:9ba7531bd80fb0a858632727cf7a112fbfd19b17e94c4e84ced81e24ef1a0dbc
# Pinned by digest; bump the tag and the digest together.
FROM node:22.24.0-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ARG user=nixuser
ARG group=xyne
ARG NIX_VERSION=2.18.9
ARG NIX_INSTALL_SHA256=5e8874969d14f768f39e2a09e8e88a7ff8ec22bdc40f127e7f57f4845ffabaf1
# nixpkgs-unstable, 2026-12-26.
ARG NIXPKGS_REV=c6886d43ba48ee635b6fdd0959ce725b4d72efd2
ARG NIXPKGS_NAR_HASH=sha256-3JbMOm22c9+edqJPdHHyrNy2zn7h1H2W5NJuYBT8C/M=

ENV DEBIAN_FRONTEND=noninteractive

USER root
WORKDIR /

RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      openssh-client \
      chromium \
      chromium-driver \
      netcat-openbsd \
      python3 \
      python3-numpy \
      python3-pil \
      locales \
      xz-utils \
      unzip \
 && sed -i '/^# en_US.UTF-8 UTF-8/s/^# //' /etc/locale.gen \
 && locale-gen \
 && rm -rf /var/lib/apt/lists/*

ENV LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

RUN userdel --remove node 2>/dev/null || true \
 && groupadd --gid 1000 ${group} \
 && useradd  --uid 1000 --gid ${group} --create-home --home-dir /home/${user} --shell /bin/bash ${user} \
 && mkdir -m 0755 /nix \
 && chown ${user}:${group} /nix \
 && mkdir -p /home/${user}/.ssh \
 && chown -R ${user}:${group} /home/${user} \
 && chmod 700 /home/${user}/.ssh

USER ${user}
ENV HOME=/home/${user}
WORKDIR /home/${user}

RUN curl -fL https://releases.nixos.org/nix/nix-${NIX_VERSION}/install -o /tmp/nix.install.sh \
 && echo "${NIX_INSTALL_SHA256}  /tmp/nix.install.sh" | sha256sum -c - \
 && bash /tmp/nix.install.sh --no-daemon --no-channel-add \
 && rm /tmp/nix.install.sh

ENV NIX_LINK=/home/${user}/.nix-profile
# <nixpkgs> is the pinned revision below, kept in the store; no channel.
ENV NIX_PATH=nixpkgs=/home/${user}/.nixpkgs
ENV PATH=/home/${user}/.nix-profile/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN mkdir -p /home/${user}/.config/nix && cat > /home/${user}/.config/nix/nix.conf <<EOF
experimental-features = nix-command flakes
sandbox = false
max-jobs = auto
http-connections = 256
http2 = true
substituters = https://cache.nixos.org
trusted-public-keys = cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=
fallback = true
EOF

RUN . /home/${user}/.nix-profile/etc/profile.d/nix.sh \
 && nix profile install --impure "github:NixOS/nixpkgs/${NIXPKGS_REV}?narHash=${NIXPKGS_NAR_HASH}#just" \
 && nix-store --add-root /home/${user}/.nixpkgs --realise \
      "$(nix eval --raw --impure --expr "(builtins.getFlake \"github:NixOS/nixpkgs/${NIXPKGS_REV}?narHash=${NIXPKGS_NAR_HASH}\").outPath")"

USER root
RUN mkdir -p /home/${user}/workspace \
 && chown -R ${user}:${group} /home/${user}/workspace \
 && ln -sfn /home/${user}/workspace /workspace

# The workspace server. Owned by root: nothing in the sandbox changes it.
WORKDIR /app
COPY package*.json tsconfig.json /app/
RUN npm ci --ignore-scripts --no-audit --no-fund --cache /tmp/root-npm-cache \
 && rm -rf /tmp/root-npm-cache
COPY src /app/src

# Playwright and the Playwright MCP server from node-tools/package-lock.json, linked where a global
# install puts them.
USER root
ENV NODE_PATH=/usr/local/lib/node_modules
ENV PLAYWRIGHT_BROWSERS_PATH=/usr/local/lib/playwright-browsers
COPY node-tools/package.json node-tools/package-lock.json /opt/node-tools/
RUN cd /opt/node-tools \
 && npm ci --ignore-scripts --no-audit --no-fund --cache /tmp/root-npm-cache \
 && rm -rf /tmp/root-npm-cache \
 && mkdir -p ${NODE_PATH}/@playwright ${PLAYWRIGHT_BROWSERS_PATH} \
 && ln -s /opt/node-tools/node_modules/playwright ${NODE_PATH}/playwright \
 && ln -s /opt/node-tools/node_modules/@playwright/mcp ${NODE_PATH}/@playwright/mcp \
 && ln -s /opt/node-tools/node_modules/.bin/playwright /usr/local/bin/playwright \
 && ln -s /opt/node-tools/node_modules/.bin/playwright-mcp /usr/local/bin/playwright-mcp

# The browser and ffmpeg this Playwright version asks for (playwright-core/browsers.json below
# it), checked by hash; the dry run then fails the build if Playwright looks for others. The file in .links names this
# Playwright as their user, as its own install does: `playwright install` of another version then leaves them in place.
ARG TARGETARCH
RUN fetch() { \
      curl -fsSL "$1" -o /tmp/browser.zip \
      && echo "$2  /tmp/browser.zip" | sha256sum -c - \
      && mkdir -p "${PLAYWRIGHT_BROWSERS_PATH}/$3" \
      && unzip -q /tmp/browser.zip -d "${PLAYWRIGHT_BROWSERS_PATH}/$3" \
      && touch "${PLAYWRIGHT_BROWSERS_PATH}/$3/INSTALLATION_COMPLETE" \
      && rm /tmp/browser.zip; } \
 && cdn=https://cdn.playwright.dev \
 && case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) fetch "$cdn/builds/cft/161.0.8219.4/linux64/chrome-headless-shell-linux64.zip" 5a72bbd73f9031eaca95a604d8e0c2a88286bf35109f2036928ca28c0152a430 chromium_headless_shell-1260 \
        && fetch "$cdn/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-linux.zip" ee986434d158f74fb5d9c5ff1092026ceedb63f324fe90b5be89460926b7b679 ffmpeg-1013 ;; \
      arm64) fetch "$cdn/builds/cft/161.0.8219.4/linux-arm64/chrome-headless-shell-linux-arm64.zip" 92677b97e77ff53aea4b4711b03521179adb880d199b90ba0b838e17273ec5e9 chromium_headless_shell-1260 \
        && fetch "$cdn/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-linux-arm64.zip" 457360e803a7d8d5f8f7f5ecf562b2d338f6b4f7f86339d0c31938a451e8878b ffmpeg-1013 ;; \
      *) exit 1 ;; \
    esac \
 && playwright install --dry-run chromium-headless-shell | sed -n 's/^ *Install location: *//p' > /tmp/wanted \
 && test -s /tmp/wanted && while read -r dir; do test -f "$dir/INSTALLATION_COMPLETE" || exit 1; done < /tmp/wanted \
 && rm /tmp/wanted \
 && core=/opt/node-tools/node_modules/playwright/node_modules/playwright-core && test -f "$core/browsers.json" \
 && mkdir -p "${PLAYWRIGHT_BROWSERS_PATH}/.links" \
 && printf %s "$core" > "${PLAYWRIGHT_BROWSERS_PATH}/.links/$(printf %s "$core" | sha1sum | cut -d' ' -f1)" \
 && chown -R ${user}:${group} ${PLAYWRIGHT_BROWSERS_PATH}

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

RUN cat > /home/${user}/.bashrc <<'EOF'
export PATH="/home/nixuser/.nix-profile/bin:/nix/var/nix/profiles/default/bin:$PATH"
export NIX_LINK=/home/nixuser/.nix-profile
export NIX_PATH=nixpkgs=/home/nixuser/.nixpkgs
export NIX_SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
[ -f "$HOME/.nix-profile/etc/profile.d/nix.sh" ] && . "$HOME/.nix-profile/etc/profile.d/nix.sh"
EOF
RUN echo 'source $HOME/.bashrc' > /home/${user}/.profile \
 && chown ${user}:${group} /home/${user}/.bashrc /home/${user}/.profile

USER 1000:1000
WORKDIR /home/${user}
EXPOSE 8888 9223 8931
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
