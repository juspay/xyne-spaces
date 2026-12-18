package main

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
	c := &call{id: "room", services: s, ctx: context.Background()}
	c.enabled.Store(true)
	return &track{call: c, quiet: true, names: func() []string { return nil }, speaker: func() speakerRef { return speakerRef{} }}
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
	tr.names = func() []string { return []string{"Asha"} }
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
		if a.Key != want.key || (len(a.Hints) == 1) != (want.key != "") || !slices.Equal(timestamps(a.Frames), want.frames) || a.End != (i == 3) || a.Frames == nil {
			t.Errorf("message %d: %+v", i, a)
		}
	}
}
