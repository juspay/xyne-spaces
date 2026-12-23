package transcriber

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

// How long the gateway may take over one message, and to finish once a speech has ended.
const (
	sttWriteTimeout = 10 * time.Second
	sttFinishWithin = 30 * time.Second
	// A text of a replayed speech ending this soon after what was captioned is the same text.
	replaySlack = 300 * time.Millisecond
)

// chunk is the next piece of one speech, from the media service, for the gateway's stream of it.
type chunk struct {
	Start  uint32 `json:"start"`  // RTP timestamp the speech starts at
	Stream string `json:"stream"` // names the speech
	Seq    int    `json:"seq"`
	End    bool   `json:"end"`
	Sealed string `json:"sealed"`
	// With the last chunk: the whole speech as an utterance, for /deliver when its stream failed.
	Fallback string `json:"fallback"`
}

// sttOpen starts a stream at the gateway; sttChunk is each chunk after it.
type sttOpen struct {
	Sealed string `json:"sealed"` // the call's STT target
	Stream string `json:"stream"`
}

type sttChunk struct {
	Seq   int    `json:"seq"`
	End   bool   `json:"end"`
	Audio string `json:"audio"`
}

// sttResult is each message back: a final text, encrypted for the encryption service, or the end.
type sttResult struct {
	Text  string `json:"text"`
	EndMs int64  `json:"endMs"` // where in the speech the text ends
	Done  bool   `json:"done"`
	Error string `json:"error"`
}

// speechStream is one speech being transcribed as it goes. Only the track's listen uses it.
type speechStream struct {
	chunks    chan chunk
	cancel    context.CancelFunc
	dropped   bool // its later chunks are ignored
	at        time.Time
	captioned atomic.Int64 // UnixMilli this speech is captioned up to
}

// fallback is the whole speech for /deliver, which skips the part already captioned.
func (s *speechStream) fallback(sealed string) utterance {
	return utterance{Sealed: sealed, SkipMs: s.captioned.Load() - s.at.UnixMilli()}
}

// raise moves v up to `to`, never down.
func raise(v *atomic.Int64, to int64) {
	for old := v.Load(); old < to && !v.CompareAndSwap(old, to); old = v.Load() {
	}
}

// openSpeech streams one speech's chunks to the gateway and turns each final text into a caption.
// `heard` is the UnixMilli its speaker's speech is captioned up to. A stream cancelled before its
// last chunk is dropped: the next media stream sends that speech again from its start. A stream
// that failed sends the speech, from its last chunk, to /deliver, less what it already captioned.
func (c *call) openSpeech(speaker speakerRef, at time.Time, heard *atomic.Int64) *speechStream {
	ctx, cancel := context.WithCancel(c.ctx)
	s := &speechStream{chunks: make(chan chunk, 64), cancel: cancel, at: at}
	// Read now, in speech order: a later speech's texts must not hide this one's.
	covered := heard.Load()
	s.captioned.Store(max(covered, at.UnixMilli()))
	c.working.Go(func() {
		defer cancel()
		fallback, err := c.streamSpeech(ctx, s, speaker, covered, heard)
		if err == nil || ctx.Err() != nil {
			return
		}
		slog.Warn("speech_stream_failed", "call_id", c.id, "error", err)
		for fallback == "" {
			select {
			case ch, ok := <-s.chunks:
				if !ok {
					return
				}
				fallback = ch.Fallback
			case <-ctx.Done():
				return
			}
		}
		c.transcribe(speaker, s.fallback(fallback), at)
	})
	return s
}

// streamSpeech returns the last chunk's fallback once it was sent.
func (c *call) streamSpeech(ctx context.Context, s *speechStream, speaker speakerRef, covered int64, heard *atomic.Int64) (fallback string, err error) {
	var first chunk
	select {
	case first = <-s.chunks:
	case <-ctx.Done():
		return "", nil
	}
	conn, err := c.services.dialSTT(ctx)
	if err != nil {
		return "", err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if err := writeJSON(conn, sttOpen{Sealed: c.session.STTTarget, Stream: first.Stream}); err != nil {
		return "", err
	}

	results := make(chan error, 1)
	var ended atomic.Int64 // UnixMilli of the last chunk, once sent
	go func() { results <- c.readSTT(conn, speaker, s, covered, heard, &ended) }()
	for ch := first; ; {
		if err := writeJSON(conn, sttChunk{Seq: ch.Seq, End: ch.End, Audio: ch.Sealed}); err != nil {
			// The gateway's own reason, when it sent one before closing.
			select {
			case gatewayErr := <-results:
				if gatewayErr != nil {
					err = gatewayErr
				}
			case <-time.After(time.Second):
			}
			return "", err
		}
		if ch.End {
			now := time.Now()
			ended.Store(now.UnixMilli())
			_ = conn.SetReadDeadline(now.Add(sttFinishWithin))
			return ch.Fallback, <-results
		}
		select {
		case ch = <-s.chunks:
		case err := <-results:
			if err == nil {
				err = errors.New("gateway: done before the speech ended")
			}
			return "", err
		case <-ctx.Done():
			return "", nil // cancelled: the speech comes again
		}
	}
}

// readSTT publishes each final text the gateway sends, until it says the stream is done. Each is
// timed from where it starts in the speech; one that `covered` (what was captioned when the speech
// opened) already holds, as when the speech is sent again after its media stream was lost, is skipped.
func (c *call) readSTT(conn *websocket.Conn, speaker speakerRef, s *speechStream, covered int64, heard, ended *atomic.Int64) error {
	from := s.at.UnixMilli() // where the next text starts
	for {
		var r sttResult
		if err := conn.ReadJSON(&r); err != nil {
			return err
		}
		switch {
		case r.Error != "":
			return errors.New("gateway: " + r.Error)
		case r.Done:
			if e := ended.Load(); e != 0 {
				slog.Info("utterance_transcribed", "call_id", c.id, "after_end_ms", time.Now().UnixMilli()-e)
			}
			return nil
		case r.Text != "":
			start, end := from, s.at.UnixMilli()+r.EndMs
			if r.EndMs > 0 {
				from = end
				if end <= covered+replaySlack.Milliseconds() {
					continue
				}
			}
			caption, err := c.services.caption(c.ctx, c.session.Grant, r.Text, speaker, float64(start)/1000)
			if err != nil {
				return err
			}
			if r.EndMs > 0 {
				raise(heard, end)
				raise(&s.captioned, end)
			}
			if caption.Packet != nil {
				c.transcript.add(caption.Entry)
				c.publish(*caption.Packet)
			}
		}
	}
}

func (s *services) dialSTT(ctx context.Context) (conn *websocket.Conn, err error) {
	const path = "/stt/stream"
	err = retry(ctx, func() error {
		dial, cancel := context.WithTimeout(ctx, sttWriteTimeout)
		defer cancel()
		var resp *http.Response
		conn, resp, err = websocket.DefaultDialer.DialContext(dial, "ws"+strings.TrimPrefix(s.gateway.url, "http")+path, nil)
		if errors.Is(err, websocket.ErrBadHandshake) {
			return statusError{path, resp.StatusCode}
		}
		return err
	})
	return conn, err
}

func writeJSON(conn *websocket.Conn, v any) error {
	_ = conn.SetWriteDeadline(time.Now().Add(sttWriteTimeout))
	return conn.WriteJSON(v)
}
