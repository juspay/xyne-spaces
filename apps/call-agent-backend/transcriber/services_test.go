package transcriber

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
	return service{URL: server.URL}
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
	s := newServices(service{URL: server.URL}, service{}, service{}, service{})
	if err := s.transcriptReady(context.Background(), "room-1", "token-1", map[string]any{}); err != nil || got != "token-1" {
		t.Fatalf("x-agent-session = %q, %v", got, err)
	}
}
