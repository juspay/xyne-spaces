package transcriber

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	// A batch is a tenth of a second of a few voices; the first message holds the session.
	maxMeetingMessage = 4 << 20
	// The gateway answers pings; one that does not for this long is gone.
	gatewayGoneAfter = 45 * time.Second
	pingEvery        = 15 * time.Second
)

// Meetings transcribes Google Meet meetings. The gateway's Meet relay connects for each one and sends
// its audio, encrypted with the call key, and who Meet shows speaking (the messages are described in
// the gateway's src/meet/feed.rs). Closing the connection normally tells it that the transcript is
// stored; after any other end it connects again and goes on.
type Meetings struct {
	transcriber *Transcriber
	shutdown    context.Context
	token       string
	slots       chan struct{}
	running     sync.WaitGroup
}

// Meetings serves up to `most` meetings at a time to whoever has `token`; nobody when it is empty.
func (t *Transcriber) Meetings(shutdown context.Context, token string, most int) *Meetings {
	return &Meetings{transcriber: t, shutdown: shutdown, token: token, slots: make(chan struct{}, most)}
}

// Wait returns when, after the shutdown, every meeting has stored what it had in hand.
func (m *Meetings) Wait() { m.running.Wait() }

func (m *Meetings) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	given := []byte(r.Header.Get("Authorization"))
	if m.token == "" || subtle.ConstantTimeCompare(given, []byte("Bearer "+m.token)) != 1 {
		http.Error(rw, "unauthorized", http.StatusUnauthorized)
		return
	}
	m.running.Add(1)
	defer m.running.Done()
	select {
	case m.slots <- struct{}{}:
		defer func() { <-m.slots }()
	default:
		http.Error(rw, "full", http.StatusServiceUnavailable)
		return
	}
	if m.shutdown.Err() != nil {
		http.Error(rw, "shutting down", http.StatusServiceUnavailable)
		return
	}
	conn, err := (&websocket.Upgrader{}).Upgrade(rw, r, nil)
	if err != nil {
		return // Upgrade has answered
	}
	defer conn.Close()
	id := r.PathValue("callId")
	code := websocket.CloseNormalClosure
	if err := m.transcribe(conn, id); err != nil {
		slog.Error("meeting_not_finished", "call_id", id, "error", err)
		code = websocket.CloseInternalServerErr
	}
	hangUp(conn, code)
}

func hangUp(conn *websocket.Conn, code int) {
	_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(code, ""), time.Now().Add(time.Second))
}

var errMeetingGoesOn = errors.New("the connection ended before the meeting")

// transcribe works on the meeting until it is over and its transcript stored: then it returns nil.
func (m *Meetings) transcribe(conn *websocket.Conn, id string) error {
	conn.SetReadLimit(maxMeetingMessage)
	alive := func(string) error { return conn.SetReadDeadline(time.Now().Add(gatewayGoneAfter)) }
	_ = alive("")
	conn.SetPongHandler(alive)
	var first meetingMessage
	if err := conn.ReadJSON(&first); err != nil || first.Session == nil {
		return fmt.Errorf("no session: %w", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c, err := m.transcriber.open(ctx, id, *first.Session)
	if err != nil {
		return err
	}
	meeting := &meeting{call: c}
	c.names = meeting.voices.names
	c.enabled.Store(true)
	slog.Info("meeting_joined", "call_id", id, "resumed", c.transcript.stored != nil)

	// At a shutdown the gateway is sent to another agent at once; this one finishes what it has.
	defer context.AfterFunc(m.shutdown, func() {
		hangUp(conn, websocket.CloseGoingAway)
		conn.Close()
	})()
	go ping(ctx, conn)
	ended := make(chan bool, 1)
	go func() {
		meeting.take(first)
		ended <- meeting.read(conn)
	}()
	over, err := c.run(m.shutdown, ended, cancel)
	if err == nil && !over {
		return errMeetingGoesOn
	}
	return err
}

func ping(ctx context.Context, conn *websocket.Conn) {
	for sleep(ctx, pingEvery) {
		if conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)) != nil {
			return
		}
	}
}

// meetingMessage is one from the gateway: the first has the session, the last says it is over.
type meetingMessage struct {
	Session *session        `json:"session"`
	At      int64           `json:"at"` // when the rest came, Unix milliseconds
	Frames  []meetingFrame  `json:"frames"`
	Speaker json.RawMessage `json:"speaker"` // absent: as before; null: nobody
	People  []string        `json:"people"`  // absent: as before
	Over    bool            `json:"over"`
}

type meetingFrame struct {
	frame
	SSRC   uint32  `json:"ssrc"`   // the stream it came on: Meet mixes whoever speaks into a few
	Source *uint32 `json:"source"` // whose voice it is (the packet's CSRC)
}

// meeting is one connection's part of a Google Meet meeting.
type meeting struct {
	call   *call
	voices voices
	tracks map[string]*track
}

// read takes what the gateway sends; true when that was all of the meeting.
func (m *meeting) read(conn *websocket.Conn) (over bool) {
	for {
		var message meetingMessage
		if err := conn.ReadJSON(&message); err != nil {
			slog.Warn("meeting_connection_lost", "call_id", m.call.id, "error", err)
			return false
		}
		if message.Over {
			return true
		}
		_ = conn.SetReadDeadline(time.Now().Add(gatewayGoneAfter))
		m.take(message)
	}
}

func (m *meeting) take(message meetingMessage) {
	at := time.UnixMilli(message.At)
	if message.At == 0 {
		at = time.Now()
	}
	var speaker *person
	if message.Speaker != nil && json.Unmarshal(message.Speaker, &speaker) == nil {
		m.voices.show(speaker, at)
	}
	if message.People != nil {
		m.voices.meet(message.People)
	}
	for _, f := range message.Frames {
		if t := m.track(f); t != nil {
			f.arrived = at
			t.hear(f.frame)
		}
	}
	m.voices.reach(at)
}

// track is where a frame belongs: one voice on one stream.
func (m *meeting) track(f meetingFrame) *track {
	id := fmt.Sprint(f.SSRC)
	voice := f.SSRC
	if f.Source != nil {
		voice = *f.Source
		id += fmt.Sprintf("/%d", voice)
	}
	if t := m.tracks[id]; t != nil {
		return t
	}
	t := m.call.follow(id, func(since time.Time) speakerRef { return m.voices.of(voice, f.Source != nil, since) })
	if t != nil {
		if m.tracks == nil {
			m.tracks = map[string]*track{}
		}
		m.tracks[id] = t
	}
	return t
}
