package colleague

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// fake is a service that records what it was sent and answers with `answer`.
type fake struct {
	mu   sync.Mutex
	got  []map[string]any
	srv  *httptest.Server
	conn *websocket.Conn
}

func (f *fake) record(m map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, m)
}

func (f *fake) kinds() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, m := range f.got {
		out = append(out, m["type"].(string))
	}
	return out
}

// socket serves one websocket, answering each message with what `answer` returns (nothing for nil).
func socket(t *testing.T, answer func(f *fake, m map[string]any) []any) *fake {
	f := &fake{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		f.mu.Lock()
		f.conn = conn
		f.mu.Unlock()
		for {
			var m map[string]any
			if conn.ReadJSON(&m) != nil {
				return
			}
			f.record(m)
			for _, a := range answer(f, m) {
				_ = conn.WriteJSON(a)
			}
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

// relay is a call with its Ming session and media service open, and Asha in control, without a room.
func relay(t *testing.T, media, gateway *fake, enc http.HandlerFunc) *call {
	encSrv := httptest.NewServer(enc)
	t.Cleanup(encSrv.Close)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	c := &call{
		id: "room-1", identity: Identity("j1"), ctx: ctx, events: make(chan any, 64),
		s: &services{
			http:       http.DefaultClient,
			media:      service{URL: media.srv.URL},
			gateway:    service{URL: gateway.srv.URL},
			encryption: service{URL: encSrv.URL},
		},
		sess:  session{CallKeyForMedia: "ENC:v1|tk-1|k", Grant: "1.g"},
		brain: brain{controller: &asha}, mic: &mic{}, speaker: &speaker{},
		cancelled: map[string]bool{}, pending: map[string][]string{},
	}
	c.mic.follow(&asha)
	if err := c.connect(voice{GatewayTicket: "1.t", MediaVoiceKey: "1.k"}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.hangUp)
	return c
}

// drain handles the call's events until `done` or a second has passed.
func drain(t *testing.T, c *call, done func() bool) {
	t.Helper()
	deadline := time.After(time.Second)
	// Messages sent without an answer (cancel, commit) reach a fake on its own goroutine: look again
	// now and then, not only after an event.
	look := time.NewTicker(5 * time.Millisecond)
	defer look.Stop()
	for !done() {
		select {
		case e := <-c.events:
			c.handle(e)
		case <-look.C:
		case <-deadline:
			t.Fatal("timed out")
		}
	}
}

func gatewayFake(t *testing.T) *fake {
	return socket(t, func(_ *fake, m map[string]any) []any {
		switch m["type"] {
		case "start":
			return []any{map[string]any{"type": "ready"}}
		case "commit":
			return []any{
				map[string]any{"type": "response_started", "responseId": "r1"},
				map[string]any{"type": "audio", "responseId": "r1", "seq": 0, "data": "o0", "samples": 480},
				map[string]any{"type": "line", "responseId": "r1", "data": "ENC:v1|tk-1|line"},
				map[string]any{"type": "response_done", "responseId": "r1", "cancelled": false},
			}
		}
		return nil
	})
}

func mediaFake(t *testing.T, heard map[string]any) *fake {
	return socket(t, func(_ *fake, m map[string]any) []any {
		switch m["type"] {
		case "start":
			return []any{map[string]any{"type": "started"}}
		case "hear":
			return []any{heard}
		case "say":
			return []any{map[string]any{"type": "frames", "frames": []string{"AQ=="}}}
		case "say_end":
			return []any{map[string]any{"type": "frames", "frames": []string{"Ag=="}}}
		}
		return []any{map[string]any{"type": "ok"}}
	})
}

func TestATurnGoesToMingAndItsReplyIsPlayed(t *testing.T) {
	gateway := gatewayFake(t)
	media := mediaFake(t, map[string]any{"type": "heard", "speaking": false, "turns": []any{
		map[string]any{"ms": 900, "chunks": []any{map[string]any{"seq": 0, "data": "c0"}, map[string]any{"seq": 1, "data": "c1"}}},
	}})
	c := relay(t, media, gateway, nil)
	_, gen := c.mic.target()
	c.mic.add(gen, 1, 960, []byte{1, 2, 3}, nil)
	c.tick()
	drain(t, c, func() bool { return len(c.kept) == 1 })

	if got := gateway.kinds(); !reflect.DeepEqual(got, []string{"start", "audio", "audio", "commit"}) {
		t.Fatalf("gateway got %v", got)
	}
	if gateway.got[1]["data"] != "c0" || gateway.got[2]["seq"] != float64(1) {
		t.Fatalf("the turn's chunks go as the media service sealed them: %v", gateway.got)
	}
	// The media service got the frame it was given, from a fresh start, then the reply.
	if got := media.kinds(); !reflect.DeepEqual(got, []string{"start", "hear", "say", "say_end"}) {
		t.Fatalf("media service got %v", got)
	}
	if media.got[1]["reset"] != true || media.got[1]["frames"].([]any)[0].(map[string]any)["payload"] != "AQID" {
		t.Fatalf("hear: %v", media.got[1])
	}
	if !reflect.DeepEqual(c.speaker.queue, [][]byte{{1}, {2}}) {
		t.Fatalf("the reply's frames are played in order: %v", c.speaker.queue)
	}
	if !reflect.DeepEqual(c.kept, []string{"ENC:v1|tk-1|line"}) || c.brain.replying != "" || c.brain.turns != 1 {
		t.Fatalf("kept %v, brain %+v", c.kept, c.brain)
	}
}

func TestTalkingOverTheColleagueStopsIt(t *testing.T) {
	gateway := gatewayFake(t)
	media := mediaFake(t, map[string]any{"type": "heard", "speaking": true, "turns": []any{}})
	c := relay(t, media, gateway, nil)
	c.fromGateway(fromGateway{Type: "response_started", ResponseID: "r1"})
	c.speaker.enqueue([][]byte{{9}})
	_, gen := c.mic.target()
	c.mic.add(gen, 1, 960, []byte{1}, nil)
	c.tick()
	drain(t, c, func() bool { return len(gateway.kinds()) == 2 && len(media.kinds()) == 3 })
	if gateway.kinds()[1] != "cancel" || media.kinds()[2] != "drop" || c.speaker.busy() {
		t.Fatalf("gateway %v, media %v, speaker %v", gateway.kinds(), media.kinds(), c.speaker.queue)
	}
	// Its late audio is not played, and nothing of it is kept.
	c.fromGateway(fromGateway{Type: "audio", ResponseID: "r1", Data: "late"})
	c.fromGateway(fromGateway{Type: "line", ResponseID: "r1", Data: "x"})
	c.fromGateway(fromGateway{Type: "response_done", ResponseID: "r1"})
	if c.speaker.busy() || len(c.kept) != 0 || len(media.kinds()) != 3 {
		t.Fatalf("late audio played (%v) or kept (%v)", c.speaker.queue, c.kept)
	}
}

func TestControlComesFromTheServerForThisColleague(t *testing.T) {
	me := Identity("j1")
	// Names are the room's, never the message's.
	names := func(id string) string { return map[string]string{"u1": "Asha", "u2": "Ravi"}[id] }
	msg := func(extra string) []byte {
		return []byte(`{"agent":"` + me + `","from":{"id":"u1"}` + extra + `}`)
	}
	m, ok := controlFor(msg(`,"type":"ai_control_transfer","new_controller_id":"u2"`), me)
	if !ok {
		t.Fatal("a transfer for this colleague is taken")
	}
	// Who sent it is the backend's word (their login); whom to is the message's; names are the room's.
	if got := intentOf(m, names); !reflect.DeepEqual(got, control{Kind: "transfer", From: asha, To: ravi}) {
		t.Fatalf("intent %+v", got)
	}
	for extra, kind := range map[string]string{
		`,"type":"ai_voice_toggle","enabled":true`: "voice_on",
		`,"type":"ai_voice_toggle"`:                "voice_off",
		`,"type":"ai_control_request"`:             "request",
	} {
		m, ok := controlFor(msg(extra), me)
		if got := intentOf(m, names).Kind; !ok || got != kind {
			t.Fatalf("%s: %s", extra, got)
		}
	}
	for name, payload := range map[string][]byte{
		"another agent's": []byte(`{"type":"ai_voice_toggle","enabled":true,"agent":"agent-voice-colleague-j2","from":{"id":"u1"}}`),
		"no sender":       []byte(`{"type":"ai_voice_toggle","enabled":true,"agent":"` + me + `"}`),
		"not control":     msg(`,"type":"chat","text":"hi"`),
		"not json":        []byte("hi"),
	} {
		if _, ok := controlFor(payload, me); ok {
			t.Fatalf("%s message taken", name)
		}
	}
}

func TestANewMingSessionIsToldWhatWasSaid(t *testing.T) {
	var asked map[string]any
	enc := func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&asked)
		_, _ = w.Write([]byte(`{"gatewayTicket":"2.t","mediaVoiceKey":"2.k"}`))
	}
	gateway, media := gatewayFake(t), mediaFake(t, nil)
	c := relay(t, media, gateway, enc)
	c.kept = []string{"ENC:v1|tk-1|a"}
	first := c.gen
	c.renew()
	drain(t, c, func() bool { return c.gen == first+1 })
	if asked["grant"] != "1.g" || !reflect.DeepEqual(asked["lines"], []any{"ENC:v1|tk-1|a"}) {
		t.Fatalf("renew asked %v", asked)
	}
	if c.broken || c.opening {
		t.Fatal("the new session replaces the old")
	}
	// Its ticket and K went to the gateway and the media service.
	if gateway.got[len(gateway.got)-1]["ticket"] != "2.t" || media.got[len(media.got)-1]["voiceKey"] != "2.k" {
		t.Fatalf("gateway %v, media %v", gateway.got, media.got)
	}
}

func TestTheMicrophoneEndsSpeechWhenItGoesQuiet(t *testing.T) {
	m := &mic{}
	m.follow(&asha)
	_, gen := m.target()
	if fs, end := m.take(); fs != nil || end {
		t.Fatal("nothing heard yet, nothing ends")
	}
	sif := []byte{0xff, 0xfe}
	m.add(gen, 1, 960, []byte{1}, sif)
	m.add(gen, 2, 1920, []byte{0, 0xff, 0xfe}, sif) // the server's own frame during a mute
	m.add(gen, 3, 2880, nil, sif)
	if fs, end := m.take(); len(fs) != 1 || end {
		t.Fatalf("%v %v", fs, end)
	}
	m.last = time.Now().Add(-2 * idleAfter)
	if _, end := m.take(); !end {
		t.Fatal("a quiet microphone ends the speech")
	}
	if _, end := m.take(); end {
		t.Fatal("once")
	}
	// Someone else in control: the old track's frames are not theirs.
	m.follow(&ravi)
	if m.add(gen, 4, 3840, []byte{1}, nil) {
		t.Fatal("an old generation's reader stops")
	}
}
