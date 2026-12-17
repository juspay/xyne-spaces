// call-receiver joins a call as its transcriber without the call's key: it cannot hear the call.
// It forwards each microphone's still-encrypted audio to the audio pool, the only service that
// holds the key, and publishes the captions the pool encrypts. It registers with LiveKit as an
// agent worker, so the backend dispatches it like the Python transcription agent. See README.md.
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"

	"github.com/livekit/protocol/logger"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

type config struct {
	livekitURL, apiKey, apiSecret, agentName string
	poolURL, poolToken                       string
	maxCalls                                 int
}

func main() {
	logger.InitFromConfig(&logger.Config{Level: "warn", JSON: true}, "call-receiver")
	lksdk.SetLogger(logger.GetLogger())
	// After the LiveKit logger, which sets the default too: the SDK's own logs stay at warn.
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))

	cfg := config{
		livekitURL: need("LIVEKIT_URL"),
		apiKey:     need("LIVEKIT_API_KEY"),
		apiSecret:  need("LIVEKIT_API_SECRET"),
		agentName:  need("AGENT_NAME"),
		poolURL:    need("AUDIO_POOL_URL"),
		poolToken:  need("AUDIO_POOL_TOKEN"),
		maxCalls:   200,
	}
	if n, err := strconv.Atoi(os.Getenv("MAX_CALLS")); err == nil && n > 0 {
		cfg.maxCalls = n
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	w := &worker{cfg: cfg, calls: map[string]func(){}}

	// The backend checks this before dispatching to the receiver's agent name.
	http.HandleFunc("/health", func(rw http.ResponseWriter, _ *http.Request) {
		if !w.registered.Load() {
			http.Error(rw, "not registered with livekit", http.StatusServiceUnavailable)
			return
		}
		rw.Write([]byte("ok"))
	})
	addr := ":" + envOr("PORT", "8080")
	go func() { slog.Error("health_server_stopped", "error", http.ListenAndServe(addr, nil)) }()

	slog.Info("call_receiver_starting", "agent_name", cfg.agentName, "max_calls", cfg.maxCalls)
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

func envOr(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}
