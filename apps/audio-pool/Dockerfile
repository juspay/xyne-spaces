# Audio pool: decrypts call audio, finds speech, has it transcribed through the gateway and
# writes the sealed transcript. Build from the repo root:
#   docker build -f apps/audio-pool/Dockerfile .
# Built from the public repo alone it has the transcript-crypto stub and refuses to start; the
# private build overlays the real crate first.
FROM mirror.gcr.io/library/rust:1-slim-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake g++ curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY apps/audio-pool/ ./
RUN cargo build --release --locked && cp target/release/audio-pool /audio-pool
# Silero VAD v6.2, the model the transcription agent runs (livekit-plugins-silero ships it).
RUN curl -fsSL -o /silero_vad.onnx https://github.com/snakers4/silero-vad/raw/v6.2/src/silero_vad/data/silero_vad.onnx \
    && echo "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3  /silero_vad.onnx" | sha256sum -c -

# ONNX Runtime needs libstdc++, which bookworm-slim has.
FROM mirror.gcr.io/library/debian:bookworm-slim
USER 65532
COPY --from=build /audio-pool /audio-pool
COPY --from=build /silero_vad.onnx /silero_vad.onnx
ENV SILERO_MODEL_PATH=/silero_vad.onnx
EXPOSE 8090
ENTRYPOINT ["/audio-pool"]
