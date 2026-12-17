# Distroless Python runtime (no shell, package manager or pip), pinned by digest.
# The dependencies are installed into a virtualenv in a Debian 12 builder whose
# python3 (3.11) matches the distroless interpreter.
FROM debian:12-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS builder

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*

# certifi (pinned in requirements.txt) is the CA bundle httpx verifies against,
# so the eMudhra emSign G3 remediation (Oct 2026) rides on that pin.
COPY requirements.txt /tmp/requirements.txt
RUN python3 -m venv /venv \
    && /venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt \
    && /venv/bin/pip uninstall -y pip setuptools

FROM gcr.io/distroless/python3-debian12:nonroot@sha256:7d1042ce588ab97019fe95c24ffca7bc5a82ccdac572511d5e09bda4435c89c5

COPY --from=builder /venv /venv

WORKDIR /app
COPY sandbox_router.py .

ENV PYTHONDONTWRITEBYTECODE=1

# Matches the chart's runAsUser. Port 8080 is >1024 so no capability is needed to bind it.
USER 10001:10001

EXPOSE 8080
ENTRYPOINT ["/venv/bin/python3", "-m", "uvicorn"]
CMD ["sandbox_router:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]
