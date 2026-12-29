# Call agent backend: joins calls as xyne-transcriber or the keyless Xyne Colleague, without the
# call key, and has the other services do what needs one. Build from the repo root:
#   docker build -f apps/call-agent-backend/Dockerfile .
FROM mirror.gcr.io/library/golang:1.26-bookworm AS build
WORKDIR /src
COPY apps/call-agent-backend/go.mod apps/call-agent-backend/go.sum ./
RUN go mod download
COPY apps/call-agent-backend ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /call-agent-backend .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /call-agent-backend /call-agent-backend
EXPOSE 8080
ENTRYPOINT ["/call-agent-backend"]
