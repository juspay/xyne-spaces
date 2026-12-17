# Call receiver: joins calls as the transcription worker, without the call key, and forwards the
# still-encrypted audio to the audio pool. Build from the repo root:
#   docker build -f apps/call-receiver/Dockerfile .
FROM mirror.gcr.io/library/golang:1.26-bookworm AS build
WORKDIR /src
COPY apps/call-receiver/go.mod apps/call-receiver/go.sum ./
RUN go mod download
COPY apps/call-receiver/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /call-receiver .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /call-receiver /call-receiver
EXPOSE 8080
ENTRYPOINT ["/call-receiver"]
