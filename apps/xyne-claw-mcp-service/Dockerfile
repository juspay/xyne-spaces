# xyne-claw-mcp-service image. Build context: repo root.
#   docker build -f apps/xyne-claw-mcp-service/Dockerfile .

# bubblewrap, which every stdio MCP server runs in (src/child-sandbox.ts), in its own stage so a source
# change doesn't rerun it. The distroless runtime has no apt: the binary and the shared libraries
# it links that the runtime lacks are copied under /usr/lib/<triplet> by soname (the runtime's /lib
# is a link to usr/lib and must stay one), with each package's dpkg record (dpkg may list a library
# under /lib or /usr/lib) so image scanners see them.
# Pinned by digest, here and below; bump the tag and the digest together.
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS bwrap
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /out/usr/bin /out/var/lib/dpkg/status.d \
    && cp /usr/bin/bwrap /out/usr/bin/bwrap \
    && dpkg -s bubblewrap > /out/var/lib/dpkg/status.d/bubblewrap \
    && ldd /usr/bin/bwrap | awk '/=> \// { print $3 }' | while read -r lib; do \
         case "$lib" in */libc.so.*|*/libm.so.*|*/ld-linux*) continue ;; esac; \
         real="$(readlink -f "$lib")"; \
         mkdir -p "/out$(dirname "$real")" && cp -L "$lib" "/out$(dirname "$real")/$(basename "$lib")" || exit 1; \
         pkg="$(dpkg -S "$real" 2>/dev/null || dpkg -S "$lib")" || exit 1; \
         pkg="${pkg%%:*}"; \
         dpkg -s "$pkg" > "/out/var/lib/dpkg/status.d/$pkg" || exit 1; \
       done

# Build stage: workspace dependencies and the production bundle (dist/). Same Node version as the
# runtime image below.
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS builder
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@10.15.0+sha512.486ebc259d3e999a4e8691ce03b5cac4a71cbeca39372a9b762cb500cfdf0873e2cb16abe3d951b1ee2cf012503f027b98b6584e4df22524e0c7450d9ec7aa7b --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# The lockfile references patches/ (pnpm patchedDependencies); a frozen install reads them.
COPY patches ./patches
COPY packages/kata-sdk/package.json             packages/kata-sdk/
COPY packages/icons/package.json                packages/icons/
COPY packages/redis-iam/package.json            packages/redis-iam/
COPY packages/xyne-claw-shared/package.json     packages/xyne-claw-shared/
COPY packages/brain-core/package.json            packages/brain-core/
COPY packages/xyne-claw-mcp-common/package.json packages/xyne-claw-mcp-common/
COPY apps/xyne-claw-mcp-service/package.json    apps/xyne-claw-mcp-service/

RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter xyne-claw-mcp-service...

COPY packages/kata-sdk             packages/kata-sdk
COPY packages/icons                packages/icons
COPY packages/redis-iam            packages/redis-iam
COPY packages/xyne-claw-shared     packages/xyne-claw-shared
COPY packages/brain-core           packages/brain-core
COPY packages/xyne-claw-mcp-common packages/xyne-claw-mcp-common
COPY apps/xyne-claw-mcp-service    apps/xyne-claw-mcp-service

# --ignore-scripts skipped its prepare build; the bundle and the typecheck read @xyne/icons
# and @xyne/redis-iam from dist/ (xyne-claw-shared no longer depends on @xyne/shared, spec or transform).
RUN pnpm --filter @xyne/icons --filter @xyne/redis-iam run build
RUN pnpm --filter @xyne/brain-core run build
WORKDIR /repo/apps/xyne-claw-mcp-service
RUN npx tsc --noEmit

# Production bundle: dist/main.mjs and dist/servers/<name>.mjs, minified, no
# sourcemaps (scripts/build.mjs). The runtime image ships these, not src/.
RUN pnpm run build

# The one native module the bundle loads (@napi-rs/canvas, with its platform
# binary), from the lockfile install, into /out/node_modules.
RUN canvas="$(readlink -f /repo/node_modules/.pnpm/pdf-parse@*/node_modules/@napi-rs/canvas)" \
    && mkdir -p /out/node_modules \
    && cp -RL "$(dirname "$canvas")" /out/node_modules/

# The MCP servers' stage: npm, GitHub and Python servers into /opt/mcp. Only mcp-packages/ comes in
# here, and only /opt/mcp leaves.
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS mcp
WORKDIR /src

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*
COPY apps/xyne-claw-mcp-service/mcp-packages mcp-packages
RUN pip3 install --no-cache-dir --break-system-packages --require-hashes -r mcp-packages/uv.txt

# npm MCP servers from mcp-packages/npm/package-lock.json into /opt/mcp/npm. Install scripts are off
# except for the three packages whose prebuilt native module theirs fetches from their GitHub
# releases. An optional package without its native module is left out, as npm does.
RUN cd mcp-packages/npm \
    && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error \
    && npm rebuild isolated-vm \
    && for pkg in kerberos mongodb-client-encryption; do npm rebuild "$pkg" || rm -rf "node_modules/$pkg"; done \
    && find node_modules -type d \( -name cpu-features -o -name os-dns-native \) -prune -exec rm -rf {} + \
    && mkdir -p /opt/mcp/npm \
    && mv node_modules package.json package-lock.json /opt/mcp/npm/

# github-mcp-server release binary into /opt/mcp/bin, checked against
# mcp-packages/bin/github-mcp-server_<version>_checksums.txt.
ARG TARGETARCH
ARG GITHUB_MCP_VERSION=2.1.0
RUN arch="$(case "${TARGETARCH:-$(dpkg --print-architecture)}" in amd64) echo x86_64;; arm64) echo arm64;; *) exit 1;; esac)" \
    && file="github-mcp-server_Linux_${arch}.tar.gz" \
    && mkdir -p /tmp/gh-mcp /opt/mcp/bin && cd /tmp/gh-mcp \
    && curl -fsSLO "https://github.com/github/github-mcp-server/releases/download/v${GITHUB_MCP_VERSION}/${file}" \
    && grep " ${file}\$" "/src/mcp-packages/bin/github-mcp-server_${GITHUB_MCP_VERSION}_checksums.txt" | sha256sum -c - \
    && tar -xzf "${file}" github-mcp-server \
    && install -m 0755 github-mcp-server /opt/mcp/bin/github-mcp-server \
    && rm -rf /tmp/gh-mcp

# Python 3.13 into /opt/mcp/python, and one virtualenv per
# mcp-packages/python/<name>.txt at /opt/mcp/py/<name>.
ENV UV_PYTHON_INSTALL_DIR=/opt/mcp/python \
    UV_PYTHON_PREFERENCE=only-managed \
    UV_NO_CACHE=1
RUN uv python install 3.13 \
    && for req in mcp-packages/python/*.txt; do \
         venv="/opt/mcp/py/$(basename "$req" .txt)"; \
         uv venv --python 3.13 "$venv" \
         && uv pip install --python "$venv/bin/python" --require-hashes --no-deps --compile-bytecode -r "$req" \
         || exit 1; \
       done

# Runtime stage.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
WORKDIR /app

# The bundle and its one native module only: no TypeScript sources, no
# workspace packages, no node_modules beyond @napi-rs.
COPY --from=builder /repo/apps/xyne-claw-mcp-service/dist /app/dist
COPY --from=builder /out/node_modules /app/node_modules
COPY --from=mcp /opt/mcp /opt/mcp
COPY --from=bwrap /out/ /

ENV NODE_ENV=production \
    MCP_NPM_DIR=/opt/mcp/npm \
    MCP_PY_DIR=/opt/mcp/py \
    MCP_BIN_DIR=/opt/mcp/bin

EXPOSE 3010

CMD ["dist/main.mjs"]
