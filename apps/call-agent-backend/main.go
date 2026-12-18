// call-agent-backend is the LiveKit agent that transcribes calls. It joins each call it is
// dispatched to and decides what happens when, but can neither hear nor read the call: the media
// service finds the speech and cuts it out, the egress gateway has it transcribed, the encryption
// service makes the captions and the transcript, and all that passes through here is encrypted.
// See README.md.
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"

	"cloud.google.com/go/storage"
	"github.com/livekit/protocol/logger"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

type config struct {
	livekitURL, apiKey, apiSecret, agentName string
	maxCalls                                 int
}

func main() {
	logger.InitFromConfig(&logger.Config{Level: "warn", JSON: true}, "call-agent-backend")
	lksdk.SetLogger(logger.GetLogger())
	// After the LiveKit logger, which sets the default too: the SDK's own logs stay at warn.
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := loadSecrets(ctx, "/etc/secrets/kms"); err != nil {
		slog.Error("secrets_failed", "error", err)
		os.Exit(1)
	}
	// The pod's identity, or STORAGE_EMULATOR_HOST, which answers the JSON reads only.
	gcs, err := storage.NewClient(ctx, storage.WithJSONReads())
	if err != nil {
		slog.Error("storage_client_failed", "error", err)
		os.Exit(1)
	}
	w := &worker{
		cfg: config{
			livekitURL: need("LIVEKIT_URL"),
			apiKey:     need("LIVEKIT_API_KEY"),
			apiSecret:  need("LIVEKIT_API_SECRET"),
			agentName:  need("AGENT_NAME"),
			maxCalls:   200,
		},
		services: newServices(
			service{url: needURL("BACKEND_URL") + "/internal/transcription-agent", header: "x-api-key", secret: need("TRANSCRIPTION_AGENT_API_KEY")},
			service{url: needURL("MEDIA_SERVICE_URL"), header: "Authorization", secret: "Bearer " + need("MEDIA_SERVICE_TOKEN")},
			service{url: needURL("GATEWAY_URL")},
			service{url: needURL("ENCRYPTION_SERVICE_URL") + "/internal/encryption/transcription"},
		),
		bucket: gcs.Bucket(need("TRANSCRIPTION_BUCKET_NAME")),
		calls:  map[string]func(){},
	}
	if n, err := strconv.Atoi(os.Getenv("MAX_CALLS")); err == nil && n > 0 {
		w.cfg.maxCalls = n
	}

	// The backend checks this before dispatching to the agent's name.
	http.HandleFunc("/health", func(rw http.ResponseWriter, _ *http.Request) {
		if !w.registered.Load() {
			http.Error(rw, "not registered with livekit", http.StatusServiceUnavailable)
			return
		}
		rw.Write([]byte("ok"))
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	go func() { slog.Error("health_server_stopped", "error", http.ListenAndServe(":"+port, nil)) }()

	slog.Info("call_agent_starting", "agent_name", w.cfg.agentName, "max_calls", w.cfg.maxCalls)
	w.run(ctx)
}

func need(name string) string {
	v := os.Getenv(name)
	if v == "" {
		slog.Error("missing_env", "name", name)
		os.Exit(1)
	}
	return v
}

func needURL(name string) string { return strings.TrimRight(need(name), "/") }
