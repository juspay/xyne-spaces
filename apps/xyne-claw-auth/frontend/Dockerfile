# Base images come from AWS's public ECR mirror of Docker Official Images
# (public.ecr.aws/docker/library/*) instead of Docker Hub — Hub's anonymous
# pull-rate limit (HTTP 429 "toomanyrequests") was breaking CI builds. The ECR
# mirror needs no auth and isn't rate-limited; tags match Docker Hub 1:1.
FROM public.ecr.aws/docker/library/node:22.23.4-slim AS builder
# The repo's layout, so src/lib can import packages/xyne-claw-shared/browser (and the citation
# sanitizer and canonical JSON it uses) by the same relative path as locally.
WORKDIR /repo/apps/xyne-claw-auth/frontend
COPY apps/xyne-claw-auth/frontend/package*.json ./
RUN npm ci
COPY packages/xyne-claw-shared/browser /repo/packages/xyne-claw-shared/browser
COPY packages/xyne-claw-shared/src/citation-sanitizer.ts /repo/packages/xyne-claw-shared/src/citation-sanitizer.ts
COPY packages/xyne-claw-shared/src/mcp/canonical-json.ts /repo/packages/xyne-claw-shared/src/mcp/canonical-json.ts
COPY apps/xyne-claw-auth/frontend/tsconfig.json apps/xyne-claw-auth/frontend/vite.config.ts apps/xyne-claw-auth/frontend/vite-env.d.ts apps/xyne-claw-auth/frontend/index.html ./
COPY apps/xyne-claw-auth/frontend/src ./src
RUN npm run build

# --- nginx -------------------------------------------------------------------
# nginx.org's Debian 13 package. Only the binary, mime.types and the two shared
# libraries distroless lacks (pcre2, libcrypt) leave this stage, with their dpkg
# entries so image scanners can see them.
FROM public.ecr.aws/docker/library/nginx:1.30.7-trixie@sha256:7fad6c0dff97965adbddf28027d934b111fc0221a554315dc274712f3fba24d3 AS nginx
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

# --- runtime -----------------------------------------------------------------
# Distroless: no shell, package manager or coreutils. Everything is root-owned
# and read-only to nginx, which writes only under /tmp (pid file, temp paths)
# and logs to stdout/stderr.
FROM gcr.io/distroless/base-debian13:nonroot@sha256:90ec1ffea069bc956aefca8e868eaf22db7126950e25fc63913c07a5c518ec75 AS runner
COPY --from=nginx /out/ /
COPY --from=nginx /usr/sbin/nginx /usr/sbin/nginx
# The site is conf.d/default.conf, as in the nginx image, so a deployment can
# mount its own conf.d in its place.
COPY apps/xyne-claw-auth/frontend/nginx.conf /etc/nginx/nginx.conf
COPY apps/xyne-claw-auth/frontend/nginx-default.conf /etc/nginx/conf.d/default.conf

# Assets are built with /claw/ base path, serve from /claw/
COPY --from=builder /repo/apps/xyne-claw-auth/frontend/dist /usr/share/nginx/html/claw

# Fails the build if nginx cannot load its libraries.
RUN ["/usr/sbin/nginx", "-V"]

# The port stays 80 (no Service targetPort change); binding a privileged port as
# non-root requires NET_BIND_SERVICE, which the pod's
# securityContext.capabilities must add (add: ["NET_BIND_SERVICE"]) in the deploy
# manifest — otherwise nginx fails to bind on startup.
EXPOSE 80

# Matches the chart's runAsUser (the uid of the old image's "nginx" user).
USER 101:101

# No entrypoint, as in the nginx image, so a deployment that sets its own
# arguments ("nginx", "-g", "daemon off;") keeps working.
CMD ["nginx", "-g", "daemon off;"]
