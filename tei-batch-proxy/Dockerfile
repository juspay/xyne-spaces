# tei-batch-proxy: a tiny OpenAI-/v1/embeddings-compatible proxy that sits between
# Vespa's openai-embedder and TEI (text-embeddings-inference). It splits an embedding
# request of ANY size into <= EMBEDDINGS_BATCH_SIZE sub-batches so a large document
# (e.g. 1885 chunks) never exceeds TEI's --max-client-batch-size and 413s.
#
# Pure Node stdlib (http + global fetch) — no npm dependencies, no package.json needed.
# Hardened runtime: distroless (no shell, package manager or npm), pinned by digest.
#
# Debian 13, not 12: the distroless debian12 images are no longer being rebuilt against
# Debian's security updates, so the newest nodejs22-debian12:nonroot digest still ships
# libssl3 3.0.18-1~deb12u2 and libc6 2.36-9+deb12u13 — CVE-2026-31789 (CRITICAL) plus
# CVE-2026-28387/-28388/-28389/-28390/-45447/-84782 (libssl3) and CVE-2026-136270 (libc6).
# Debian published fixes for bookworm (3.0.19-1~deb12u2 and later), but the image does not
# carry them, so re-pinning within debian12 cannot clear them — only the distro move can.
# This proxy is pure Node stdlib with no native dependencies, so the glibc bump is inert here.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533

WORKDIR /app
# Root-owned and read-only to the runtime user.
COPY --chmod=0444 tei-batch-proxy.js /app/tei-batch-proxy.js

ENV PORT=8080 \
    NODE_ENV=production
EXPOSE 8080

# No shell/wget in distroless, so probe /health with node itself (k8s uses the chart's probes).
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Matches the chart's runAsUser/runAsGroup.
USER 10001:10001

# Base image ENTRYPOINT is /nodejs/bin/node.
CMD ["/app/tei-batch-proxy.js"]
