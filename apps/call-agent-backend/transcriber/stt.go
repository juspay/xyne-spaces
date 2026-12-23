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
)

// chunk is the next piece of one speech, from the media service, for the gateway's stream of it.
type chunk struct {
	Start  uint32 `json:"start"`  // RTP timestamp the speech starts at
	Stream string `json:"stream"` // names the speech
	Seq    int    `json:"seq"`
	End    bool   `json:"end"`
	Sealed string `json:"sealed"`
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
	Done  bool   `json:"done"`
	Error string `json:"error"`
}

// speechStream is one speech being transcribed as it goes. Only the track's listen uses it.
type speechStream struct {
	chunks  chan chunk
	cancel  context.CancelFunc
	dropped bool // its later chunks are ignored
}

// openSpeech streams one speech's chunks to the gateway and turns each final text into a caption.
// A stream cancelled before its last chunk is dropped there: the media service sends that speech
// again, whole, under a new name.
func (c *call) openSpeech(speaker speakerRef, at time.Time) *speechStream {
	ctx, cancel := context.WithCancel(c.ctx)
	s := &speechStream{chunks: make(chan chunk, 64), cancel: cancel}
	c.working.Go(func() {
		defer cancel()
		if err := c.streamSpeech(ctx, s.chunks, speaker, float64(at.UnixMilli())/1000); err != nil && ctx.Err() == nil {
			slog.Error("utterance_lost", "call_id", c.id, "error", err)
		}
	})
	return s
}

func (c *call) streamSpeech(ctx context.Context, chunks <-chan chunk, speaker speakerRef, at float64) error {
	var first chunk
	select {
	case first = <-chunks:
	case <-ctx.Done():
		return nil
	}
	conn, err := c.services.dialSTT(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if err := writeJSON(conn, sttOpen{Sealed: c.session.STTTarget, Stream: first.Stream}); err != nil {
		return err
	}

	results := make(chan error, 1)
	var ended atomic.Int64 // UnixMilli of the last chunk, once sent
	go func() { results <- c.readSTT(conn, speaker, at, &ended) }()
	for ch, ok := first, true; ok; ch, ok = <-chunks {
		if err := writeJSON(conn, sttChunk{Seq: ch.Seq, End: ch.End, Audio: ch.Sealed}); err != nil {
			return err
		}
		if ch.End {
			now := time.Now()
			ended.Store(now.UnixMilli())
			_ = conn.SetReadDeadline(now.Add(sttFinishWithin))
			break
		}
	}
	if ended.Load() == 0 {
		return nil // cancelled: the speech comes again
	}
	return <-results
}

// readSTT publishes each final text the gateway sends, until it says the stream is done.
func (c *call) readSTT(conn *websocket.Conn, speaker speakerRef, at float64, ended *atomic.Int64) error {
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
			caption, err := c.services.caption(c.ctx, c.session.Grant, r.Text, speaker, at)
			if err != nil {
				return err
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
