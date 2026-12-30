// Package agent is what any call agent (transcriber, colleague) needs to reach the services that do
// what needs a key: JSON posts with retries, websockets, and publishing the packets they encrypt.
package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

// Service is one service an agent calls: its base URL, the header that carries its secret, and the
// call's own agent session token once the backend has given one (sent as x-agent-session).
type Service struct{ URL, Header, Secret, Session string }

// StatusError is a service's answer other than 200.
type StatusError struct {
	What   string
	Status int
}

func (e StatusError) Error() string { return fmt.Sprintf("%s answered %d", e.What, e.Status) }

// Post sends `in` and reads the answer into `out`, retrying what may pass later: network errors,
// 429, 5xx and the statuses in `alsoRetry`. Every route it is used for can be repeated safely.
func Post(ctx context.Context, client *http.Client, to Service, path string, timeout time.Duration, in, out any, alsoRetry ...int) error {
	return Retry(ctx, func() error { return Once(ctx, client, to, path, timeout, in, out) }, alsoRetry...)
}

// Retry runs `do` up to four times, backing off, while it fails with what may pass later (as Post).
func Retry(ctx context.Context, do func() error, alsoRetry ...int) error {
	for attempt := 1; ; attempt++ {
		err := do()
		var status StatusError
		final := errors.As(err, &status) && status.Status < 500 && status.Status != http.StatusTooManyRequests && !slices.Contains(alsoRetry, status.Status)
		if err == nil || final || attempt == 4 || !Sleep(ctx, time.Duration(attempt*attempt)*300*time.Millisecond) {
			return err
		}
	}
}

// Sleep reports whether it slept the whole time: false when ctx ended first.
func Sleep(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

// Once is one try of Post.
func Once(ctx context.Context, client *http.Client, to Service, path string, timeout time.Duration, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, to.URL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if to.Header != "" {
		req.Header.Set(to.Header, to.Secret)
	}
	if to.Session != "" {
		req.Header.Set("x-agent-session", to.Session)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, resp.Body) // so the connection can be used again
		return StatusError{path, resp.StatusCode}
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// Dial opens a websocket to the service at `path`; a refused handshake is its StatusError.
func Dial(ctx context.Context, to Service, path string, timeout time.Duration) (*websocket.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	header := http.Header{}
	if to.Header != "" {
		header.Set(to.Header, to.Secret)
	}
	conn, resp, err := websocket.DefaultDialer.DialContext(ctx, "ws"+strings.TrimPrefix(to.URL, "http")+path, header)
	if errors.Is(err, websocket.ErrBadHandshake) {
		return nil, StatusError{path, resp.StatusCode}
	}
	return conn, err
}

// Ask sends `in` on a websocket where each message is answered once, and reads the answer into `out`,
// each within `timeout`. An `{type: "error"}` answer is an error.
func Ask(conn *websocket.Conn, timeout time.Duration, in, out any) error {
	_ = conn.SetWriteDeadline(time.Now().Add(timeout))
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	if err := conn.WriteJSON(in); err != nil {
		return err
	}
	var raw json.RawMessage
	if err := conn.ReadJSON(&raw); err != nil {
		return err
	}
	var refused struct{ Type, Error string }
	if json.Unmarshal(raw, &refused) == nil && refused.Type == "error" {
		return errors.New("refused: " + refused.Error)
	}
	return json.Unmarshal(raw, out)
}

// CloseSocket says goodbye and closes the websocket.
func CloseSocket(conn *websocket.Conn) {
	bye := websocket.FormatCloseMessage(websocket.CloseNormalClosure, "")
	_ = conn.WriteControl(websocket.CloseMessage, bye, time.Now().Add(time.Second))
	_ = conn.Close()
}

// Packet is a data packet the encryption service encrypted with the call key, as LiveKit carries it.
type Packet struct {
	IV    []byte `json:"iv"`
	Value []byte `json:"value"`
}

type rawPacket struct{ *livekit.DataPacket }

func (p rawPacket) ToProto() *livekit.DataPacket { return p.DataPacket }

// Publish sends the packet to the room (or only to `to`) as it is: the agent holds no key to
// encrypt it, and every client opens it with the call key.
func Publish(room *lksdk.Room, p Packet, to ...string) error {
	data := &livekit.DataPacket{Value: &livekit.DataPacket_EncryptedPacket{EncryptedPacket: &livekit.EncryptedPacket{
		EncryptionType: livekit.Encryption_GCM, Iv: p.IV, EncryptedValue: p.Value,
	}}}
	opts := []lksdk.DataPublishOption{lksdk.WithDataPublishReliable(true)}
	if len(to) > 0 {
		opts = append(opts, lksdk.WithDataPublishDestination(to))
	}
	return room.LocalParticipant.PublishDataPacket(rawPacket{data}, opts...)
}
