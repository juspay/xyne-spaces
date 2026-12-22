# syntax=docker/dockerfile:1
# The transformer (apps/transformer): reachable only from the encryption service.
# Distroless runtime: no shell or package manager, non-root, pinned by digest.
ARG BUILD_IMAGE=docker.io/library/node:22.23.4-trixie-slim@sha256:2117f713a417f3aff682ac8f5bc2ebbdf1beed51f36e67ab1e0fd3866b6d2d8f
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot@sha256:10747a1323be68f206aed893599d43e6697ad67257e7c42703553f99fbce3d33

FROM ${BUILD_IMAGE} AS builder

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY apps/transformer/package.json apps/transformer/
COPY packages/spec/package.json packages/spec/
COPY packages/transform/package.json packages/transform/
COPY packages/file-extract/package.json packages/file-extract/
COPY packages/brain-core/package.json packages/brain-core/

# Drop the root workspace package's deps (release tooling etc.); the lockfile stays frozen for everything else.
RUN awk 'BEGIN{skip=0} /^importers:/{imp=1} imp&&/^  \.:/{print "  .: {}"; skip=1; next} skip&&/^  [^ ]/{skip=0} skip&&/^[^ ]/{skip=0} !skip{print}' pnpm-lock.yaml > /tmp/lock \
    && mv /tmp/lock pnpm-lock.yaml \
    && node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('package.json'));delete j.dependencies;delete j.devDependencies;delete j.optionalDependencies;delete j.scripts;fs.writeFileSync('package.json',JSON.stringify(j,null,2))"

RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter xyne-transformer...

COPY apps/transformer apps/transformer
COPY packages/spec packages/spec
COPY packages/transform packages/transform
COPY packages/file-extract packages/file-extract
COPY packages/brain-core packages/brain-core
RUN rm -rf apps/transformer/dist packages/spec/dist packages/transform/dist packages/file-extract/dist packages/brain-core/dist

RUN pnpm --filter @xyne/spec --filter @xyne/transform --filter @xyne/file-extract --filter @xyne/brain-core run build
RUN pnpm --filter xyne-transformer run build

# Reinstall with production deps only.
RUN rm -rf node_modules apps/transformer/node_modules packages/spec/node_modules packages/transform/node_modules packages/file-extract/node_modules packages/brain-core/node_modules \
    && pnpm install --frozen-lockfile --prod --ignore-scripts --filter xyne-transformer... \
    && pnpm store prune

FROM ${RUNTIME_IMAGE} AS runtime

ARG SOURCE_COMMIT
ENV NODE_ENV=production \
    SOURCE_COMMIT=${SOURCE_COMMIT}

WORKDIR /repo/apps/transformer

# Root-owned; pnpm symlinks are relative, so the /repo layout is kept.
COPY --from=builder --chown=0:0 /repo/node_modules                              /repo/node_modules
COPY --from=builder --chown=0:0 /repo/packages/spec/package.json           /repo/packages/spec/package.json
COPY --from=builder --chown=0:0 /repo/packages/spec/node_modules           /repo/packages/spec/node_modules
COPY --from=builder --chown=0:0 /repo/packages/spec/dist                   /repo/packages/spec/dist
COPY --from=builder --chown=0:0 /repo/packages/transform/package.json           /repo/packages/transform/package.json
COPY --from=builder --chown=0:0 /repo/packages/transform/node_modules           /repo/packages/transform/node_modules
COPY --from=builder --chown=0:0 /repo/packages/transform/dist                   /repo/packages/transform/dist
COPY --from=builder --chown=0:0 /repo/packages/file-extract/package.json        /repo/packages/file-extract/package.json
COPY --from=builder --chown=0:0 /repo/packages/file-extract/node_modules        /repo/packages/file-extract/node_modules
COPY --from=builder --chown=0:0 /repo/packages/file-extract/dist                /repo/packages/file-extract/dist
COPY --from=builder --chown=0:0 /repo/packages/brain-core/package.json          /repo/packages/brain-core/package.json
COPY --from=builder --chown=0:0 /repo/packages/brain-core/node_modules          /repo/packages/brain-core/node_modules
COPY --from=builder --chown=0:0 /repo/packages/brain-core/dist                  /repo/packages/brain-core/dist
COPY --from=builder --chown=0:0 /repo/apps/transformer/package.json    ./package.json
COPY --from=builder --chown=0:0 /repo/apps/transformer/node_modules    ./node_modules
COPY --from=builder --chown=0:0 /repo/apps/transformer/dist            ./dist

USER 65532:65532

EXPOSE 3014
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://localhost:'+(process.env.TRANSFORMER_PORT||3014)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# ENTRYPOINT is /nodejs/bin/node.
CMD ["dist/main.js"]
