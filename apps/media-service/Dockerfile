# Media service: opens call audio, finds its speech and cuts utterances. Build from the repo root:
#   docker build -f apps/media-service/Dockerfile .
FROM mirror.gcr.io/library/rust:1-slim-trixie AS build
RUN apt-get update && apt-get install -y --no-install-recommends cmake make g++ curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY apps/media-service/ ./
RUN cargo build --release --locked && cp target/release/media-service /media-service
# Silero VAD v6.2, the model the transcription agent runs (livekit-plugins-silero ships it).
RUN curl -fsSL -o /silero_vad.onnx https://github.com/snakers4/silero-vad/raw/v6.2/src/silero_vad/data/silero_vad.onnx \
    && echo "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3  /silero_vad.onnx" | sha256sum -c -

# ONNX Runtime needs the libstdc++ of Debian 13 or later, here and in the build.
FROM mirror.gcr.io/library/debian:trixie-slim
USER 65532
COPY --from=build /media-service /media-service
COPY --from=build /silero_vad.onnx /silero_vad.onnx
ENV SILERO_MODEL_PATH=/silero_vad.onnx
EXPOSE 8090
ENTRYPOINT ["/media-service"]
