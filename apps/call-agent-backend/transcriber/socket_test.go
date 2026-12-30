package transcriber

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestRecordingsRefusesWrongKeyBadPathAndAFullPod(t *testing.T) {
	full := func() (func(), bool) { return nil, false }
	free := func() (func(), bool) { return func() {}, true }
	cases := []struct {
		name, key, path string
		reserve         func() (func(), bool)
		want            int
	}{
		{"wrong key", "nope", "/recordings/rec-1", free, http.StatusUnauthorized},
		{"no call", "k", "/recordings/", free, http.StatusNotFound},
		{"nested path", "k", "/recordings/a/b", free, http.StatusNotFound},
		{"a line break", "k", "/recordings/a%0Ab", free, http.StatusNotFound},
		{"full", "k", "/recordings/rec-1", full, http.StatusServiceUnavailable},
	}
	for _, tc := range cases {
		h := (&Transcriber{}).Recordings(context.Background(), "k", tc.reserve)
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		req.Header.Set("x-api-key", tc.key)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, rec.Code, tc.want)
		}
	}
}

func TestRecordingsRefusesOnceStopping(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	reserved := false
	h := (&Transcriber{}).Recordings(ctx, "k", func() (func(), bool) { reserved = true; return func() {}, true })
	req := httptest.NewRequest(http.MethodGet, "/recordings/rec-1", nil)
	req.Header.Set("x-api-key", "k")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable || reserved {
		t.Fatalf("%d, reserved %v", rec.Code, reserved)
	}
}

// pair connects a client to a server-side socket, which `serve` reads.
func pair(t *testing.T, serve func(*socket)) *websocket.Conn {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(rw, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		serve(&socket{conn: conn})
	}))
	t.Cleanup(srv.Close)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func TestSocketFramesReachTheTrackAndStopEndsTheRecording(t *testing.T) {
	tr := testTrack(nil)
	done := make(chan bool, 1)
	client := pair(t, func(srv *socket) { done <- srv.read(tr) })

	frames := []frame{{Seq: 1, TS: 960, Payload: []byte{1}}, {Seq: 2, TS: 1920, Payload: []byte{2}}}
	if err := client.WriteJSON(socketMessage{Type: "frames", Frames: frames}); err != nil {
		t.Fatal(err)
	}
	if err := client.WriteJSON(socketMessage{Type: "stop"}); err != nil {
		t.Fatal(err)
	}
	select {
	case over := <-done:
		if !over {
			t.Fatal("a stop is the end of the recording")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("read never returned")
	}
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if got := timestamps(tr.frames); !slices.Equal(got, []int{1, 2}) || !slices.Equal(tr.frames[1].Payload, []byte{2}) {
		t.Fatal(got)
	}
}

func TestALostSocketIsNotTheEndOfTheRecording(t *testing.T) {
	done := make(chan bool, 1)
	client := pair(t, func(srv *socket) { done <- srv.read(testTrack(nil)) })
	client.Close()
	select {
	case over := <-done:
		if over {
			t.Fatal("a lost connection must leave the recording to the next agent")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("read never returned")
	}
}

func TestCaptionsGoBackOnTheSocket(t *testing.T) {
	sent := make(chan struct{})
	client := pair(t, func(srv *socket) {
		_ = srv.publishPacket(packet{IV: []byte{1}, Value: []byte{2}})
		<-sent
	})
	var got struct {
		Type   string
		Packet packet
	}
	if err := client.ReadJSON(&got); err != nil {
		t.Fatal(err)
	}
	close(sent)
	if got.Type != "packet" || !slices.Equal(got.Packet.IV, []byte{1}) || !slices.Equal(got.Packet.Value, []byte{2}) {
		t.Fatalf("%+v", got)
	}
}

// backlog is `seconds` of audio in the browser's 200 ms batches, sent at once after a reconnect.
func backlog(seconds int) []socketMessage {
	out := make([]socketMessage, seconds*5)
	for i := range out {
		out[i] = socketMessage{Type: "frames", ID: int64(i + 1), Age: int64((len(out) - i) * 200)}
		for n := i * 10; n < (i+1)*10; n++ {
			out[i].Frames = append(out[i].Frames, frame{Seq: uint16(n), TS: uint32(n * 960), Payload: []byte{1}})
		}
	}
	return out
}

func TestAReconnectsBacklogIsKeptAcknowledgedAndTimedAsSpoken(t *testing.T) {
	tr := testTrack(nil)
	client := pair(t, func(srv *socket) { srv.read(tr) })
	const seconds = 60
	started := time.Now()
	for _, m := range backlog(seconds) {
		if err := client.WriteJSON(m); err != nil {
			t.Fatal(err)
		}
		var ack struct {
			Type string
			ID   int64
		}
		if err := client.ReadJSON(&ack); err != nil || ack.Type != "ack" || ack.ID != m.ID {
			t.Fatalf("%+v %v", ack, err)
		}
	}
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if len(tr.frames) != seconds*50 {
		t.Fatalf("%d of %d frames kept", len(tr.frames), seconds*50)
	}
	if ago := started.Sub(tr.said(0)); ago < (seconds-2)*time.Second || ago > (seconds+2)*time.Second {
		t.Fatalf("the first word was said %v ago", ago)
	}
}

func TestAudioStillMayNotRunAwayFromTheClock(t *testing.T) {
	p, kept := pace{last: frame{arrived: time.Now()}, limit: maxResent}, 0
	now := time.Now()
	for n := range 200 * 50 {
		if p.allows(frame{TS: uint32(n * 960), arrived: now}) {
			kept++
		}
	}
	if kept > int(maxResent/(20*time.Millisecond))+1 { // the first is free
		t.Fatalf("%d frames at once", kept)
	}
}

func TestALeavingAgentDoesNotAcknowledge(t *testing.T) {
	tr := testTrack(nil)
	tr.over = true
	done := make(chan bool, 1)
	client := pair(t, func(srv *socket) { done <- srv.read(tr) })
	if err := client.WriteJSON(backlog(1)[0]); err != nil {
		t.Fatal(err)
	}
	if err := client.WriteJSON(socketMessage{Type: "stop"}); err != nil {
		t.Fatal(err)
	}
	<-done
	_ = client.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, data, err := client.ReadMessage(); err == nil {
		t.Fatalf("answered %s", data)
	}
}

// recorder stands in for the services of a whole recording: what the backend's `stop` leads to.
func recorder(t *testing.T) *services {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) {
		rw.Header().Set("Content-Type", "application/json")
		_, _ = rw.Write([]byte("{}"))
	}))
	t.Cleanup(srv.Close)
	s := service{url: srv.URL}
	return newServices(s, s, s, s)
}

func TestOnlyARecordingThatEndedIsOver(t *testing.T) {
	stopping, stop := context.WithCancel(context.Background())
	stop()
	for name, tc := range map[string]struct {
		shutdown context.Context
		stopped  bool
		want     bool
	}{
		"a stop":          {context.Background(), true, true},
		"the pod leaving": {stopping, false, false},
	} {
		s := recorder(t)
		c := &call{id: "rec-1", services: s, ctx: context.Background(), out: &discard{}, auth: testAuth("rec-1"), transcript: &transcript{services: s}}
		left := make(chan bool, 1)
		if tc.stopped {
			left <- true
		}
		over, err := c.run(tc.shutdown, func() {}, left, nil, nil)
		if err != nil || over != tc.want {
			t.Errorf("%s: over %v, %v", name, over, err)
		}
	}
}

type discard struct{}

func (*discard) publishPacket(packet) error { return nil }

func TestPingsAreAnsweredAfterAStop(t *testing.T) {
	left := make(chan bool, 1)
	client := pair(t, func(srv *socket) { srv.serve(testTrack(nil), left) })
	if err := client.WriteJSON(socketMessage{Type: "stop"}); err != nil {
		t.Fatal(err)
	}
	if over := <-left; !over {
		t.Fatal("a stop is the end of the recording")
	}
	pong := make(chan struct{}, 1)
	client.SetPongHandler(func(string) error { pong <- struct{}{}; return nil })
	go func() { _, _, _ = client.ReadMessage() }()
	if err := client.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-pong:
	case <-time.After(5 * time.Second):
		t.Fatal("no answer while the last words are transcribed")
	}
}
