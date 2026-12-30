package colleague

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/gorilla/websocket"
	"github.com/juspay/xyne-spaces/apps/call-agent-backend/agent"
)

// What one message may take, on either websocket.
const socketTimeout = 10 * time.Second

// services are the four services a call needs; the colleague opens nothing they exchange.
type services struct {
	http                                *http.Client
	backend, media, gateway, encryption service
}

type service = agent.Service

// session is what the backend and the encryption service give for one call.
type session struct {
	CallKeyForMedia string `json:"callKeyForMedia"` // the call key, for the media service
	Grant           string `json:"colleagueGrant"`  // for the encryption service's status, renew and voice
	voice
}

// voice is one Ming session: its ticket for the gateway.
type voice struct {
	GatewayTicket string `json:"gatewayTicket"`
}

// packet is a data packet encrypted with the call key, as LiveKit carries it.
type packet = agent.Packet

// session claims this job's dispatch, as the transcriber's does (403 retried: the record may lag).
func (s *services) session(ctx context.Context, callID, dispatchID string) (out session, err error) {
	claim := make([]byte, 32)
	rand.Read(claim)
	body := map[string]any{"dispatchId": dispatchID, "publicKey": claim}
	err = s.post(ctx, s.backend, "/"+url.PathEscape(callID)+"/session", 15*time.Second, body, &out, http.StatusForbidden)
	return out, err
}

// message is the backend's control message: `agent` is the colleague it is for, `from` the sender.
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

// asker is a websocket where each message is answered once.
type asker struct{ conn *websocket.Conn }

// ask sends `in` and reads its answer into `out`; an `{type: "error"}` answer is an error.
func (a asker) ask(in, out any) error {
	_ = a.conn.SetWriteDeadline(time.Now().Add(socketTimeout))
	_ = a.conn.SetReadDeadline(time.Now().Add(socketTimeout))
	if err := a.conn.WriteJSON(in); err != nil {
		return err
	}
	var raw json.RawMessage
	if err := a.conn.ReadJSON(&raw); err != nil {
		return err
	}
	var refused struct{ Type, Error string }
	if json.Unmarshal(raw, &refused) == nil && refused.Type == "error" {
		return errors.New("refused: " + refused.Error)
	}
	return json.Unmarshal(raw, out)
}

// open dials `path` and sends the first message: nil, and nothing left open, when either fails.
func open(ctx context.Context, to service, path string, first any) (asker, error) {
	conn, err := agent.Dial(ctx, to, path, socketTimeout)
	if err != nil {
		return asker{}, err
	}
	a := asker{conn}
	var started struct{ Type string }
	if err := a.ask(first, &started); err != nil {
		agent.CloseSocket(conn)
		return asker{}, err
	}
	return a, nil
}

// mediaConn is the call's websocket to the media service: the controller's turns, sealed for the
// gateway's Ming session `stream`.
type mediaConn struct{ asker }

func (s *services) openMedia(ctx context.Context, callID, callKey, stream string) (*mediaConn, error) {
	a, err := open(ctx, s.media, "/calls/"+url.PathEscape(callID)+"/voice", map[string]any{"type": "start", "key": callKey, "stream": stream})
	if err != nil {
		return nil, err
	}
	return &mediaConn{a}, nil
}

// answerConn is the call's websocket to the encryption service: Ming's answer, sealed for it by the
// gateway, comes back as call audio.
type answerConn struct{ asker }

func (s *services) openAnswers(ctx context.Context, grant, stream string) (*answerConn, error) {
	a, err := open(ctx, s.encryption, "/voice", map[string]any{"type": "start", "grant": grant, "stream": stream})
	if err != nil {
		return nil, err
	}
	return &answerConn{a}, nil
}

// frame is one RTP packet's payload of the person in control, still encrypted with the call key.
type frame struct {
	Seq     uint16 `json:"seq"`
	TS      uint32 `json:"ts"`
	Payload []byte `json:"payload"`
}

// chunk is a piece of a turn, sealed for the gateway; or of a reply, sealed for the encryption service.
type chunk struct {
	Seq  uint64 `json:"seq"`
	Data string `json:"data"`
}

type heard struct {
	Speaking bool `json:"speaking"`
	Turns    []struct {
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

func (m *mediaConn) close() { agent.CloseSocket(m.conn) }

func (a *answerConn) say(c chunk) (out frames, err error) {
	err = a.ask(map[string]any{"type": "say", "seq": c.Seq, "data": c.Data}, &out)
	return out, err
}

func (a *answerConn) sayEnd() (out frames, err error) {
	err = a.ask(map[string]any{"type": "say_end"}, &out)
	return out, err
}

func (a *answerConn) drop() error {
	var out struct{ Type string }
	return a.ask(map[string]any{"type": "drop"}, &out)
}

// ping keeps the socket open between answers.
func (a *answerConn) ping() error {
	return a.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(socketTimeout))
}

func (a *answerConn) close() { agent.CloseSocket(a.conn) }

// gatewayConn is one Ming session through the gateway, written from the call's loop only.
type gatewayConn struct {
	conn   *websocket.Conn
	stream string // the session's stream id, from `ready`: the media and encryption services are told it
}

// fromGateway is one frame the gateway sends: an event, or sealed audio and words.
type fromGateway struct {
	Type       string `json:"type"`
	ResponseID string `json:"responseId"`
	Seq        uint64 `json:"seq"`
	Data       string `json:"data"`
	Cancelled  bool   `json:"cancelled"`
	Code       string `json:"code"`
	StreamID   string `json:"streamId"`
}

// openGateway opens a Ming session with `ticket` and waits until it is ready.
func (s *services) openGateway(ctx context.Context, ticket string) (*gatewayConn, error) {
	conn, err := agent.Dial(ctx, s.gateway, "/v1/voice", socketTimeout)
	if err != nil {
		return nil, err
	}
	g := &gatewayConn{conn: conn}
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
	if first.Type != "ready" || first.StreamID == "" {
		g.close()
		return nil, fmt.Errorf("the gateway's Ming session did not open: %s %s", first.Type, first.Code)
	}
	g.stream = first.StreamID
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
