package transcriber

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/url"
	"time"

	"github.com/gorilla/websocket"
	"github.com/juspay/xyne-spaces/apps/call-agent-backend/agent"
)

// How long the media service may take over one message.
const mediaTimeout = 10 * time.Second

// services are the four services a call needs. What they exchange is encrypted for one another:
// the agent carries it and opens none of it.
type services struct {
	http                                *http.Client
	backend, media, gateway, encryption service
}

type service = agent.Service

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
type packet = agent.Packet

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
	backend.Session = token
	return s.post(ctx, backend, "/"+url.PathEscape(callID)+"/transcript-ready", 15*time.Second, report, nil)
}

// stream is one participant's connection to the media service, which keeps what it has heard there.
type stream struct {
	conn   *websocket.Conn
	opened time.Time
}

func (s *services) openStream(ctx context.Context, callID string) (*stream, error) {
	conn, err := agent.Dial(ctx, s.media, "/calls/"+url.PathEscape(callID)+"/audio", mediaTimeout)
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

func (s *stream) close() { agent.CloseSocket(s.conn) }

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
	err := agent.Retry(ctx, func() error {
		if err := agent.Once(ctx, s.http, s.gateway, "/deliver", 70*time.Second, body, &out); err != nil {
			return err
		}
		if out.Body == nil { // the recogniser's own refusal, e.g. 429
			return agent.StatusError{What: "/deliver: the recogniser", Status: out.Status}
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

// post sends `in` and reads the answer into `out`, retrying what may pass later (agent.Post).
func (s *services) post(ctx context.Context, to service, path string, timeout time.Duration, in, out any, alsoRetry ...int) error {
	return agent.Post(ctx, s.http, to, path, timeout, in, out, alsoRetry...)
}
