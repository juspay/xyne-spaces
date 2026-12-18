package main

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
	"time"
)

// services are the four services a call needs. What they exchange is encrypted for one another:
// the agent carries it and opens none of it.
type services struct {
	http                                *http.Client
	backend, media, gateway, encryption service
}

type service struct{ url, header, secret string }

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
}

// frame is one RTP packet's payload, still encrypted with the call key.
type frame struct {
	Seq     uint16 `json:"seq"`
	TS      uint32 `json:"ts"`
	Payload []byte `json:"payload"`
	arrived time.Time
}

// span is a stretch of speech in RTP timestamps, the end exclusive.
type span struct {
	Start uint32 `json:"start"`
	End   uint32 `json:"end"`
}

type speechRequest struct {
	Key    string  `json:"key"`
	State  string  `json:"state,omitempty"`
	Frames []frame `json:"frames"`
	End    bool    `json:"end"`
}

type speechAnswer struct {
	State  string `json:"state"`
	Speech []span `json:"speech"`
	Resume uint32 `json:"resume"`
	Keep   uint32 `json:"keep"`
}

type utteranceRequest struct {
	Key    string  `json:"key"`
	Frames []frame `json:"frames"`
	span
	Hints []string `json:"hints"`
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
	WrappedKey string          `json:"wrappedKey"`
}

// session opens the call for this job. A dispatch stays bound to the first public key that claims
// it, so each job brings its own; nothing is encrypted to it. The dispatch's record may land
// after the job does, hence the retries on 403.
func (s *services) session(ctx context.Context, callID, dispatchID string) (out session, err error) {
	claim := make([]byte, 32)
	rand.Read(claim)
	body := map[string]any{"dispatchId": dispatchID, "publicKey": claim, "keyRole": "media"}
	err = s.post(ctx, s.backend, "/"+url.PathEscape(callID)+"/session", 15*time.Second, body, &out, http.StatusForbidden)
	return out, err
}

func (s *services) transcriptReady(ctx context.Context, callID string, report map[string]any) error {
	return s.post(ctx, s.backend, "/"+url.PathEscape(callID)+"/transcript-ready", 15*time.Second, report, nil)
}

func (s *services) findSpeech(ctx context.Context, callID string, req speechRequest) (out speechAnswer, err error) {
	err = s.post(ctx, s.media, "/calls/"+url.PathEscape(callID)+"/speech", 10*time.Second, req, &out)
	return out, err
}

func (s *services) cutUtterance(ctx context.Context, callID string, req utteranceRequest) (string, error) {
	var out struct{ Utterance string }
	err := s.post(ctx, s.media, "/calls/"+url.PathEscape(callID)+"/utterance", 15*time.Second, req, &out)
	return out.Utterance, err
}

// transcribe returns the utterance's text, encrypted for the encryption service.
func (s *services) transcribe(ctx context.Context, target, utterance string) (string, error) {
	body := map[string]any{"sealed": target, "utterance": utterance}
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

func (s *services) caption(ctx context.Context, grant, text string, speaker speakerRef, at float64) (out captionAnswer, err error) {
	body := map[string]any{"grant": grant, "text": text, "speaker": speaker, "at": at}
	err = s.post(ctx, s.encryption, "/caption", 10*time.Second, body, &out)
	return out, err
}

func (s *services) statePacket(ctx context.Context, grant string, enabled bool) (packet, error) {
	var out struct{ Packet packet }
	err := s.post(ctx, s.encryption, "/state", 10*time.Second, map[string]any{"grant": grant, "enabled": enabled}, &out)
	return out.Packet, err
}

func (s *services) updateTranscript(ctx context.Context, grant string, stored []byte, entries []string) (out transcriptAnswer, err error) {
	body := map[string]any{"grant": grant, "stored": stored, "entries": entries}
	err = s.post(ctx, s.encryption, "/transcript", 30*time.Second, body, &out)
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
