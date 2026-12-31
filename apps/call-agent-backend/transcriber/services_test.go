package transcriber

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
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

func TestTheWorkerTokenRequestIsSignedForTheBackend(t *testing.T) {
	t.Parallel()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	sign, err := newSigner(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), audBackend)
	if err != nil {
		t.Fatal(err)
	}
	var assertion string
	var body []byte
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assertion = r.Header.Get(assertionHeader)
		body, _ = io.ReadAll(r.Body)
		_, _ = w.Write([]byte(`{"success":true,"token":"from-the-backend"}`))
	}))
	defer backend.Close()
	agent := &Transcriber{services: newServices(service{url: backend.URL, signer: sign}, service{}, service{}, service{})}
	if token, err := agent.WorkerToken(context.Background()); err != nil || token != "from-the-backend" {
		t.Fatalf("token %q, %v", token, err)
	}
	header, rest, _ := strings.Cut(assertion, ".")
	payload, signature, _ := strings.Cut(rest, ".")
	digest := sha256.Sum256([]byte(header + "." + payload))
	sig, _ := base64.RawURLEncoding.DecodeString(signature)
	if len(sig) != 64 || !ecdsa.Verify(&key.PublicKey, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("not signed with the agent's key")
	}
	var claims map[string]any
	raw, _ := base64.RawURLEncoding.DecodeString(payload)
	_ = json.Unmarshal(raw, &claims)
	if claims["iss"] != "xyne-call-agent" || claims["aud"] != "xyne-spaces" || claims["htm"] != "POST" || claims["htu"] != "/worker-token" || claims["bh"] != fmt.Sprintf("%x", sha256.Sum256(body)) {
		t.Fatalf("claims %v", claims)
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
