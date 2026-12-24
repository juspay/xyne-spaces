package transcriber

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// gateway fakes the egress gateway: its n-th /stt/stream connection is run by streams[n], and
// /deliver answers each utterance with "ENC " and it, and records it with its skipMs, if any.
func gateway(t *testing.T, streams ...func(*websocket.Conn)) (service, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var opened int
	var delivered []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/deliver" {
			var body struct {
				Utterance string
				SkipMs    int64
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.SkipMs != 0 {
				body.Utterance = fmt.Sprintf("%s skip %d", body.Utterance, body.SkipMs)
			}
			mu.Lock()
			delivered = append(delivered, body.Utterance)
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"status": 200, "body": "ENC " + body.Utterance})
			return
		}
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		mu.Lock()
		run := streams[opened]
		opened++
		mu.Unlock()
		var open sttOpen
		if conn.ReadJSON(&open) == nil {
			run(conn)
		}
	}))
	t.Cleanup(server.Close)
	return service{URL: server.URL}, func() []string { mu.Lock(); defer mu.Unlock(); return slices.Clone(delivered) }
}

type captioned struct {
	text string
	at   float64
}

// encryption fakes /caption, recording each text and its time.
func encryption(t *testing.T) (service, func() []captioned) {
	var mu sync.Mutex
	var got []captioned
	s := fake(t, func(path string, body map[string]any) any {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, captioned{body["text"].(string), body["at"].(float64)})
		return map[string]any{}
	})
	return s, func() []captioned { mu.Lock(); defer mu.Unlock(); return slices.Clone(got) }
}

func finished(t *testing.T, tr *track) {
	t.Helper()
	done := make(chan struct{})
	go func() { tr.call.working.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the call cannot finish")
	}
}

func readChunks(conn *websocket.Conn, got chan<- sttChunk) {
	for {
		var c sttChunk
		if conn.ReadJSON(&c) != nil {
			return
		}
		got <- c
		if c.End {
			return
		}
	}
}

func TestASpeechCancelledMidwayLetsTheCallFinish(t *testing.T) {
	got := make(chan sttChunk, 8)
	gw, _ := gateway(t, func(conn *websocket.Conn) { readChunks(conn, got) })
	tr := testTrack(newServices(service{}, service{}, gw, service{}))
	tr.forward(chunk{Stream: "s1", Seq: 0, Sealed: "c0"})
	select {
	case <-got:
	case <-time.After(5 * time.Second):
		t.Fatal("the gateway got nothing")
	}
	tr.hangUp()
	finished(t, tr)
}

func TestAFailedStreamSendsTheWholeSpeechToDeliver(t *testing.T) {
	gw, delivered := gateway(t, func(conn *websocket.Conn) {
		var c sttChunk
		_ = conn.ReadJSON(&c)
		_ = conn.WriteJSON(sttResult{Error: "Google ended the stream: grpc-status 8"})
	})
	enc, captions := encryption(t)
	tr := testTrack(newServices(service{}, service{}, gw, enc))
	tr.forward(chunk{Stream: "s1", Seq: 0, Sealed: "c0"})
	tr.forward(chunk{Stream: "s1", Seq: 1, End: true, Sealed: "c1", Fallback: "whole"})
	finished(t, tr)
	if got := delivered(); !slices.Equal(got, []string{"whole"}) {
		t.Fatal("delivered", got)
	}
	if got := captions(); len(got) != 1 || got[0].text != "ENC whole" {
		t.Fatal("captioned", got)
	}
}

func TestASpeechSentAgainIsNotCaptionedTwiceAndEachLineHasItsTime(t *testing.T) {
	firstText := make(chan struct{})
	gw, _ := gateway(t,
		// The media stream is lost after "A" was captioned.
		func(conn *websocket.Conn) {
			var c sttChunk
			_ = conn.ReadJSON(&c)
			_ = conn.WriteJSON(sttResult{Text: "A", EndMs: 1000})
			_ = conn.ReadJSON(&c)
		},
		// The next one sends the speech again from its start.
		func(conn *websocket.Conn) {
			readChunks(conn, make(chan sttChunk, 8))
			_ = conn.WriteJSON(sttResult{Text: "A", EndMs: 1100})
			_ = conn.WriteJSON(sttResult{Text: "B", EndMs: 2500})
			_ = conn.WriteJSON(sttResult{Done: true})
		},
	)
	enc, captions := encryption(t)
	tr := testTrack(newServices(service{}, service{}, gw, enc))
	tr.hear(time.Second, 0)
	atMs := tr.arrived(0).UnixMilli()

	tr.forward(chunk{Stream: "s1", Seq: 0, Sealed: "c0"})
	go func() {
		for len(captions()) == 0 {
			time.Sleep(10 * time.Millisecond)
		}
		close(firstText)
	}()
	select {
	case <-firstText:
	case <-time.After(5 * time.Second):
		t.Fatal("nothing was captioned")
	}
	tr.hangUp()
	tr.forward(chunk{Stream: "s2", Seq: 0, Sealed: "c0"})
	tr.forward(chunk{Stream: "s2", Seq: 1, End: true, Sealed: "c1"})
	finished(t, tr)

	want := []captioned{{"A", float64(atMs) / 1000}, {"B", float64(atMs+1100) / 1000}}
	if got := captions(); !slices.Equal(got, want) {
		t.Fatalf("captioned %v, want %v", got, want)
	}
}

func TestAFailedStreamDeliversOnlyWhatWasNotCaptioned(t *testing.T) {
	gw, delivered := gateway(t, func(conn *websocket.Conn) {
		var c sttChunk
		_ = conn.ReadJSON(&c)
		_ = conn.WriteJSON(sttResult{Text: "A", EndMs: 1000})
		_ = conn.WriteJSON(sttResult{Error: "Google ended the stream: grpc-status 14"})
	})
	enc, captions := encryption(t)
	tr := testTrack(newServices(service{}, service{}, gw, enc))
	tr.forward(chunk{Stream: "s1", Seq: 0, Sealed: "c0"})
	for len(captions()) == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	tr.forward(chunk{Stream: "s1", Seq: 1, End: true, Sealed: "c1", Fallback: "whole"})
	finished(t, tr)
	if got := delivered(); !slices.Equal(got, []string{"whole skip 1000"}) {
		t.Fatal("delivered", got)
	}
}

func TestALateTextOfAnEarlierSpeechIsStillCaptioned(t *testing.T) {
	opened, release := make(chan struct{}), make(chan struct{})
	gw, _ := gateway(t,
		// Speech 1 has ended; Google is slow with its text.
		func(conn *websocket.Conn) {
			var c sttChunk
			_ = conn.ReadJSON(&c)
			close(opened)
			<-release
			_ = conn.WriteJSON(sttResult{Text: "FIRST", EndMs: 1000})
			_ = conn.WriteJSON(sttResult{Done: true})
		},
		// Speech 2's text comes first.
		func(conn *websocket.Conn) {
			readChunks(conn, make(chan sttChunk, 8))
			_ = conn.WriteJSON(sttResult{Text: "SECOND", EndMs: 2500})
			_ = conn.WriteJSON(sttResult{Done: true})
		},
	)
	enc, captions := encryption(t)
	tr := testTrack(newServices(service{}, service{}, gw, enc))
	tr.forward(chunk{Stream: "s1", Seq: 0, End: true, Sealed: "c0"})
	<-opened
	tr.forward(chunk{Stream: "s2", Seq: 0, End: true, Sealed: "c0"})
	for len(captions()) == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	close(release)
	finished(t, tr)
	got := captions()
	if len(got) != 2 || got[0].text != "SECOND" || got[1].text != "FIRST" {
		t.Fatal("captioned", got)
	}
}
