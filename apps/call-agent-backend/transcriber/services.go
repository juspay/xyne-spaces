package transcriber

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// How long the media service may take over one message.
const mediaTimeout = 10 * time.Second

// services are the four services a call needs. What they exchange is encrypted for one another:
// the agent carries it and opens none of it.
type services struct {
	http                                *http.Client
	backend, media, gateway, encryption service
}

// session and scope, when set, go as `x-agent-session` and `x-scope-token`.
type service struct{ url, header, secret, session, scope string }

func newServices(backend, media, gateway, encryption service) *services {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 256
	transport.IdleConnTimeout = 30 * time.Second // connections move to new pods as they appear
	return &services{http: &http.Client{Transport: transport}, backend: backend, media: media, gateway: gateway, encryption: encryption}
}

// session is what the backend and the encryption service give for one call.
type session struct {
	MediaKey  string `json:"mediaKey"`  // the call key, for the media service
	STTTarget string `json:"sttTarget"` // where and how speech is transcribed, for the gateway
	Grant     string `json:"grant"`     // the call's keys, for the encryption service
	// Token is sent with every later request to the backend about this call.
	Token string `json:"sessionToken"`
	// ScopeToken is sent with every request to the encryption service about this call. It lasts
	// minutes: callAuth gets a fresh one from the backend.
	ScopeToken string `json:"scopeToken"`
}

// How old a scope token may get before it is fetched again; the backend's last fifteen minutes.
const scopeTokenRefreshAfter = 10 * time.Minute

// callAuth is what the encryption service needs with each request about one call: its grant and a
// scope token for it, which is refreshed here as it ages.
type callAuth struct {
	callID, grant string
	session       string // the backend's agent session, to ask for a fresh scope token

	mu        sync.Mutex
	token     string
	fetchedAt time.Time
}

func newCallAuth(callID string, s session) *callAuth {
	return &callAuth{callID: callID, grant: s.Grant, session: s.Token, token: s.ScopeToken, fetchedAt: time.Now()}
}

// scopeToken is the call's scope token, fetched again when it is older than scopeTokenRefreshAfter
// or is `refused` (the one the encryption service just refused).
func (s *services) scopeToken(ctx context.Context, a *callAuth, refused string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.token != "" && a.token != refused && time.Since(a.fetchedAt) < scopeTokenRefreshAfter {
		return a.token, nil
	}
	backend := s.backend
	backend.session = a.session
	var out struct {
		ScopeToken string `json:"scopeToken"`
	}
	err := s.post(ctx, backend, "/"+url.PathEscape(a.callID)+"/scope-token", 15*time.Second, map[string]any{}, &out)
	if err == nil && out.ScopeToken == "" {
		err = errors.New("/scope-token: no token")
	}
	if err != nil {
		return "", fmt.Errorf("scope token: %w", err)
	}
	a.token, a.fetchedAt = out.ScopeToken, time.Now()
	return a.token, nil
}

// toEncryption posts `in` to the encryption service with the call's grant and scope token. A token
// it refuses (403) is fetched again once, and the request sent again once.
func (s *services) toEncryption(ctx context.Context, a *callAuth, path string, timeout time.Duration, in map[string]any, out any) error {
	in["grant"] = a.grant
	token, err := s.scopeToken(ctx, a, "")
	for attempt := 0; err == nil; attempt++ {
		to := s.encryption
		to.scope = token
		err = s.post(ctx, to, path, timeout, in, out)
		var refused statusError
		if attempt > 0 || !errors.As(err, &refused) || refused.status != http.StatusForbidden {
			return err
		}
		token, err = s.scopeToken(ctx, a, token)
	}
	return err
}

// frame is one RTP packet's payload, still encrypted with the call key.
type frame struct {
	Seq     uint16 `json:"seq"`
	TS      uint32 `json:"ts"`
	Payload []byte `json:"payload"`
	arrived time.Time
}

// audio is one message to the media service.
type audio struct {
	Key    string   `json:"key,omitempty"`    // in a stream's first message
	Stream bool     `json:"stream,omitempty"` // in the first message: answer with chunks as speech goes on
	Hints  []string `json:"hints,omitempty"`  // phrases the recogniser should expect, in the first message
	Frames []frame  `json:"frames"`           // after the last message's
	End    bool     `json:"end"`              // the speech in progress ends here
}

// heard is its answer.
type heard struct {
	Speech []utterance `json:"speech"`
	Chunks []chunk     `json:"chunks"` // when streaming: the next pieces of the speeches going on
	Keep   uint32      `json:"keep"`   // no later utterance needs a frame from before this RTP timestamp
}

type utterance struct {
	Start  uint32 `json:"start"`  // RTP timestamp
	Sealed string `json:"sealed"` // its audio, for the gateway
	SkipMs int64  `json:"-"`      // how much of its start is already captioned
}

// packet is a data packet encrypted with the call key, as everyone in the room expects it.
type packet struct {
	IV    []byte `json:"iv"`
	Value []byte `json:"value"`
}

type speakerRef struct {
	Name     string `json:"name"`
	Identity string `json:"identity"`
}

type captionAnswer struct {
	Packet *packet `json:"packet"` // nil when nothing was said
	Entry  string  `json:"entry"`
}

type transcriptAnswer struct {
	Object     []byte          `json:"object"`
	Stats      json.RawMessage `json:"stats"`
	WrappedKey string          `json:"wrappedKey"` // kept on the object, never sent to the backend
}

// session opens the call for this job. A dispatch stays bound to the first public key that claims
// it, so each job brings its own; nothing is encrypted to it. The dispatch's record may land
// after the job does, hence the retries on 403.
func (s *services) session(ctx context.Context, callID, dispatchID string) (out session, err error) {
	claim := make([]byte, 32)
	rand.Read(claim)
	body := map[string]any{"dispatchId": dispatchID, "publicKey": claim}
	err = s.post(ctx, s.backend, "/"+url.PathEscape(callID)+"/session", 15*time.Second, body, &out, http.StatusForbidden)
	return out, err
}

func (s *services) transcriptReady(ctx context.Context, callID, token string, report map[string]any) error {
	backend := s.backend
	backend.session = token
	return s.post(ctx, backend, "/"+url.PathEscape(callID)+"/transcript-ready", 15*time.Second, report, nil)
}

// stream is one participant's connection to the media service, which keeps what it has heard there.
type stream struct {
	conn   *websocket.Conn
	opened time.Time
}

func (s *services) openStream(ctx context.Context, callID string) (*stream, error) {
	ctx, cancel := context.WithTimeout(ctx, mediaTimeout)
	defer cancel()
	path := "/calls/" + url.PathEscape(callID) + "/audio"
	header := http.Header{s.media.header: {s.media.secret}}
	conn, resp, err := websocket.DefaultDialer.DialContext(ctx, "ws"+strings.TrimPrefix(s.media.url, "http")+path, header)
	if errors.Is(err, websocket.ErrBadHandshake) {
		return nil, statusError{path, resp.StatusCode}
	}
	if err != nil {
		return nil, err
	}
	return &stream{conn: conn, opened: time.Now()}, nil
}

// send has the media service listen to `a`. After an error the stream is of no more use.
func (s *stream) send(a audio) (out heard, err error) {
	_ = s.conn.SetWriteDeadline(time.Now().Add(mediaTimeout))
	_ = s.conn.SetReadDeadline(time.Now().Add(mediaTimeout))
	if err = s.conn.WriteJSON(a); err == nil {
		err = s.conn.ReadJSON(&out)
	}
	return out, err
}

func (s *stream) close() {
	bye := websocket.FormatCloseMessage(websocket.CloseNormalClosure, "")
	_ = s.conn.WriteControl(websocket.CloseMessage, bye, time.Now().Add(time.Second))
	_ = s.conn.Close()
}

// transcribe returns the utterance's text, encrypted for the encryption service.
func (s *services) transcribe(ctx context.Context, target string, u utterance) (string, error) {
	body := map[string]any{"sealed": target, "utterance": u.Sealed}
	if u.SkipMs > 0 {
		body["skipMs"] = u.SkipMs
	}
	var out struct {
		Status int
		Body   *string
	}
	err := retry(ctx, func() error {
		if err := s.once(ctx, s.gateway, "/deliver", 70*time.Second, body, &out); err != nil {
			return err
		}
		if out.Body == nil { // the recogniser's own refusal, e.g. 429
			return statusError{"/deliver: the recogniser", out.Status}
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return *out.Body, nil
}

func (s *services) caption(ctx context.Context, a *callAuth, text string, speaker speakerRef, at float64) (out captionAnswer, err error) {
	body := map[string]any{"text": text, "speaker": speaker, "at": at}
	err = s.toEncryption(ctx, a, "/caption", 10*time.Second, body, &out)
	return out, err
}

func (s *services) statePacket(ctx context.Context, a *callAuth, enabled bool) (packet, error) {
	var out struct{ Packet packet }
	err := s.toEncryption(ctx, a, "/state", 10*time.Second, map[string]any{"enabled": enabled}, &out)
	return out.Packet, err
}

func (s *services) updateTranscript(ctx context.Context, a *callAuth, stored []byte, entries []string) (out transcriptAnswer, err error) {
	body := map[string]any{"stored": stored, "entries": entries}
	err = s.toEncryption(ctx, a, "/transcript", 30*time.Second, body, &out)
	return out, err
}

type statusError struct {
	what   string
	status int
}

func (e statusError) Error() string { return fmt.Sprintf("%s answered %d", e.what, e.status) }

// post sends `in` and reads the answer into `out`, retrying what may pass later: network errors,
// 429, 5xx and the statuses in `alsoRetry`. Every route it is used for can be repeated safely.
func (s *services) post(ctx context.Context, to service, path string, timeout time.Duration, in, out any, alsoRetry ...int) error {
	return retry(ctx, func() error { return s.once(ctx, to, path, timeout, in, out) }, alsoRetry...)
}

func retry(ctx context.Context, do func() error, alsoRetry ...int) error {
	for attempt := 1; ; attempt++ {
		err := do()
		var status statusError
		final := errors.As(err, &status) && status.status < 500 && status.status != http.StatusTooManyRequests && !slices.Contains(alsoRetry, status.status)
		if err == nil || final || attempt == 4 || !sleep(ctx, time.Duration(attempt*attempt)*300*time.Millisecond) {
			return err
		}
	}
}

// sleep reports whether it slept the whole time: false when ctx ended first.
func sleep(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func (s *services) once(ctx context.Context, to service, path string, timeout time.Duration, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, to.url+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if to.header != "" {
		req.Header.Set(to.header, to.secret)
	}
	if to.session != "" {
		req.Header.Set("x-agent-session", to.session)
	}
	if to.scope != "" {
		req.Header.Set("x-scope-token", to.scope)
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, resp.Body) // so the connection can be used again
		return statusError{path, resp.StatusCode}
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}
