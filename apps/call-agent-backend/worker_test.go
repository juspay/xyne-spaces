package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// Each connection registers with a token of its own.
func TestRegistersWithTheTokenItIsGiven(t *testing.T) {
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
	token := func(context.Context) (string, error) { return "from-the-backend", nil }
	w := &worker{cfg: config{livekitURL: livekit.URL, token: token, maxCalls: 1}}
	_ = w.session(ctx)
	select {
	case v := <-got:
		if v != "/agent Bearer from-the-backend" {
			t.Fatalf("LiveKit got %q", v)
		}
	default:
		t.Fatal("LiveKit was not called")
	}

	w.cfg.token = func(context.Context) (string, error) { return "", errors.New("refused") }
	if err := w.session(ctx); err == nil || len(got) != 0 {
		t.Fatalf("registered without a token: %v", err)
	}
}
