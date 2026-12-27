# Base images come from AWS's public ECR mirror of Docker Official Images
# (public.ecr.aws/docker/library/*) instead of Docker Hub — Hub's anonymous
# pull-rate limit (HTTP 429 "toomanyrequests") was breaking CI builds. The ECR
# mirror needs no auth and isn't rate-limited; tags match Docker Hub 1:1.
# Both are pinned by digest; bump the tag and the digest together.
FROM public.ecr.aws/docker/library/node:22.23.4-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS builder
# The repo's layout, so src/lib can import packages/xyne-claw-shared/browser (and the citation
# sanitizer, canonical JSON, task command names and text markers it uses) by the same relative path as locally.
WORKDIR /repo/apps/xyne-claw-auth/frontend
COPY apps/xyne-claw-auth/frontend/package*.json ./
RUN npm ci
COPY packages/xyne-claw-shared/browser /repo/packages/xyne-claw-shared/browser
COPY packages/xyne-claw-shared/src/citation-sanitizer.ts /repo/packages/xyne-claw-shared/src/citation-sanitizer.ts
COPY packages/xyne-claw-shared/src/mcp/canonical-json.ts /repo/packages/xyne-claw-shared/src/mcp/canonical-json.ts
COPY packages/xyne-claw-shared/src/task-command-names.ts /repo/packages/xyne-claw-shared/src/task-command-names.ts
COPY packages/xyne-claw-shared/src/text-refs.ts /repo/packages/xyne-claw-shared/src/text-refs.ts
COPY apps/xyne-claw-auth/frontend/tsconfig.json apps/xyne-claw-auth/frontend/vite.config.ts apps/xyne-claw-auth/frontend/vite-env.d.ts apps/xyne-claw-auth/frontend/index.html ./
COPY apps/xyne-claw-auth/frontend/public ./public
COPY apps/xyne-claw-auth/frontend/src ./src
RUN npm run build

# The files nginx needs, gathered for the final image: the binary, the libraries it links, its
# configuration and the CA list. The nginx.conf's pid file moves to /tmp, which the non-root user
# can write.
FROM public.ecr.aws/docker/library/nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce AS nginx
RUN mkdir -p /out/usr/sbin /out/etc/nginx/conf.d /out/etc/ssl /out/var/log /out/var/cache/nginx /out/run /out/tmp \
    && cp /usr/sbin/nginx /out/usr/sbin/nginx \
    && ldd /usr/sbin/nginx | grep -o '/[^ ]*' | sort -u | while read -r lib; do \
         [ "$lib" = /usr/sbin/nginx ] || { mkdir -p "/out$(dirname "$lib")" && cp -L "$lib" "/out$lib" || exit 1; }; \
       done \
    && cp /etc/nginx/mime.types /out/etc/nginx/mime.types \
    && sed 's|^pid .*nginx.pid;|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf > /out/etc/nginx/nginx.conf \
    && grep -q '^pid /tmp/nginx.pid;' /out/etc/nginx/nginx.conf \
    && cp -R /etc/ssl/openssl.cnf /etc/ssl/certs /out/etc/ssl/ \
    && grep -E '^(root|nginx):' /etc/passwd > /out/etc/passwd \
    && grep -E '^(root|nginx):' /etc/group > /out/etc/group \
    && cp -a /var/log/nginx /out/var/log/nginx \
    && chown nginx:nginx /out/var/cache/nginx \
    && chmod 1777 /out/tmp
COPY apps/xyne-claw-auth/frontend/nginx.default.conf /out/etc/nginx/conf.d/default.conf

# The runtime image: nginx, its libraries and the static site. No shell and no package manager.
FROM scratch AS runner
COPY --from=nginx /out/ /
# Assets are built with /claw/ base path, serve from /claw/
COPY --from=builder /repo/apps/xyne-claw-auth/frontend/dist /usr/share/nginx/html/claw

# Runs as nginx's own non-root user. The port stays 80 (no Service targetPort change); binding a
# privileged port as non-root requires NET_BIND_SERVICE, which the pod's
# securityContext.capabilities must add (add: ["NET_BIND_SERVICE"]) in the deploy
# manifest — otherwise nginx fails to bind on startup.
EXPOSE 80

ENV PATH=/usr/sbin

USER nginx

STOPSIGNAL SIGQUIT

CMD ["nginx", "-g", "daemon off;"]
