package transcriber

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
)

// fake answers every request with `answer(path, body)`; a number is a bare status.
func fake(t *testing.T, answer func(path string, body map[string]any) any) service {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch a := answer(r.URL.Path, body).(type) {
		case int:
			w.WriteHeader(a)
		default:
			_ = json.NewEncoder(w).Encode(a)
		}
	}))
	t.Cleanup(server.Close)
	return service{url: server.URL}
}

func TestOnlyWhatMayPassLaterIsRetried(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		answers []any
		tries   int
		ok      bool
	}{
		{[]any{503, 429, map[string]any{"status": 200, "body": "ENC"}}, 3, true},
		{[]any{map[string]any{"status": 500, "body": nil}, map[string]any{"status": 200, "body": ""}}, 2, true},
		{[]any{400}, 1, false},
		{[]any{map[string]any{"status": 403, "body": nil}}, 1, false},
	} {
		tries := 0
		s := newServices(service{}, service{}, fake(t, func(string, map[string]any) any {
			tries++
			return c.answers[tries-1]
		}), service{})
		_, err := s.transcribe(context.Background(), "target", utterance{Sealed: "utterance"})
		if (err == nil) != c.ok || tries != c.tries {
			t.Errorf("%v: %d tries, error %v", c.answers, tries, err)
		}
	}
}

func TestTranscriptReadyCarriesTheCallsSession(t *testing.T) {
	t.Parallel()
	var got string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("x-agent-session")
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()
	s := newServices(service{url: server.URL}, service{}, service{}, service{})
	if err := s.transcriptReady(context.Background(), "room-1", "token-1", map[string]any{}); err != nil || got != "token-1" {
		t.Fatalf("x-agent-session = %q, %v", got, err)
	}
}

// testAuth is a call's grant and scope token.
func testAuth(callID string) *callAuth {
	return newCallAuth(callID, session{Grant: "grant", Token: "session-1", ScopeToken: "scope-0"})
}

func TestTheScopeTokenAndAssertionGoWithTheGrantAndAreNeverRefreshed(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var got []string
	encryption := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		got = append(got, fmt.Sprintf("%s %s %t %v", r.URL.Path, r.Header.Get("x-scope-token"), r.Header.Get(assertionHeader) != "", body["grant"]))
		if r.URL.Path == "/caption" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(`{"packet":{}}`))
	}))
	t.Cleanup(encryption.Close)
	backendCalls := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backendCalls++
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(backend.Close)
	s := newServices(service{url: backend.URL}, service{}, service{}, service{url: encryption.URL, signer: testSigner(t)})
	a := testAuth("room-1")
	ctx := context.Background()
	if _, err := s.statePacket(ctx, a, true); err != nil {
		t.Fatal(err)
	}
	// A refusal is final: no other token is asked for, and the request is not sent again.
	if _, err := s.caption(ctx, a, "ENC", speakerRef{}, 1); err == nil {
		t.Fatal("a refused request succeeded")
	}
	mu.Lock()
	defer mu.Unlock()
	want := []string{"/state scope-0 true grant", "/caption scope-0 true grant"}
	if !slices.Equal(got, want) || backendCalls != 0 {
		t.Fatalf("requests %v (backend %d), want %v", got, backendCalls, want)
	}
}
