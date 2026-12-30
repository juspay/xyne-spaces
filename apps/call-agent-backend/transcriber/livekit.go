package transcriber

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

// Run transcribes the job's call until the room is gone, the server ends the job (`ended`) or
// the worker shuts down (`shutdown`): then the backend's redispatch brings another agent, which
// continues from what this one stored.
func (t *Transcriber) Run(shutdown context.Context, url, token string, job *livekit.Job, ended <-chan struct{}) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	room := &liveKitRoom{}
	c, err := t.start(ctx, job.Room.GetName(), job.DispatchId, room)
	if err != nil {
		return err
	}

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
			speaker := func() speakerRef { return speakerRef{Name: rp.Name(), Identity: rp.Identity()} }
			if tr := c.listen(pub.SID(), speaker); tr != nil {
				go readTrack(tr, remote)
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
		reason := room.room.DisconnectReason()
		slog.Info("room_left", "call_id", c.id, "reason", reason.String())
		select {
		case left <- callOver(reason):
		default:
		}
	}
	// One attempt: a failed join fails the job, and the backend redispatches the call.
	room.room = lksdk.NewRoom(cb)
	if err := room.room.JoinWithToken(url, token); err != nil {
		return err
	}
	defer room.room.Disconnect()
	c.sif = room.room.SifTrailer()
	c.enabled.Store(transcriptionEnabled(room.room.Metadata(), true))
	close(joined)
	slog.Info("call_joined", "call_id", c.id, "job_id", job.Id, "resumed", c.transcript.stored != nil)
	_, err = c.run(shutdown, cancel, left, ended, metadata)
	return err
}

// liveKitRoom publishes into the call's room.
type liveKitRoom struct{ room *lksdk.Room }

type rawPacket struct{ *livekit.DataPacket }

func (p rawPacket) ToProto() *livekit.DataPacket { return p.DataPacket }

func (r *liveKitRoom) publishPacket(p packet) error {
	data := &livekit.DataPacket{Value: &livekit.DataPacket_EncryptedPacket{EncryptedPacket: &livekit.EncryptedPacket{
		EncryptionType: livekit.Encryption_GCM, Iv: p.IV, EncryptedValue: p.Value,
	}}}
	return r.room.LocalParticipant.PublishDataPacket(rawPacket{data}, lksdk.WithDataPublishReliable(true))
}

// readTrack collects a room track's packets until the track is gone.
func readTrack(t *track, remote *webrtc.TrackRemote) {
	pace := pace{last: frame{arrived: time.Now()}}
	for {
		pkt, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		// The server fills a mute with frames of its own, which end with the room's trailer.
		injected := len(t.call.sif) > 0 && bytes.HasSuffix(pkt.Payload, t.call.sif)
		if len(pkt.Payload) == 0 || injected {
			continue
		}
		t.take(&pace, frame{Seq: pkt.SequenceNumber, TS: pkt.Timestamp, Payload: pkt.Payload, arrived: time.Now()})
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
