package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// Each connection registers with a token fresh from the backend.
func TestRegistersWithTheBackendsToken(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/internal/transcription-agent/worker-token" || r.Header.Get("x-api-key") != "key" {
			rw.WriteHeader(http.StatusUnauthorized)
			return
		}
		rw.Write([]byte(`{"success":true,"token":"from-the-backend"}`))
	}))
	defer backend.Close()
	got := make(chan string, 1)
	livekit := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		got <- r.URL.Path + " " + r.Header.Get("Authorization")
		if conn, err := (&websocket.Upgrader{}).Upgrade(rw, r, nil); err == nil {
			conn.Close()
		}
	}))
	defer livekit.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	w := &worker{cfg: config{livekitURL: livekit.URL, backendURL: backend.URL, backendKey: "key", maxCalls: 1}}
	_ = w.session(ctx)
	select {
	case v := <-got:
		if v != "/agent Bearer from-the-backend" {
			t.Fatalf("LiveKit got %q", v)
		}
	default:
		t.Fatal("LiveKit was not called")
	}

	w.cfg.backendKey = "wrong"
	if err := w.session(ctx); err == nil || len(got) != 0 {
		t.Fatalf("registered without a token: %v", err)
	}
}

// Recordings on the backend's socket share MAX_CALLS with LiveKit jobs, and none start once the
// worker is stopping.
func TestRecordingsCountAsCalls(t *testing.T) {
	w := &worker{cfg: config{maxCalls: 2}, calls: map[string]func(){"job": func() {}}}
	release, ok := w.reserve()
	if !ok || w.active() != 2 {
		t.Fatalf("ok %v, active %d", ok, w.active())
	}
	if _, ok := w.reserve(); ok {
		t.Fatal("a full pod took a recording")
	}
	release()
	release() // once only
	if w.active() != 1 {
		t.Fatalf("active %d", w.active())
	}
	w.stopping = true
	if _, ok := w.reserve(); ok {
		t.Fatal("a stopping pod took a recording")
	}
}
