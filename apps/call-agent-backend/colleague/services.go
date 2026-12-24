package colleague

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/gorilla/websocket"
	"github.com/juspay/xyne-spaces/apps/call-agent-backend/agent"
)

// What one message may take, on either websocket.
const socketTimeout = 10 * time.Second

// services are the four services a call needs. What they exchange is sealed for one another: the
// colleague carries it and opens none of it.
type services struct {
	http                                *http.Client
	backend, media, gateway, encryption service
}

type service = agent.Service

// session is what the backend and the encryption service give for one call.
type session struct {
	CallKeyForMedia string `json:"callKeyForMedia"` // the call key, for the media service
	Grant           string `json:"colleagueGrant"`  // for the encryption service's control, status and renew
	voice
}

// voice is one Ming session: its ticket for the gateway and its key K for the media service.
type voice struct {
	GatewayTicket string `json:"gatewayTicket"`
	MediaVoiceKey string `json:"mediaVoiceKey"`
}

// packet is a data packet encrypted with the call key, as LiveKit carries it.
type packet = agent.Packet

// session opens the call for this job. Like the transcriber's, each job claims its dispatch with a
// key of its own, and nothing is encrypted to it; it also names its LiveKit identity, which the
// call's control messages name. The dispatch's record may land after the job does: 403 is retried.
func (s *services) session(ctx context.Context, callID, dispatchID, identity string) (out session, err error) {
	claim := make([]byte, 32)
	rand.Read(claim)
	body := map[string]any{"dispatchId": dispatchID, "publicKey": claim, "identity": identity}
	err = s.post(ctx, s.backend, "/"+url.PathEscape(callID)+"/session", 15*time.Second, body, &out, http.StatusForbidden)
	return out, err
}

// message is a control message for a colleague, as the backend sends it (POST
// /calls/:callId/colleague-control): `agent` is the colleague it is for, `from` who sent it.
// Identities only: names come from the room.
type message struct {
	Type            string `json:"type"`
	Enabled         bool   `json:"enabled"`
	NewControllerID string `json:"new_controller_id"`
	Agent           string `json:"agent"`
	From            struct {
		ID string `json:"id"`
	} `json:"from"`
}

// status is a packet for the room: the tile's status, or who has control.
func (s *services) status(ctx context.Context, grant string, status map[string]any) (packet, error) {
	var out struct{ Packet packet }
	err := s.post(ctx, s.encryption, "/status", 5*time.Second, map[string]any{"grant": grant, "status": status}, &out)
	return out.Packet, err
}

// renew is a new Ming session, told the last one's `lines` (sealed by the gateway).
func (s *services) renew(ctx context.Context, grant string, lines []string) (out voice, err error) {
	if lines == nil {
		lines = []string{}
	}
	err = s.post(ctx, s.encryption, "/renew", 10*time.Second, map[string]any{"grant": grant, "lines": lines}, &out)
	return out, err
}

// mediaConn is the call's websocket to the media service: each message is answered once.
type mediaConn struct{ conn *websocket.Conn }

func (s *services) openMedia(ctx context.Context, callID string, sess session) (*mediaConn, error) {
	conn, err := agent.Dial(ctx, s.media, "/calls/"+url.PathEscape(callID)+"/voice", socketTimeout)
	if err != nil {
		return nil, err
	}
	m := &mediaConn{conn}
	var started struct{ Type string }
	if err := m.ask(map[string]any{"type": "start", "key": sess.CallKeyForMedia, "voiceKey": sess.MediaVoiceKey}, &started); err != nil {
		m.close()
		return nil, err
	}
	return m, nil
}

func (m *mediaConn) ask(in, out any) error {
	_ = m.conn.SetWriteDeadline(time.Now().Add(socketTimeout))
	_ = m.conn.SetReadDeadline(time.Now().Add(socketTimeout))
	if err := m.conn.WriteJSON(in); err != nil {
		return err
	}
	return m.conn.ReadJSON(out)
}

// frame is one RTP packet's payload of the person in control, still encrypted with the call key.
type frame struct {
	Seq     uint16 `json:"seq"`
	TS      uint32 `json:"ts"`
	Payload []byte `json:"payload"`
}

// chunk is a piece of a turn, sealed for the gateway; or of a reply, sealed for the media service.
type chunk struct {
	Seq  uint64 `json:"seq"`
	Data string `json:"data"`
}

type heard struct {
	Speaking bool `json:"speaking"`
	Turns    []struct {
		Ms     int     `json:"ms"`
		Chunks []chunk `json:"chunks"`
	} `json:"turns"`
}

type frames struct {
	Frames [][]byte `json:"frames"` // Opus frames encrypted with the call key, 20 ms each
}

func (m *mediaConn) hear(fs []frame, end, reset bool) (out heard, err error) {
	if fs == nil {
		fs = []frame{}
	}
	err = m.ask(map[string]any{"type": "hear", "frames": fs, "end": end, "reset": reset}, &out)
	return out, err
}

func (m *mediaConn) say(c chunk) (out frames, err error) {
	err = m.ask(map[string]any{"type": "say", "seq": c.Seq, "data": c.Data}, &out)
	return out, err
}

func (m *mediaConn) sayEnd() (out frames, err error) {
	err = m.ask(map[string]any{"type": "say_end"}, &out)
	return out, err
}

func (m *mediaConn) drop() error {
	var out struct{ Type string }
	return m.ask(map[string]any{"type": "drop"}, &out)
}

func (m *mediaConn) voiceKey(key string) error {
	var out struct{ Type string }
	return m.ask(map[string]any{"type": "voice_key", "voiceKey": key}, &out)
}

func (m *mediaConn) close() { agent.CloseSocket(m.conn) }

// gatewayConn is one Ming session through the gateway. Its frames come in on their own; it is
// written from the call's loop only.
type gatewayConn struct{ conn *websocket.Conn }

// fromGateway is one frame the gateway sends: an event, or sealed audio and words.
type fromGateway struct {
	Type       string `json:"type"`
	ResponseID string `json:"responseId"`
	Seq        uint64 `json:"seq"`
	Data       string `json:"data"`
	Cancelled  bool   `json:"cancelled"`
	Code       string `json:"code"`
}

// openGateway opens a Ming session with `ticket` and waits until it is ready.
func (s *services) openGateway(ctx context.Context, ticket string) (*gatewayConn, error) {
	conn, err := agent.Dial(ctx, s.gateway, "/v1/voice", socketTimeout)
	if err != nil {
		return nil, err
	}
	g := &gatewayConn{conn}
	if err := g.send(map[string]any{"type": "start", "ticket": ticket}); err != nil {
		g.close()
		return nil, err
	}
	// Ming's session takes a few seconds to open.
	_ = conn.SetReadDeadline(time.Now().Add(3 * socketTimeout))
	var first fromGateway
	if err := conn.ReadJSON(&first); err != nil {
		g.close()
		return nil, fmt.Errorf("the gateway's Ming session did not open: %w", err)
	}
	if first.Type != "ready" {
		g.close()
		return nil, fmt.Errorf("the gateway's Ming session did not open: %s %s", first.Type, first.Code)
	}
	_ = conn.SetReadDeadline(time.Time{})
	return g, nil
}

func (g *gatewayConn) send(v any) error {
	_ = g.conn.SetWriteDeadline(time.Now().Add(socketTimeout))
	return g.conn.WriteJSON(v)
}

// read hands each frame to `on` until the session ends.
func (g *gatewayConn) read(on func(fromGateway)) error {
	for {
		var f fromGateway
		if err := g.conn.ReadJSON(&f); err != nil {
			return err
		}
		on(f)
	}
}

func (g *gatewayConn) close() { agent.CloseSocket(g.conn) }

// post sends `in` and reads the answer into `out`, retrying what may pass later (agent.Post).
func (s *services) post(ctx context.Context, to service, path string, timeout time.Duration, in, out any, alsoRetry ...int) error {
	return agent.Post(ctx, s.http, to, path, timeout, in, out, alsoRetry...)
}
