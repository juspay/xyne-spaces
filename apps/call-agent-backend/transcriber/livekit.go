package transcriber

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

// room is the LiveKit room of a call.
type room struct {
	*lksdk.Room
	trailer []byte // ends the frames the server injects
}

// Run transcribes the job's call until the room is gone, the server ends the job (`ended`) or
// the worker shuts down (`shutdown`): then the backend's redispatch brings another agent, which
// continues from what this one stored.
func (t *Transcriber) Run(shutdown context.Context, url, token string, job *livekit.Job, ended <-chan struct{}) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	id := job.Room.GetName()
	session, err := t.services.session(ctx, id, job.DispatchId)
	if err != nil {
		return err
	}
	c, err := t.open(ctx, id, session)
	if err != nil {
		return err
	}
	var r room
	c.publish, c.names = r.publish, r.names

	// Whether the room's end is the call's: it can also be this agent's own connection.
	left := make(chan bool, 1)
	metadata := make(chan string, 16)
	joined := make(chan struct{})
	cb := lksdk.NewRoomCallback()
	cb.OnTrackSubscribed = func(remote *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		if remote.Kind() != webrtc.RTPCodecTypeAudio {
			_ = pub.SetSubscribed(false) // video is never needed
			return
		}
		select {
		case <-joined:
			speaker := func(time.Time) speakerRef { return speakerRef{Name: rp.Name(), Identity: rp.Identity()} }
			if t := c.follow(pub.SID(), speaker); t != nil {
				go r.read(remote, t)
			}
		case <-ctx.Done(): // it never joined
		}
	}
	cb.OnTrackUnsubscribed = func(_ *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
		c.unfollow(pub.SID())
	}
	cb.OnRoomMetadataChanged = func(m string) {
		select {
		case metadata <- m:
		case <-ctx.Done():
		}
	}
	cb.OnDisconnected = func() {
		// The server's own reason: the callback's reports a deleted room as "other reasons".
		reason := r.DisconnectReason()
		slog.Info("room_left", "call_id", c.id, "reason", reason.String())
		select {
		case left <- callOver(reason):
		default:
		}
	}
	// One attempt: a failed join fails the job, and the backend redispatches the call.
	r.Room = lksdk.NewRoom(cb)
	if err := r.JoinWithToken(url, token); err != nil {
		return err
	}
	defer r.Disconnect()
	r.trailer = r.SifTrailer()
	c.enabled.Store(transcriptionEnabled(r.Metadata(), true))
	close(joined)
	slog.Info("call_joined", "call_id", c.id, "job_id", job.Id, "resumed", c.transcript.stored != nil)
	r.announce(c)

	go func() {
		for {
			select {
			case m := <-metadata:
				if enabled := transcriptionEnabled(m, c.enabled.Load()); c.enabled.Swap(enabled) != enabled {
					r.announce(c)
				}
			case <-ended:
				select {
				case left <- true:
				default:
				}
				return
			case <-ctx.Done():
				return
			}
		}
	}()
	_, err = c.run(shutdown, left, cancel)
	return err
}

// read collects the remote track's packets until it is gone.
func (r *room) read(remote *webrtc.TrackRemote, t *track) {
	for {
		pkt, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		// The server fills a mute with frames of its own, which end with the room's trailer.
		injected := len(r.trailer) > 0 && bytes.HasSuffix(pkt.Payload, r.trailer)
		if len(pkt.Payload) > 0 && !injected {
			t.hear(frame{Seq: pkt.SequenceNumber, TS: pkt.Timestamp, Payload: pkt.Payload, arrived: time.Now()})
		}
	}
}

// names are the people in the call, whom the recogniser should expect to hear named.
func (r *room) names() []string {
	names := []string{}
	for _, p := range r.GetRemoteParticipants() {
		if p.Kind() == lksdk.ParticipantStandard && p.Name() != "" {
			names = append(names, p.Name())
		}
	}
	slices.Sort(names)
	return names
}

// announce tells the room whether it is being transcribed.
func (r *room) announce(c *call) {
	enabled := c.enabled.Load()
	p, err := c.services.statePacket(c.ctx, c.session.Grant, enabled)
	if err != nil {
		slog.Error("state_not_announced", "call_id", c.id, "error", err)
		return
	}
	slog.Info("transcription_state", "call_id", c.id, "enabled", enabled)
	r.publish(p)
}

type rawPacket struct{ *livekit.DataPacket }

func (p rawPacket) ToProto() *livekit.DataPacket { return p.DataPacket }

// publish sends a packet the encryption service made to everyone in the room, as it is.
func (r *room) publish(p packet) {
	data := &livekit.DataPacket{Value: &livekit.DataPacket_EncryptedPacket{EncryptedPacket: &livekit.EncryptedPacket{
		EncryptionType: livekit.Encryption_GCM, Iv: p.IV, EncryptedValue: p.Value,
	}}}
	if err := r.LocalParticipant.PublishDataPacket(rawPacket{data}, lksdk.WithDataPublishReliable(true)); err != nil {
		slog.Warn("publish_failed", "call_id", r.Name(), "error", err)
	}
}

// transcriptionEnabled is what the room metadata (the backend's, changed by the host) says. When it
// cannot be read or says nothing, the host's last choice, `current`, stands.
func transcriptionEnabled(metadata string, current bool) bool {
	var m struct {
		TranscriptionEnabled *bool `json:"transcriptionEnabled"`
	}
	if json.Unmarshal([]byte(metadata), &m) != nil || m.TranscriptionEnabled == nil {
		return current
	}
	return *m.TranscriptionEnabled
}

// callOver reports whether the server ended the call for this agent. After any other reason, a lost
// connection above all, the call may still be going on.
func callOver(reason livekit.DisconnectReason) bool {
	switch reason {
	case livekit.DisconnectReason_ROOM_DELETED, livekit.DisconnectReason_ROOM_CLOSED, livekit.DisconnectReason_PARTICIPANT_REMOVED:
		return true
	}
	return false
}
