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
	"time"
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

// testAuth is a call's grant and a scope token fetched just now.
func testAuth(callID string) *callAuth {
	return newCallAuth(callID, session{Grant: "grant", Token: "session-1", ScopeToken: "scope-0"})
}

// scoped stands in for the backend's /scope-token (scope-1, scope-2, ... for the call's agent session)
// and the encryption service, which accepts only the scope tokens in `valid`. It records each
// request as "path token".
type scoped struct {
	mu     sync.Mutex
	issued int
	valid  map[string]bool
	got    []string
}

func (f *scoped) services(t *testing.T) *services {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.got = append(f.got, r.URL.Path+" "+r.Header.Get("x-agent-session"))
		if r.URL.Path != "/room-1/scope-token" || r.Header.Get("x-agent-session") != "session-1" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		f.issued++
		token := fmt.Sprintf("scope-%d", f.issued)
		f.valid[token] = true
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "scopeToken": token})
	}))
	encryption := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		token := r.Header.Get("x-scope-token")
		f.got = append(f.got, r.URL.Path+" "+token)
		if !f.valid[token] || body["grant"] != "grant" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(`{"packet":{}}`))
	}))
	t.Cleanup(backend.Close)
	t.Cleanup(encryption.Close)
	return newServices(service{url: backend.URL}, service{}, service{}, service{url: encryption.URL})
}

func (f *scoped) requests() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.got)
}

func TestTheScopeTokenGoesWithTheGrantAndIsRefreshedWhenOld(t *testing.T) {
	t.Parallel()
	f := &scoped{valid: map[string]bool{"scope-0": true}}
	s := f.services(t)
	a := newCallAuth("room-1", session{Grant: "grant", Token: "session-1", ScopeToken: "scope-0"})
	ctx := context.Background()
	if _, err := s.statePacket(ctx, a, true); err != nil {
		t.Fatal(err)
	}
	// Older than scopeTokenRefreshAfter: a fresh one first.
	a.fetchedAt = time.Now().Add(-scopeTokenRefreshAfter - time.Second)
	if _, err := s.statePacket(ctx, a, true); err != nil {
		t.Fatal(err)
	}
	want := []string{"/state scope-0", "/room-1/scope-token session-1", "/state scope-1"}
	if got := f.requests(); !slices.Equal(got, want) {
		t.Fatalf("requests %v, want %v", got, want)
	}
}

func TestARefusedScopeTokenIsRefreshedAndTheRequestSentAgainOnce(t *testing.T) {
	t.Parallel()
	f := &scoped{valid: map[string]bool{}}
	s := f.services(t)
	a := newCallAuth("room-1", session{Grant: "grant", Token: "session-1", ScopeToken: "scope-0"})
	if _, err := s.caption(context.Background(), a, "ENC", speakerRef{}, 1); err != nil {
		t.Fatal(err)
	}
	want := []string{"/caption scope-0", "/room-1/scope-token session-1", "/caption scope-1"}
	if got := f.requests(); !slices.Equal(got, want) {
		t.Fatalf("requests %v, want %v", got, want)
	}

	// Refused again after the refresh: no more tries.
	a.grant = "another call's"
	if _, err := s.caption(context.Background(), a, "ENC", speakerRef{}, 1); err == nil {
		t.Fatal("a refused grant was accepted")
	}
	want = append(want, "/caption scope-1", "/room-1/scope-token session-1", "/caption scope-2")
	if got := f.requests(); !slices.Equal(got, want) {
		t.Fatalf("requests %v, want %v", got, want)
	}
}
