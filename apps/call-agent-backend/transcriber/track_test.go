package transcriber

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func testTrack(s *services) *track {
	c := &call{id: "room", services: s, ctx: context.Background(), auth: testAuth("room")}
	c.enabled.Store(true)
	return &track{call: c, quiet: true, speaker: func() speakerRef { return speakerRef{} }}
}

// hear adds 20 ms frames that arrived `ago`, numbered and timed from their index.
func (t *track) hear(ago time.Duration, seqs ...int) {
	for _, i := range seqs {
		t.add(frame{Seq: uint16(65534 + i), TS: uint32(i * 960), arrived: time.Now().Add(-ago)})
	}
}

func timestamps(frames []frame) []int {
	out := []int{}
	for _, f := range frames {
		out = append(out, int(f.TS/960))
	}
	return out
}

func TestFramesAreOrderedOnceAcrossTheSequenceWrap(t *testing.T) {
	tr := testTrack(nil)
	tr.hear(0, 0, 1, 3, 2, 3, 5, 4, 0)
	if got := timestamps(tr.frames); !slices.Equal(got, []int{0, 1, 2, 3, 4, 5}) {
		t.Fatal(got)
	}
}

func TestOnlySettledNewFramesAreSent(t *testing.T) {
	tr := testTrack(nil)
	if frames, end := tr.unsent(false); frames != nil || end {
		t.Fatal("an empty track has nothing to send")
	}
	tr.hear(100*time.Millisecond, 0, 1, 2, 3)
	tr.hear(0, 4) // a packet before it may still come
	frames, end := tr.unsent(false)
	if got := timestamps(frames); !slices.Equal(got, []int{0, 1, 2, 3}) || end {
		t.Fatal(got, end)
	}
	tr.stream, tr.sent = &stream{}, frames[3].Seq
	if frames, _ := tr.unsent(false); len(frames) != 0 {
		t.Fatal("nothing new has settled")
	}
	tr.frames[4].arrived = time.Now().Add(-100 * time.Millisecond)
	if frames, _ := tr.unsent(false); !slices.Equal(timestamps(frames), []int{4}) {
		t.Fatal("only what is new is sent")
	}
}

func TestSpeechEndsOnceWhenAudioStops(t *testing.T) {
	for name, stop := range map[string]func(*track) bool{
		"muted":        func(tr *track) bool { tr.frames[1].arrived = time.Now().Add(-2 * time.Second); return false },
		"switched off": func(tr *track) bool { tr.call.enabled.Store(false); return false },
		"gone":         func(*track) bool { return true },
	} {
		tr := testTrack(nil)
		tr.hear(0, 0, 1)
		last := stop(tr)
		if frames, end := tr.unsent(last); !end || len(frames) != 2 {
			t.Errorf("%s: the speech did not end", name)
		}
		if _, end := tr.unsent(last); end {
			t.Errorf("%s: the speech ended twice", name)
		}
	}
}

// media stands in for the media service: each connection's messages get the next answers; nil
// drops the connection instead.
func media(t *testing.T, answers ...*heard) (service, *[]audio) {
	got, mu := &[]audio{}, sync.Mutex{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/calls/room/audio" || r.Header.Get("Authorization") != "Bearer t" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var a audio
			if conn.ReadJSON(&a) != nil {
				return
			}
			mu.Lock()
			*got = append(*got, a)
			answer := answers[len(*got)-1]
			mu.Unlock()
			if answer == nil || conn.WriteJSON(answer) != nil {
				return
			}
		}
	}))
	t.Cleanup(server.Close)
	return service{url: server.URL, header: "Authorization", secret: "Bearer t"}, got
}

func TestALostStreamLosesNothing(t *testing.T) {
	s, got := media(t, &heard{Keep: 1 * 960}, nil, &heard{Keep: 4 * 960}, &heard{})
	tr := testTrack(newServices(service{}, s, service{}, service{}))
	tr.call.session.MediaKey = "key"
	ctx, settled := context.Background(), 100*time.Millisecond
	reachable := tr.call.services.media.url
	send := func(ok bool) {
		t.Helper()
		if err := tr.send(ctx, false); (err == nil) != ok {
			t.Fatal(err)
		}
	}
	tr.hear(settled, 0, 1, 2)
	tr.call.services.media.url = "http://127.0.0.1:1"
	send(false)
	tr.call.services.media.url = reachable
	send(true)
	tr.hear(settled, 3)
	send(false)
	tr.hear(settled, 4)
	send(true)
	if got := timestamps(tr.frames); !slices.Equal(got, []int{4}) {
		t.Fatal("kept", got)
	}
	tr.call.enabled.Store(false)
	send(true)
	if tr.stream != nil || len(tr.frames) != 0 {
		t.Fatal("the stream outlived the speech")
	}

	for i, want := range []struct {
		key    string
		frames []int
	}{{"key", []int{0, 1, 2}}, {"", []int{3}}, {"key", []int{1, 2, 3, 4}}, {"", []int{}}} {
		a := (*got)[i]
		// A stream's first message brings the key and the hot words, never anyone's name.
		if a.Key != want.key || slices.Equal(a.Hints, hotWords) != (want.key != "") || !slices.Equal(timestamps(a.Frames), want.frames) || a.End != (i == 3) || a.Frames == nil {
			t.Errorf("message %d: %+v", i, a)
		}
	}
}

const spacing = 20 * time.Millisecond

// paced has a packet arrive every 20 ms for `lasting`, or at arrive(i), the i-th stamped stamp(i) into
// the audio. It returns the audio the media service would then go through, and the packets dropped.
func paced(lasting time.Duration, stamp, arrive func(i int) time.Duration) (audio time.Duration, dropped int) {
	start, last := time.Now(), time.Duration(0)
	p := pace{last: frame{arrived: start}}
	for i := range int(lasting / spacing) {
		at := stamp(i)
		f := frame{TS: uint32(1<<32-48_000) + uint32(at*opusRate/time.Second), arrived: start.Add(arrive(i))}
		if !p.allows(f) {
			dropped++
			continue
		}
		if step := at - last; step > time.Second {
			audio += longestPacket // a new stretch
		} else if step > 0 {
			audio += step
		}
		last = at
	}
	return audio, dropped
}

func steady(i int) time.Duration { return time.Duration(i) * spacing }

func TestAudioCannotOutrunTheClock(t *testing.T) {
	for _, step := range []time.Duration{2 * spacing, 500 * time.Millisecond, time.Second, 3 * time.Second} {
		audio, _ := paced(time.Minute, func(i int) time.Duration { return time.Duration(i) * step }, steady)
		if audio > 78*time.Second { // the minute, its extra tenth and what may arrive at once
			t.Errorf("packets %s apart: a minute carried %s of audio", step, audio)
		}
	}
}

func TestHonestAudioKeepsPace(t *testing.T) {
	after := func(i int, jump time.Duration) time.Duration {
		if i > 500 {
			return steady(i) + jump
		}
		return steady(i)
	}
	for name, c := range map[string]struct{ stamp, arrive func(i int) time.Duration }{
		"steady":         {steady, steady},
		"a fast clock":   {func(i int) time.Duration { return steady(i) * 1001 / 1000 }, steady},
		"late packets":   {func(i int) time.Duration { return steady(i ^ 1) }, steady},
		"sparse silence": {func(i int) time.Duration { return steady(i) * 20 }, func(i int) time.Duration { return steady(i) * 20 }},
		"a mute":         {func(i int) time.Duration { return after(i, time.Hour) }, func(i int) time.Duration { return after(i, time.Hour) }},
		"another device": {func(i int) time.Duration { return after(i, time.Hour) }, steady},
		"an 8 s stall": {steady, func(i int) time.Duration {
			if i > 500 && i < 900 {
				return steady(900)
			}
			return steady(i)
		}},
	} {
		if _, dropped := paced(time.Hour, c.stamp, c.arrive); dropped > 0 {
			t.Errorf("%s: %d packets dropped", name, dropped)
		}
	}
}

func TestAnUnreadableSettingKeepsTheHostsChoice(t *testing.T) {
	for _, c := range []struct {
		metadata      string
		current, want bool
	}{
		{`{"transcriptionEnabled":false}`, true, false},
		{`{"transcriptionEnabled":true}`, false, true},
		{"", false, false}, {"{", false, false}, {"{}", false, false}, {`{"transcriptionEnabled":"x"}`, false, false},
		{"", true, true}, {"{}", true, true},
	} {
		if got := transcriptionEnabled(c.metadata, c.current); got != c.want {
			t.Errorf("%q while %v: %v", c.metadata, c.current, got)
		}
	}
}
