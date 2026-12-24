// call-agent-backend runs a LiveKit agent: it registers with LiveKit, accepts the calls the agent is
// dispatched to and hands each to the agent's own package, transcriber. See README.md.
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

	"github.com/juspay/xyne-spaces/apps/call-agent-backend/transcriber"
)

type config struct {
	livekitURL, agentName string
	// The backend, which gives the token to register with.
	backendURL, backendKey string
	maxCalls               int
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
	// The agent's own key for its calls to the encryption service; its public half is the
	// `xyne-call-agent` row in that service's service_keys, under this kid.
	kid := os.Getenv("CALL_AGENT_SIGNING_KEY_ID")
	if kid == "" {
		kid = "call-agent-1"
	}
	signer, err := transcriber.NewSigner(need("CALL_AGENT_SIGNING_KEY"), kid)
	if err != nil {
		slog.Error("signing_key_invalid", "name", "CALL_AGENT_SIGNING_KEY", "error", err)
		os.Exit(1)
	}
	agent := transcriber.New(transcriber.Config{
		BackendURL:       needURL("BACKEND_URL"),
		BackendKey:       need("TRANSCRIPTION_AGENT_API_KEY"),
		MediaURL:         needURL("MEDIA_SERVICE_URL"),
		MediaToken:       need("MEDIA_SERVICE_TOKEN"),
		GatewayURL:       needURL("GATEWAY_URL"),
		EncryptionURL:    needURL("ENCRYPTION_SERVICE_URL"),
		EncryptionSigner: signer,
		Bucket:           gcs.Bucket(need("TRANSCRIPTION_BUCKET_NAME")),
		// On unless set to false: the switch back to whole utterances while streaming is new.
		STTStreaming: os.Getenv("STT_STREAMING") != "false",
	})
	w := &worker{
		cfg: config{
			livekitURL: need("LIVEKIT_URL"),
			agentName:  need("AGENT_NAME"),
			backendURL: needURL("BACKEND_URL"),
			backendKey: need("TRANSCRIPTION_AGENT_API_KEY"),
			maxCalls:   200,
		},
		runCall: agent.Run,
		calls:   map[string]func(){},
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
