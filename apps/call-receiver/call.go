package main

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

// Frames held while the pool is unreachable (one speaker sends ~50 a second); past it, new
// frames are dropped and counted.
const outboxSize = 6000

// runCall joins the call's room without its key and forwards every microphone's still-encrypted
// Opus frames to an audio pool, which alone can open them, and publishes the data packets the
// pool sends back (captions, transcription state; encrypted by the pool). It returns when the
// room is gone or the server ends the job (`ended`), or when the worker shuts down: then the pool
// keeps what it has, and the backend's redispatch brings another receiver that resumes the call.
func runCall(ctx context.Context, cfg config, url, token string, job *livekit.Job, ended <-chan struct{}) error {
	callID := job.Room.GetName()
	l := &link{cfg: cfg, callID: callID, dispatchID: job.DispatchId, out: make(chan outMsg, outboxSize), done: make(chan struct{}), gone: make(chan struct{}), tracks: map[uint16]speaker{}, bySID: map[string]uint16{}}
	var endOnce sync.Once
	roomEnded := make(chan struct{})

	cb := lksdk.NewRoomCallback()
	cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		if track.Kind() != webrtc.RTPCodecTypeAudio {
			_ = pub.SetSubscribed(false) // video is never needed
			return
		}
		n := l.addTrack(pub.SID(), speaker{Identity: rp.Identity(), Name: rp.Name()})
		slog.Info("track_forwarding", "call_id", callID, "track", n, "participant", rp.Identity(), "encryption", pub.TrackInfo().GetEncryption().String())
		go func() {
			for {
				pkt, _, err := track.ReadRTP()
				if err != nil {
					return
				}
				if len(pkt.Payload) > 0 {
					l.frame(n, pkt.SequenceNumber, pkt.Timestamp, pkt.Payload)
				}
			}
		}()
	}
	cb.OnTrackUnsubscribed = func(_ *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
		l.removeTrack(pub.SID())
	}
	cb.OnRoomMetadataChanged = l.setMetadata
	cb.OnDisconnectedWithReason = func(reason lksdk.DisconnectionReason) {
		slog.Info("room_left", "call_id", callID, "reason", reason)
		go func() {
			if reason == lksdk.RoomClosed || reason == lksdk.ParticipantRemoved || !roomOpen(cfg, callID) {
				endOnce.Do(func() { close(roomEnded) })
			} else {
				l.goneOnce.Do(func() { close(l.gone) })
			}
		}()
	}

	// One attempt: a failed join fails the job, and the backend redispatches the call.
	room := lksdk.NewRoom(cb)
	if err := room.JoinWithToken(url, token); err != nil {
		return err
	}
	defer room.Disconnect()
	l.room, l.sif, l.metadata = room, room.SifTrailer(), room.Metadata()
	slog.Info("call_joined", "call_id", callID, "job_id", job.Id, "keyless", true)

	linkCtx, stopLink := context.WithCancel(context.Background())
	defer stopLink()
	go l.run(linkCtx)

	select {
	case <-ctx.Done(): // shutting down: leave the call to the next receiver
		return nil
	case <-l.gone:
		return nil
	case <-roomEnded:
	case <-ended:
	}
	// The call is over: the pool transcribes what it still holds and stores the transcript.
	l.end()
	select {
	case <-l.done:
		slog.Info("call_finished", "call_id", callID, "dropped_frames", l.dropped())
		return nil
	case <-time.After(5 * time.Minute):
		return errors.New("the audio pool did not finish the call")
	}
}

// roomOpen reports whether the call's room still exists: a room deleted under the receiver can
// reach it as a plain disconnect rather than RoomClosed. When LiveKit cannot say, it is open.
func roomOpen(cfg config, name string) bool {
	time.Sleep(2 * time.Second) // let a closing room finish closing
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	rooms, err := lksdk.NewRoomServiceClient(cfg.livekitURL, cfg.apiKey, cfg.apiSecret).ListRooms(ctx, &livekit.ListRoomsRequest{Names: []string{name}})
	return err != nil || len(rooms.GetRooms()) > 0
}

type speaker struct {
	Identity string
	Name     string
}

type outMsg struct {
	binary bool
	data   []byte
}

// link is the call's one WebSocket to the audio pool, redialled until the pool says done;
// each connection starts by restating the call (start, tracks, metadata).
type link struct {
	cfg                config
	callID, dispatchID string
	room               *lksdk.Room
	sif                []byte
	out                chan outMsg
	done               chan struct{}
	doneOnce           sync.Once
	gone               chan struct{} // the receiver lost the room for a reason other than its end
	goneOnce           sync.Once

	mu       sync.Mutex
	metadata string
	tracks   map[uint16]speaker
	bySID    map[string]uint16
	next     uint16
	ending   bool
	drops    int
}

func (l *link) addTrack(sid string, s speaker) uint16 {
	l.mu.Lock()
	l.next++
	n := l.next
	l.tracks[n], l.bySID[sid] = s, n
	l.mu.Unlock()
	l.text(map[string]any{"type": "track", "track": n, "participant": s.Identity, "name": s.Name})
	return n
}

func (l *link) removeTrack(sid string) {
	l.mu.Lock()
	n, ok := l.bySID[sid]
	delete(l.bySID, sid)
	delete(l.tracks, n)
	l.mu.Unlock()
	if ok {
		l.text(map[string]any{"type": "untrack", "track": n})
	}
}

func (l *link) setMetadata(metadata string) {
	l.mu.Lock()
	l.metadata = metadata
	l.mu.Unlock()
	l.text(map[string]any{"type": "metadata", "metadata": metadata})
}

func (l *link) end() {
	l.mu.Lock()
	l.ending = true
	l.mu.Unlock()
	l.text(map[string]any{"type": "end"})
}

func (l *link) dropped() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.drops
}

// frame queues one RTP payload as track u16 ‖ seq u16 ‖ timestamp u32 ‖ frame.
func (l *link) frame(track, seq uint16, ts uint32, payload []byte) {
	b := make([]byte, 8+len(payload))
	binary.BigEndian.PutUint16(b, track)
	binary.BigEndian.PutUint16(b[2:], seq)
	binary.BigEndian.PutUint32(b[4:], ts)
	copy(b[8:], payload)
	select {
	case l.out <- outMsg{binary: true, data: b}:
	default:
		l.mu.Lock()
		if l.drops++; l.drops%500 == 1 {
			slog.Warn("frames_dropped", "call_id", l.callID, "total", l.drops)
		}
		l.mu.Unlock()
	}
}

// text queues a control message; it waits for room rather than drop one.
func (l *link) text(v any) {
	data, _ := json.Marshal(v)
	select {
	case l.out <- outMsg{data: data}:
	case <-time.After(10 * time.Second):
		slog.Error("control_message_dropped", "call_id", l.callID)
	}
}

func (l *link) run(ctx context.Context) {
	for backoff := 500 * time.Millisecond; ; backoff = min(backoff*2, 10*time.Second) {
		err := l.connect(ctx)
		select {
		case <-l.done:
			return
		case <-ctx.Done():
			return
		default:
		}
		slog.Warn("audio_pool_link_lost", "call_id", l.callID, "error", err, "retry_in", backoff)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}
}

func (l *link) connect(ctx context.Context) error {
	url := strings.TrimRight(l.cfg.poolURL, "/") + "/calls/" + l.callID
	conn, resp, err := websocket.DefaultDialer.DialContext(ctx, url, http.Header{"Authorization": {"Bearer " + l.cfg.poolToken}})
	if err != nil {
		if resp != nil {
			return errors.New("audio pool answered " + resp.Status) // 503: that pod is full
		}
		return err
	}
	handedOff := false
	defer func() {
		if !handedOff {
			conn.Close()
		}
	}()

	// Restate the call: this pool pod may never have seen it.
	l.mu.Lock()
	hello := []any{map[string]any{"type": "start", "dispatchId": l.dispatchID, "sifTrailer": base64.StdEncoding.EncodeToString(l.sif), "metadata": l.metadata}}
	for n, s := range l.tracks {
		hello = append(hello, map[string]any{"type": "track", "track": n, "participant": s.Identity, "name": s.Name})
	}
	if l.ending {
		hello = append(hello, map[string]any{"type": "end"})
	}
	l.mu.Unlock()
	for _, m := range hello {
		if err := conn.WriteJSON(m); err != nil {
			return err
		}
	}

	readErr, moving := make(chan error, 1), make(chan struct{})
	go func() { readErr <- l.read(conn, moving) }()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-readErr:
			return err
		case <-moving: // that pool pod is stopping: send it no more frames, and redial
			if err := conn.WriteJSON(map[string]any{"type": "moved"}); err != nil {
				return err
			}
			// The pod still sends this call's last captions; publish them until it closes.
			handedOff = true
			go func() { <-readErr; conn.Close() }()
			return errors.New("the audio pool pod is stopping")
		case m := <-l.out:
			kind := websocket.TextMessage
			if m.binary {
				kind = websocket.BinaryMessage
			}
			if err := conn.WriteMessage(kind, m.data); err != nil {
				return err
			}
		}
	}
}

// poolMsg is what the pool sends: a data packet to publish, or done.
type poolMsg struct {
	Type     string `json:"type"`
	IV       []byte `json:"iv"`
	KeyIndex uint32 `json:"keyIndex"`
	Value    []byte `json:"value"`
	Topic    string `json:"topic"`
	Payload  []byte `json:"payload"`
}

type rawPacket struct{ *livekit.DataPacket }

func (p rawPacket) ToProto() *livekit.DataPacket { return p.DataPacket }

func (l *link) read(conn *websocket.Conn, moving chan<- struct{}) error {
	for {
		var m poolMsg
		if err := conn.ReadJSON(&m); err != nil {
			return err
		}
		switch {
		case m.Type == "done":
			l.doneOnce.Do(func() { close(l.done) })
			return nil
		case m.Type == "reconnect":
			close(moving)
		case m.Type == "data" && m.Value != nil:
			// Already encrypted with the call key by the pool; published as it is.
			pkt := &livekit.DataPacket{Value: &livekit.DataPacket_EncryptedPacket{EncryptedPacket: &livekit.EncryptedPacket{
				EncryptionType: livekit.Encryption_GCM, Iv: m.IV, KeyIndex: m.KeyIndex, EncryptedValue: m.Value,
			}}}
			if err := l.room.LocalParticipant.PublishDataPacket(rawPacket{pkt}, lksdk.WithDataPublishReliable(true)); err != nil {
				slog.Warn("publish_failed", "call_id", l.callID, "error", err)
			}
		case m.Type == "data":
			if err := l.room.LocalParticipant.PublishDataPacket(&lksdk.UserDataPacket{Payload: m.Payload, Topic: m.Topic}, lksdk.WithDataPublishReliable(true)); err != nil {
				slog.Warn("publish_failed", "call_id", l.callID, "error", err)
			}
		}
	}
}
