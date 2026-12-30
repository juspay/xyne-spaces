package transcriber

import (
	"context"
	"crypto/subtle"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	// How long the backend has to send `start` once connected.
	startWithin = 15 * time.Second
	// A connection that says nothing for this long, pings included, is gone.
	silentFor = 90 * time.Second
	// The largest message the backend relays: 200 ms of frames, with room for a resend.
	maxMessage = 1 << 20
	// How far audio may run ahead of the clock: the minute a browser holds while it reconnects and
	// then sends at once, and what is said meanwhile.
	maxResent = 75 * time.Second
	// The oldest audio may be on arrival; a larger age is a mistake.
	maxAge = 10 * time.Minute
)

// A recording's id: it goes into logs and other services' paths.
var recordingID = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// socketMessage is what the backend sends over a recording's socket.
type socketMessage struct {
	Type    string     `json:"type"`             // start | frames | stop
	Ticket  string     `json:"ticket,omitempty"` // start: the backend's ticket for /session
	Speaker speakerRef `json:"speaker,omitzero"` // start: who is recording
	ID      int64      `json:"id,omitempty"`     // frames: acknowledged once they are taken
	Age     int64      `json:"age,omitempty"`    // frames: ms since they were recorded
	Frames  []frame    `json:"frames,omitempty"` // frames: after the last message's
}

// Recordings serves GET /recordings/{callId}: one Scribe recording's audio, which the backend relays
// from the recorder's browser instead of a LiveKit room. `reserve` holds a place among the calls
// this pod takes; none left answers 503, and the backend tries another pod.
func (t *Transcriber) Recordings(shutdown context.Context, key string, reserve func() (release func(), ok bool)) http.Handler {
	upgrader := websocket.Upgrader{ReadBufferSize: 64 << 10, WriteBufferSize: 16 << 10}
	return http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("x-api-key")), []byte(key)) != 1 {
			http.Error(rw, "unauthorized", http.StatusUnauthorized)
			return
		}
		callID := strings.TrimPrefix(r.URL.Path, "/recordings/")
		if !recordingID.MatchString(callID) {
			http.NotFound(rw, r)
			return
		}
		if shutdown.Err() != nil {
			http.Error(rw, "stopping", http.StatusServiceUnavailable)
			return
		}
		release, ok := reserve()
		if !ok {
			http.Error(rw, "full", http.StatusServiceUnavailable)
			return
		}
		defer release()
		conn, err := upgrader.Upgrade(rw, r, nil)
		if err != nil {
			return // the upgrader answered
		}
		defer conn.Close()
		if err := t.record(shutdown, callID, conn); err != nil {
			slog.Error("recording_failed", "call_id", callID, "error", err)
		}
	})
}

// record transcribes the recording on `conn` until the backend says stop, the connection is lost or
// the pod stops. Only after a stop is the transcript reported ready; otherwise the backend connects
// again, to any pod, and that agent continues from what this one stored.
func (t *Transcriber) record(shutdown context.Context, callID string, conn *websocket.Conn) error {
	conn.SetReadLimit(maxMessage)
	_ = conn.SetReadDeadline(time.Now().Add(startWithin))
	var start socketMessage
	if err := conn.ReadJSON(&start); err != nil {
		return err
	}
	if start.Type != "start" || start.Ticket == "" {
		return errors.New("the first message is not a start")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &socket{conn: conn}
	c, err := t.start(ctx, callID, start.Ticket, s)
	if err != nil {
		return err
	}
	c.enabled.Store(true) // a recording has no host to turn it off
	if err := s.send(map[string]string{"type": "ready"}); err != nil {
		return err // the call has nothing yet to store
	}
	// Only now: a track listens until the call ends it, which only `run` does.
	speaker := start.Speaker
	tr := c.listen("recorder", func() speakerRef { return speaker })
	left := make(chan bool, 1)
	go s.serve(tr, left)
	slog.Info("recording_joined", "call_id", callID, "resumed", c.transcript.stored != nil)

	over, err := c.run(shutdown, cancel, left, nil, nil)
	if err == nil && over {
		err = s.send(map[string]string{"type": "done"})
	}
	return err
}

// socket is a recording's connection to the backend.
type socket struct {
	conn *websocket.Conn
	mu   sync.Mutex // one writer at a time
}

// serve reads the recording, tells `left` how it ended, and then answers pings until the connection
// closes: the backend takes an agent that does not for a dead one, while the last words are transcribed.
func (s *socket) serve(tr *track, left chan<- bool) {
	left <- s.read(tr)
	for {
		if _, _, err := s.conn.NextReader(); err != nil {
			return
		}
	}
}

// read hands the frames the backend sends to `tr` until it says stop (true) or the connection is
// lost (false).
func (s *socket) read(tr *track) bool {
	alive := func(string) error { return s.conn.SetReadDeadline(time.Now().Add(silentFor)) }
	s.conn.SetPingHandler(func(data string) error {
		_ = alive(data)
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.conn.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(time.Second))
	})
	p := pace{last: frame{arrived: time.Now()}, limit: maxResent}
	for {
		_ = alive("")
		var m socketMessage
		if err := s.conn.ReadJSON(&m); err != nil {
			return false
		}
		switch m.Type {
		case "frames":
			now := time.Now()
			age := min(max(time.Duration(m.Age)*time.Millisecond, 0), maxAge)
			taken := true
			for _, f := range m.Frames {
				f.arrived, f.spoken = now, now.Add(-age)
				taken = tr.take(&p, f) && taken
			}
			// Not taken: this agent is leaving, and the backend sends them to the next.
			if taken && s.send(map[string]any{"type": "ack", "id": m.ID}) != nil {
				return false
			}
		case "stop":
			return true
		}
	}
}

func (s *socket) publishPacket(p packet) error {
	return s.send(map[string]any{"type": "packet", "packet": p})
}

func (s *socket) send(v any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return s.conn.WriteJSON(v)
}
