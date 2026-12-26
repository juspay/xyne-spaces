# The sync server as an image: built from the locked dependencies, and run on
# Google's distroless runtime, which has no shell, no package manager and no
# coreutils, so a compromised server has no tools to run. The runtime is
# `cc`: glibc and libgcc, which the binary links, and nothing else it needs;
# TLS is rustls with its roots compiled in. It runs as `nonroot` (uid 65532).
# Configured entirely by environment variables (docs/deploy.md lists every
# one); nothing is baked in but the listen address and the JSON log format a
# container platform expects.
#
# There is no HEALTHCHECK, since there is no shell to run one: the platform
# probes `/healthz` and `/readyz` over HTTP (docs/deploy.md).
#
#   docker build -f docker/server/Dockerfile -t streamgres .
#
# Both stages are on Debian 13, so the binary is linked against the glibc it
# runs on. Each is pinned by digest, because a tag is a mutable pointer: the
# same `docker build` a month apart can otherwise produce a different runtime
# under an unchanged Dockerfile, and nothing in the build would say so. The tag
# is kept beside the digest to record which release the digest is. Both digests
# are the image index's, not one platform's manifest, so they still resolve per
# platform. To move to a newer base, read the digest the tag now names and
# replace it here:
#
#   docker buildx imagetools inspect docker.io/library/rust:1.89-trixie
#   docker buildx imagetools inspect gcr.io/distroless/cc-debian13:nonroot
#
# A mirror of the same images is given whole, digest included or not:
#
#   docker build --build-arg BUILD_IMAGE=<mirror>/rust:1.89-trixie \
#     --build-arg RUNTIME_IMAGE=<mirror>/distroless/cc-debian13:nonroot ...
ARG BUILD_IMAGE=docker.io/library/rust:1.89-trixie@sha256:57407b378b2b6e07b48a6135a20c87cc22ea6e249c0acf6cb1833ead3cf116e9
ARG RUNTIME_IMAGE=gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd

FROM ${BUILD_IMAGE} AS builder
WORKDIR /build
COPY Cargo.toml Cargo.lock clippy.toml ./
COPY src ./src
RUN cargo build --release --locked --bin server \
    && mkdir -p /out/app /out/var/lib/streamgres \
    && cp target/release/server /out/app/server

FROM ${RUNTIME_IMAGE} AS runtime
# The binary is root-owned and read-only to the server; only the plan
# file's directory is its to write.
COPY --from=builder --chown=0:0 /out/app /app
COPY --from=builder --chown=65532:65532 /out/var/lib/streamgres /var/lib/streamgres
WORKDIR /app

ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=${SOURCE_COMMIT} \
    STREAMGRES_ADDR=0.0.0.0:4848 \
    STREAMGRES_LOG_FORMAT=json

USER 65532:65532
EXPOSE 4848
CMD ["/app/server"]
