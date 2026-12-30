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
	gone chan struct{} // closed once the colleague has closed its first socket
	once sync.Once
	// answers: the media fake's companion, the encryption service's /voice (Ming's answers).
	answers *fake
}

func (f *fake) record(m map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, m)
}

// all is what it was sent so far.
func (f *fake) all() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.got...)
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
	f := &fake{gone: make(chan struct{})}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer f.once.Do(func() { close(f.gone) })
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
	c := idle(t, media, gateway, enc)
	c.brain.controller = &asha
	c.mic.follow(&asha)
	if err := c.connect(voice{GatewayTicket: "1.t"}); err != nil {
		t.Fatal(err)
	}
	return c
}

// idle is a call with no Ming session yet and nobody in control, without a room.
func idle(t *testing.T, media, gateway *fake, enc http.HandlerFunc) *call {
	mux := http.NewServeMux()
	if media.answers != nil {
		mux.Handle("/voice", media.answers.srv.Config.Handler)
	}
	if enc != nil {
		mux.Handle("/", enc)
	}
	encSrv := httptest.NewServer(mux)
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
		sess: session{CallKeyForMedia: "ENC:v1|tk-1|k", Grant: "1.g"},
		mic:  &mic{}, speaker: &speaker{}, broken: true,
		cancelled: map[string]bool{}, pending: map[string][]string{},
	}
	c.first = &voice{GatewayTicket: "1.t"}
	t.Cleanup(func() { c.close(cancel) })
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
			return []any{map[string]any{"type": "ready", "streamId": "s-" + m["ticket"].(string)}}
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

// mediaFake is the media service (turns), with the encryption service's answers socket beside it.
func mediaFake(t *testing.T, heard map[string]any) *fake {
	f := socket(t, func(_ *fake, m map[string]any) []any {
		switch m["type"] {
		case "start":
			return []any{map[string]any{"type": "started"}}
		case "hear":
			return []any{heard}
		}
		return []any{map[string]any{"type": "error", "error": "not the media service's"}}
	})
	f.answers = socket(t, func(_ *fake, m map[string]any) []any {
		switch m["type"] {
		case "start":
			return []any{map[string]any{"type": "started"}}
		case "say":
			return []any{map[string]any{"type": "frames", "frames": []string{"AQ=="}}}
		case "say_end":
			return []any{map[string]any{"type": "frames", "frames": []string{"Ag=="}}}
		}
		return []any{map[string]any{"type": "ok"}}
	})
	return f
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

	// Ming is told who talks with it, then hears the turn.
	if got := gateway.kinds(); !reflect.DeepEqual(got, []string{"start", "present", "audio", "audio", "commit"}) {
		t.Fatalf("gateway got %v", got)
	}
	if gateway.all()[1]["name"] != "Asha" || gateway.all()[2]["data"] != "c0" || gateway.all()[3]["seq"] != float64(1) {
		t.Fatalf("the turn's chunks go as the media service sealed them: %v", gateway.all())
	}
	// The media service got the frame it was given, from a fresh start, for the gateway's stream.
	if got := media.kinds(); !reflect.DeepEqual(got, []string{"start", "hear"}) || media.all()[0]["stream"] != "s-1.t" {
		t.Fatalf("media service got %v", media.all())
	}
	if media.all()[1]["reset"] != true || media.all()[1]["frames"].([]any)[0].(map[string]any)["payload"] != "AQID" {
		t.Fatalf("hear: %v", media.all()[1])
	}
	// The reply went to the encryption service, with the grant, for the same stream.
	answers := media.answers.all()
	if got := media.answers.kinds(); !reflect.DeepEqual(got, []string{"start", "say", "say_end"}) || answers[0]["grant"] != "1.g" || answers[0]["stream"] != "s-1.t" || answers[1]["data"] != "o0" {
		t.Fatalf("encryption service got %v", answers)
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
	drain(t, c, func() bool { return len(gateway.kinds()) == 3 && len(media.answers.kinds()) == 2 })
	if gateway.kinds()[2] != "cancel" || media.answers.kinds()[1] != "drop" || c.speaker.busy() {
		t.Fatalf("gateway %v, answers %v, speaker %v", gateway.kinds(), media.answers.kinds(), c.speaker.queue)
	}
	// Its late audio is not played, and nothing of it is kept.
	c.fromGateway(fromGateway{Type: "audio", ResponseID: "r1", Data: "late"})
	c.fromGateway(fromGateway{Type: "line", ResponseID: "r1", Data: "x"})
	c.fromGateway(fromGateway{Type: "response_done", ResponseID: "r1"})
	if c.speaker.busy() || len(c.kept) != 0 || len(media.answers.kinds()) != 2 {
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
		_, _ = w.Write([]byte(`{"gatewayTicket":"2.t"}`))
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
	// Its ticket went to the gateway, and its stream to the media service and the encryption service.
	drain(t, c, func() bool { return len(gateway.kinds()) == 4 })
	lastStart := func(f *fake) any { all := f.all(); return all[len(all)-1]["stream"] }
	if got := gateway.all(); got[2]["ticket"] != "2.t" || got[3]["type"] != "present" || lastStart(media) != "s-2.t" || lastStart(media.answers) != "s-2.t" {
		t.Fatalf("gateway %v, media %v, answers %v", gateway.all(), media.all(), media.answers.all())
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

func TestMingOpensWhenSomeoneFirstTakesControlAndGreetsThem(t *testing.T) {
	gateway, media := gatewayFake(t), mediaFake(t, nil)
	c := idle(t, media, gateway, nil)
	c.tick()
	if c.opening || len(gateway.kinds()) != 0 {
		t.Fatal("nothing opens while nobody has control")
	}
	// Asha took control before the session was open: her greeting waits for it.
	c.brain.controller = &asha
	c.do([]any{greet{"Asha", ""}})
	c.tick()
	drain(t, c, func() bool { return c.gateway != nil && len(gateway.kinds()) == 2 })
	if got := gateway.kinds(); !reflect.DeepEqual(got, []string{"start", "greet"}) || gateway.all()[1]["name"] != "Asha" {
		t.Fatalf("gateway got %v", gateway.all())
	}
	if c.first != nil || c.requested.IsZero() {
		t.Fatal("the session's own Ming session is used once, and the greeting is a reply asked for")
	}
}

func TestAFailedSessionIsTriedAgainLaterEachTime(t *testing.T) {
	c := idle(t, mediaFake(t, nil), gatewayFake(t), nil)
	for _, want := range []time.Duration{5 * time.Second, 10 * time.Second, 20 * time.Second, 40 * time.Second, 80 * time.Second, 2 * time.Minute, 2 * time.Minute} {
		c.handle(connected{err: context.DeadlineExceeded})
		wait := time.Until(c.retryAt)
		if c.delay != want || wait < want*4/5-time.Second || wait > want*6/5 {
			t.Fatalf("after %v: waits %v", want, wait)
		}
	}
}

func TestAQuietCallKeepsItsMediaServiceOpen(t *testing.T) {
	media := mediaFake(t, map[string]any{"type": "heard", "speaking": false, "turns": []any{}})
	c := relay(t, media, gatewayFake(t), nil)
	c.reset = false
	c.tick()
	if got := media.kinds(); len(got) != 1 {
		t.Fatalf("nothing to send is sent at first: %v", got)
	}
	// Muted, or nobody in control: an empty hear before the media service gives up on the socket.
	c.heardAt = time.Now().Add(-keepAliveEvery - time.Second)
	c.tick()
	if got := media.kinds(); !reflect.DeepEqual(got, []string{"start", "hear"}) || media.all()[1]["frames"] != nil && len(media.all()[1]["frames"].([]any)) != 0 {
		t.Fatalf("media service got %v", media.all())
	}
}

func TestARenewedSessionWaitsForAQuietMoment(t *testing.T) {
	gateway, media := gatewayFake(t), mediaFake(t, nil)
	c := relay(t, media, gateway, nil)
	gateway2, media2 := gatewayFake(t), mediaFake(t, nil)
	c.s.gateway, c.s.media = service{URL: gateway2.srv.URL}, service{URL: media2.srv.URL}
	o := c.dial(voice{GatewayTicket: "2.t"})
	if o.err != nil {
		t.Fatal(o.err)
	}
	g := o.gateway
	// Asha is speaking and a reply is on: the old session serves until both are over.
	first := c.gen
	c.speaking, c.replying = true, "r1"
	c.handle(o)
	c.tick()
	if c.gen != first || c.parked == nil {
		t.Fatal("taken up mid-turn")
	}
	c.speaking, c.replying = false, ""
	c.tick()
	if c.gen != first+1 || c.parked != nil || c.gateway.conn != g.conn {
		t.Fatal("not taken up once quiet")
	}
	// The new session is told who talks with it, without a reply.
	drain(t, c, func() bool { return len(gateway2.kinds()) == 2 })
	if got := gateway2.kinds(); !reflect.DeepEqual(got, []string{"start", "present"}) || !c.requested.IsZero() {
		t.Fatalf("gateway got %v", gateway2.all())
	}
}

// quietGateway is a Ming session that answers only its start.
func quietGateway(t *testing.T) *fake {
	return socket(t, func(_ *fake, m map[string]any) []any {
		if m["type"] == "start" {
			return []any{map[string]any{"type": "ready", "streamId": "s1"}}
		}
		return nil
	})
}

func TestAReplyAskedForIsStoppedIfItStartsTooLate(t *testing.T) {
	gateway := quietGateway(t)
	c := relay(t, mediaFake(t, nil), gateway, nil)
	drain(t, c, func() bool { return len(gateway.kinds()) == 2 })
	for name, set := range map[string]func(){
		"control let go":   func() { c.brain.controller = nil },
		"speaking again":   func() { c.speaking = true },
		"stopped by brain": func() { c.do([]any{stop{}}) },
	} {
		c.brain.controller, c.speaking, c.cancelOnStart = &asha, false, false
		sent := len(gateway.kinds())
		c.ask(map[string]any{"type": "commit"})
		set()
		c.fromGateway(fromGateway{Type: "response_started", ResponseID: name})
		drain(t, c, func() bool { return len(gateway.kinds()) == sent+2 })
		if got := gateway.kinds(); got[len(got)-1] != "cancel" || !c.cancelled[name] || c.replying != "" || !c.requested.IsZero() {
			t.Fatalf("%s: gateway got %v", name, got)
		}
	}
}

func TestATurnWaitsForTheReplyAskedBeforeIt(t *testing.T) {
	gateway := quietGateway(t)
	c := relay(t, mediaFake(t, nil), gateway, nil)
	c.ask(map[string]any{"type": "greet", "name": "Asha"})
	c.turn = []chunk{{0, "c0"}}
	c.do([]any{sendTurn{}})
	// No second request on top of the first: it is stopped as it starts, and the turn goes after it.
	c.fromGateway(fromGateway{Type: "response_started", ResponseID: "g"})
	c.fromGateway(fromGateway{Type: "response_done", ResponseID: "g", Cancelled: true})
	drain(t, c, func() bool { return len(gateway.kinds()) >= 6 })
	if got := gateway.kinds()[:6]; !reflect.DeepEqual(got, []string{"start", "present", "greet", "cancel", "audio", "commit"}) {
		t.Fatalf("gateway got %v", got)
	}
}

func TestAGreetingWaitsForTheReplyAskedBeforeIt(t *testing.T) {
	gateway := quietGateway(t)
	c := relay(t, mediaFake(t, nil), gateway, nil)
	// Asha's turn is committed; control moves to Ravi before its reply starts.
	c.ask(map[string]any{"type": "commit"})
	c.do([]any{greet{"Ravi", "Asha"}})
	drain(t, c, func() bool { return len(gateway.kinds()) == 3 })
	if c.greetLater == nil || !c.cancelOnStart {
		t.Fatal("the greeting went on top of the reply asked for")
	}
	// That reply is stopped as it starts, and the greeting goes once it is done.
	c.fromGateway(fromGateway{Type: "response_started", ResponseID: "r1"})
	c.fromGateway(fromGateway{Type: "response_done", ResponseID: "r1", Cancelled: true})
	drain(t, c, func() bool { return len(gateway.kinds()) == 5 })
	if got := gateway.kinds(); !reflect.DeepEqual(got, []string{"start", "present", "commit", "cancel", "greet"}) || gateway.all()[4]["previous"] != "Asha" {
		t.Fatalf("gateway got %v", gateway.all())
	}
	if c.greetLater != nil || c.requested.IsZero() {
		t.Fatal("the greeting is the reply asked for now")
	}
}

func TestTheMicrophoneKeepsOnlyItsLatestFramesWhileNothingTakesThem(t *testing.T) {
	m := &mic{}
	m.follow(&asha)
	_, gen := m.target()
	for i := range maxMicFrames + 100 {
		m.add(gen, uint16(i), uint32(i*960), []byte{1}, nil)
	}
	fs, _ := m.take()
	if len(fs) != maxMicFrames || fs[0].Seq != 100 || fs[len(fs)-1].Seq != maxMicFrames+99 {
		t.Fatalf("kept %d frames, %d to %d", len(fs), fs[0].Seq, fs[len(fs)-1].Seq)
	}
}

func TestAReplyThatNeverStartsLosesItsSession(t *testing.T) {
	c := relay(t, mediaFake(t, nil), gatewayFake(t), nil)
	c.requested = time.Now().Add(-replyTimeout - time.Second)
	c.tick()
	if !c.broken {
		t.Fatal("still waiting")
	}
}

func TestACallThatEndsWhileASessionOpensClosesIt(t *testing.T) {
	gateway, media := gatewayFake(t), mediaFake(t, nil)
	c := idle(t, media, gateway, nil)
	// The call is over by the time the session is open: it is closed, not left open behind it.
	c.mu.Lock()
	c.over = true
	c.mu.Unlock()
	c.open(c.first)
	for _, f := range []*fake{gateway, media, media.answers} {
		select {
		case <-f.gone:
		case <-time.After(time.Second):
			t.Fatal("left open")
		}
	}
}

func TestASessionTheEncryptionServiceRefusesLeavesNothingOpen(t *testing.T) {
	gateway, media := gatewayFake(t), mediaFake(t, nil)
	media.answers = socket(t, func(_ *fake, m map[string]any) []any {
		return []any{map[string]any{"type": "error", "error": "the grant has expired"}}
	})
	c := idle(t, media, gateway, nil)
	if o := c.dial(voice{GatewayTicket: "1.t"}); o.err == nil || o.gateway != nil || o.media != nil || o.answers != nil {
		t.Fatalf("opened: %+v", o)
	}
	for _, f := range []*fake{gateway, media, media.answers} {
		select {
		case <-f.gone:
		case <-time.After(time.Second):
			t.Fatal("left open")
		}
	}
}
