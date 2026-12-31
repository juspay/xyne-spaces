package transcriber

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestAMeetingIsTranscribedAcrossConnections(t *testing.T) {
	answers := make([]*heard, 100)
	for i := range answers {
		answers[i] = &heard{}
	}
	// What is said is cut out of the first audio of each connection.
	answers[0] = &heard{Speech: []utterance{{Start: 0, Sealed: "one"}}}
	mediaService, audio := media(t, answers...)
	gateway := fake(t, func(_ string, body map[string]any) any {
		return map[string]any{"status": 200, "body": fmt.Sprintf("text of %s for %s", body["utterance"], body["sealed"])}
	})
	encryption := fake(t, func(path string, body map[string]any) any {
		if path == "/caption" {
			speaker := body["speaker"].(map[string]any)
			return map[string]any{"packet": packet{}, "entry": fmt.Sprintf("%s: %s [%s]", speaker["name"], body["text"], body["grant"])}
		}
		return merger(path, body)
	})
	ready := make(chan map[string]any, 2)
	backend := fake(t, func(path string, body map[string]any) any {
		if path != "/room/transcript-ready" {
			t.Errorf("asked the backend for %s", path)
		}
		ready <- body
		return map[string]any{}
	})
	b := &bucket{}
	agent := &Transcriber{services: newServices(backend, mediaService, gateway, encryption), bucket: b.handle(t)}
	shutdown, stop := context.WithCancel(context.Background())
	meetings := agent.Meetings(shutdown, "secret", 1)
	mux := http.NewServeMux()
	mux.Handle("GET /meetings/{callId}/audio", meetings)
	server := httptest.NewServer(mux)
	defer server.Close()
	url := "ws" + strings.TrimPrefix(server.URL, "http") + "/meetings/room/audio"

	refused := func(token string, want int) {
		t.Helper()
		_, resp, err := websocket.DefaultDialer.Dial(url, http.Header{"Authorization": {"Bearer " + token}})
		if err == nil || resp.StatusCode != want {
			t.Fatal(err, resp)
		}
	}
	connect := func() *websocket.Conn {
		t.Helper()
		var conn *websocket.Conn
		for range 50 { // the last connection may still hold the only slot
			var err error
			if conn, _, err = websocket.DefaultDialer.Dial(url, http.Header{"Authorization": {"Bearer secret"}}); err == nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		send(t, conn, `{"session":{"mediaKey":"key","sttTarget":"target","grant":"grant","sessionToken":"session-1","scopeToken":"scope-0"},"speaker":{"id":"p1","name":"Asha"}}`)
		return conn
	}
	closedWith := func(conn *websocket.Conn) int {
		t.Helper()
		_ = conn.SetReadDeadline(time.Now().Add(20 * time.Second))
		_, _, err := conn.ReadMessage()
		if e, ok := err.(*websocket.CloseError); ok {
			return e.Code
		}
		t.Fatal(err)
		return 0
	}

	refused("wrong", http.StatusUnauthorized)
	conn := connect()
	refused("secret", http.StatusServiceUnavailable)
	now := time.Now().UnixMilli()
	send(t, conn, `{"at":%d,"frames":[{"ssrc":5,"source":9,"seq":1,"ts":0,"payload":"AQ=="},{"ssrc":5,"source":9,"seq":2,"ts":960,"payload":"Ag=="},{"ssrc":6,"source":null,"seq":7,"ts":0,"payload":"Aw=="}]}`, now)
	send(t, conn, `{"at":%d,"frames":[]}`, now+2000)
	time.Sleep(700 * time.Millisecond)
	conn.Close() // lost: what was said is stored, and the backend hears nothing yet

	conn = connect()
	if string(b.object) != "Asha: text of one for target [grant];" {
		t.Fatalf("stored %q", b.object)
	}
	send(t, conn, `{"over":true}`)
	if code := closedWith(conn); code != websocket.CloseNormalClosure {
		t.Fatal("closed with", code)
	}
	if body := <-ready; body["hasTranscript"] != true || body["sealed"] == nil {
		t.Fatal(body)
	}
	first := (*audio)[0]
	if first.Key != "key" || !slices.Equal(first.Hints, hotWords) || first.Stream {
		t.Fatalf("%+v", first)
	}

	// A shutdown sends the relay to another agent.
	conn = connect()
	stop()
	if code := closedWith(conn); code != websocket.CloseGoingAway {
		t.Fatal("closed with", code)
	}
	meetings.Wait()
	refused("secret", http.StatusServiceUnavailable)
	if len(ready) != 0 {
		t.Fatal("the meeting is not over")
	}
}

func send(t *testing.T, conn *websocket.Conn, format string, args ...any) {
	t.Helper()
	if err := conn.WriteMessage(websocket.TextMessage, fmt.Appendf(nil, format, args...)); err != nil {
		t.Fatal(err)
	}
}
