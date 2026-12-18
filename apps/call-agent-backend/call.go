package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"cloud.google.com/go/storage"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

const (
	// How often new lines are stored, which is what a crash of this agent can lose.
	saveEvery = 5 * time.Second
	// How long the speech still in hand may take once the call is over, and when this pod is
	// stopping (within its grace period).
	finishWithin  = 5 * time.Minute
	handOffWithin = 40 * time.Second
)

// call is one call being transcribed.
type call struct {
	id         string
	session    session
	services   *services
	transcript *transcript
	room       *lksdk.Room
	sif        []byte // ends the frames the server injects
	enabled    atomic.Bool

	ctx     context.Context // until the work in hand must be done
	working sync.WaitGroup  // tracks being searched and utterances being transcribed

	mu     sync.Mutex
	tracks map[string]func() // by track SID: ends the track
	closed bool              // no more tracks
}

// runCall transcribes the job's call until the room is gone, the server ends the job (`ended`) or
// the worker shuts down (`shutdown`): then the backend's redispatch brings another agent, which
// continues from what this one stored.
func runCall(shutdown context.Context, cfg config, s *services, bucket *storage.BucketHandle, url, token string, job *livekit.Job, ended <-chan struct{}) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := &call{id: job.Room.GetName(), services: s, ctx: ctx, tracks: map[string]func(){}}
	var err error
	if c.session, err = s.session(ctx, c.id, job.DispatchId); err != nil {
		return err
	}
	c.transcript = newTranscript(s, bucket, c.id, c.session.Grant)
	if err := c.transcript.load(ctx); err != nil {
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
			c.follow(pub.SID(), remote, rp)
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
	cb.OnDisconnectedWithReason = func(reason lksdk.DisconnectionReason) {
		slog.Info("room_left", "call_id", c.id, "reason", reason)
		go func() {
			left <- reason == lksdk.RoomClosed || reason == lksdk.ParticipantRemoved || !roomOpen(cfg, c.id)
		}()
	}
	// One attempt: a failed join fails the job, and the backend redispatches the call.
	c.room = lksdk.NewRoom(cb)
	if err := c.room.JoinWithToken(url, token); err != nil {
		return err
	}
	defer c.room.Disconnect()
	c.sif = c.room.SifTrailer()
	c.enabled.Store(transcriptionEnabled(c.room.Metadata()))
	close(joined)
	slog.Info("call_joined", "call_id", c.id, "job_id", job.Id, "resumed", c.transcript.stored != nil)
	c.announce()

	save := time.NewTicker(saveEvery)
	defer save.Stop()
	for over := false; ; {
		select {
		case m := <-metadata:
			if enabled := transcriptionEnabled(m); c.enabled.Swap(enabled) != enabled {
				c.announce()
			}
			continue
		case <-save.C:
			if err := c.transcript.save(ctx); err != nil {
				slog.Error("transcript_save_failed", "call_id", c.id, "error", err)
			}
			continue
		case over = <-left:
		case <-ended:
			over = true
		case <-shutdown.Done():
		}
		return c.finish(over, cancel)
	}
}

// finish transcribes what is still in hand and stores it; when the call is over, it also tells the
// backend that the transcript is ready.
func (c *call) finish(over bool, cancel func()) error {
	limit := handOffWithin
	if over {
		limit = finishWithin
	}
	timer := time.AfterFunc(limit, cancel)
	defer timer.Stop()

	c.mu.Lock()
	c.closed = true
	for _, end := range c.tracks {
		end()
	}
	c.mu.Unlock()
	c.working.Wait()
	err := c.transcript.save(c.ctx)
	for ; over && err != nil && sleep(c.ctx, saveEvery); err = c.transcript.save(c.ctx) {
		slog.Error("transcript_save_failed", "call_id", c.id, "error", err)
	}
	slog.Info("call_finished", "call_id", c.id, "over", over, "error", err)
	if !over {
		return err
	}
	// Even after a failed save: the lines stored before it are a transcript too.
	ctx, stop := context.WithTimeout(context.Background(), time.Minute)
	defer stop()
	return c.services.transcriptReady(ctx, c.id, c.transcript.report(err))
}

func (c *call) follow(sid string, remote *webrtc.TrackRemote, rp *lksdk.RemoteParticipant) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.tracks[sid] != nil {
		return
	}
	gone := make(chan struct{})
	c.tracks[sid] = sync.OnceFunc(func() { close(gone) })
	t := &track{call: c, quiet: true, speaker: func() speakerRef { return speakerRef{Name: rp.Name(), Identity: rp.Identity()} }}
	slog.Info("track_followed", "call_id", c.id, "participant", rp.Identity())
	go t.read(remote)
	c.working.Go(func() { t.listen(c.ctx, gone) })
}

func (c *call) unfollow(sid string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if end := c.tracks[sid]; end != nil {
		end()
		delete(c.tracks, sid)
	}
}

// transcribe turns one span of speech into a caption in the room and a line of the transcript.
func (c *call) transcribe(speaker speakerRef, s span, frames []frame) {
	if len(frames) == 0 {
		return
	}
	at := frames[0].arrived
	if i := indexOf(frames, s.Start); i < len(frames) {
		at = frames[i].arrived
	}
	c.working.Go(func() {
		started := time.Now()
		if err := c.caption(speaker, s, frames, float64(at.UnixMilli())/1000); err != nil {
			slog.Error("utterance_lost", "call_id", c.id, "error", err)
			return
		}
		slog.Info("utterance_transcribed", "call_id", c.id, "took_ms", time.Since(started).Milliseconds())
	})
}

func (c *call) caption(speaker speakerRef, s span, frames []frame, at float64) error {
	utterance, err := c.services.cutUtterance(c.ctx, c.id, utteranceRequest{Key: c.session.MediaKey, Frames: frames, span: s, Hints: c.names()})
	if err != nil {
		return err
	}
	text, err := c.services.transcribe(c.ctx, c.session.STTTarget, utterance)
	if err != nil {
		return err
	}
	caption, err := c.services.caption(c.ctx, c.session.Grant, text, speaker, at)
	if err != nil || caption.Packet == nil {
		return err
	}
	c.transcript.add(caption.Entry)
	c.publish(*caption.Packet)
	return nil
}

// names are the people in the call, whom the recogniser should expect to hear named.
func (c *call) names() []string {
	names := []string{}
	for _, p := range c.room.GetRemoteParticipants() {
		if p.Kind() == lksdk.ParticipantStandard && p.Name() != "" {
			names = append(names, p.Name())
		}
	}
	return names
}

// announce tells the room whether it is being transcribed.
func (c *call) announce() {
	enabled := c.enabled.Load()
	p, err := c.services.statePacket(c.ctx, c.session.Grant, enabled)
	if err != nil {
		slog.Error("state_not_announced", "call_id", c.id, "error", err)
		return
	}
	slog.Info("transcription_state", "call_id", c.id, "enabled", enabled)
	c.publish(p)
}

type rawPacket struct{ *livekit.DataPacket }

func (p rawPacket) ToProto() *livekit.DataPacket { return p.DataPacket }

// publish sends a packet the encryption service made to everyone in the room, as it is.
func (c *call) publish(p packet) {
	data := &livekit.DataPacket{Value: &livekit.DataPacket_EncryptedPacket{EncryptedPacket: &livekit.EncryptedPacket{
		EncryptionType: livekit.Encryption_GCM, Iv: p.IV, EncryptedValue: p.Value,
	}}}
	if err := c.room.LocalParticipant.PublishDataPacket(rawPacket{data}, lksdk.WithDataPublishReliable(true)); err != nil {
		slog.Warn("publish_failed", "call_id", c.id, "error", err)
	}
}

// transcriptionEnabled: on, unless the room metadata (the backend's, changed by the host) says off.
func transcriptionEnabled(metadata string) bool {
	var m struct {
		TranscriptionEnabled *bool `json:"transcriptionEnabled"`
	}
	return json.Unmarshal([]byte(metadata), &m) != nil || m.TranscriptionEnabled == nil || *m.TranscriptionEnabled
}

// roomOpen reports whether the call's room still exists: a room deleted under the agent can reach
// it as a plain disconnect rather than RoomClosed. When LiveKit cannot say, it is open.
func roomOpen(cfg config, name string) bool {
	time.Sleep(2 * time.Second) // let a closing room finish closing
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	rooms, err := lksdk.NewRoomServiceClient(cfg.livekitURL, cfg.apiKey, cfg.apiSecret).ListRooms(ctx, &livekit.ListRoomsRequest{Names: []string{name}})
	return err != nil || len(rooms.GetRooms()) > 0
}
