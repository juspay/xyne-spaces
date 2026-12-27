# Bases are pinned by digest; bump the tag and the digest together.
FROM python:3.11-slim-trixie@sha256:460ebf263e489b10d56154d7e3f4380623a3dbbb28c1c71d49a0a9766864801d AS builder

# eMudhra emSign G3 CA compromise (Oct 2026): force the patched system CA bundle (>= 20261020).
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# requirements.txt is the lock of requirements.in; its header has the command that makes it.
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary=:all: --require-hashes --target /deps -r requirements.txt

# What the final image needs of this one: Python, and the shared libraries Python and the packages
# link that the final base lacks (it has glibc, libstdc++, libgcc and OpenSSL).
RUN mkdir -p /out/usr/local/bin /out/usr/local/lib \
    && cp -a /usr/local/bin/python3.11 /out/usr/local/bin/ \
    && cp -a /usr/local/lib/libpython3.11.so* /usr/local/lib/python3.11 /out/usr/local/lib/ \
    && rm -rf /out/usr/local/lib/python3.11/site-packages /out/usr/local/lib/python3.11/ensurepip /out/usr/local/lib/python3.11/idlelib \
    && find /usr/local/lib/python3.11/lib-dynload /deps -name '*.so*' -exec ldd {} + | awk '/=> \/(usr\/)?lib\// { print $3 }' | sort -u | while read -r lib; do \
         case "$lib" in */libc.so.*|*/libm.so.*|*/libdl.so.*|*/librt.so.*|*/libpthread.so.*|*/libutil.so.*|*/libstdc++.so.*|*/libgcc_s.so.*|*/libssl.so.*|*/libcrypto.so.*) continue ;; esac; \
         real="$(readlink -f "$lib")"; \
         mkdir -p "/out$(dirname "$real")" && cp -L "$lib" "/out$(dirname "$real")/$(basename "$lib")" || exit 1; \
       done

# The runtime image: no shell and no package manager.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
WORKDIR /app

COPY --from=builder /out/ /
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /deps /deps
COPY sandbox_router.py sealed_calls.py ./
ENV PATH=/deps/bin:/usr/local/bin \
    LD_LIBRARY_PATH=/usr/local/lib \
    PYTHONPATH=/deps:/app \
    PYTHONDONTWRITEBYTECODE=1

# Run as an unprivileged user. Port 8080 is >1024 so no capability is needed to bind it.
USER 10001:10001

EXPOSE 8080
CMD ["uvicorn", "sandbox_router:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--no-access-log"]
