package transcriber

import (
	"bytes"
	"context"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/juspay/xyne-spaces/apps/call-agent-backend/agent"
	"github.com/pion/webrtc/v4"
)

const (
	// How often a track's new audio is sent to the media service.
	sendEvery = 200 * time.Millisecond
	// How long to wait after it failed.
	retryAfter = time.Second
	// A stream this old is replaced, so that new pods of the media service get their share.
	renewAfter = 10 * time.Minute
	// How long a late packet is waited for.
	reorderFor = 60 * time.Millisecond
	// A track silent this long (muted) has ended its speech.
	idleAfter = time.Second
	// Frames held while the media service cannot be reached: about two minutes.
	maxFrames = 6000

	opusRate      = 48_000 // RTP timestamps in a second
	longestPacket = 120 * time.Millisecond
	// The media service fills gaps of up to a second; more than that, with its rounding.
	fillable = 2 * time.Second
	// What may arrive at once after the network stalled.
	maxAhead = 10 * time.Second
)

// track is one participant's microphone: its encrypted frames that may still hold speech. They
// stay here until the media service has answered for them, so a lost stream loses nothing.
type track struct {
	call    *call
	speaker func() speakerRef

	mu     sync.Mutex
	frames []frame // in sequence order
	quiet  bool    // no frame came since its speech was last ended

	// Only listen uses these. A stream lasts until the track falls silent.
	stream   *stream
	sent     uint16                   // sequence number of the last frame it was sent
	speeches map[string]*speechStream // the speeches being transcribed as they go, by name
	heard    atomic.Int64             // UnixMilli its speech is captioned up to, when streaming
}

// read collects the track's packets until the track is gone.
func (t *track) read(remote *webrtc.TrackRemote) {
	pace := pace{last: frame{arrived: time.Now()}}
	for {
		pkt, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		// The server fills a mute with frames of its own, which end with the room's trailer.
		injected := len(t.call.sif) > 0 && bytes.HasSuffix(pkt.Payload, t.call.sif)
		if len(pkt.Payload) == 0 || injected || !t.call.enabled.Load() {
			continue
		}
		f := frame{Seq: pkt.SequenceNumber, TS: pkt.Timestamp, Payload: pkt.Payload, arrived: time.Now()}
		if pace.allows(f) {
			t.add(f)
		} else if !pace.warned {
			pace.warned = true
			slog.Warn("audio_faster_than_time", "call_id", t.call.id, "speaker", t.speaker().Identity)
		}
	}
}

// pace holds a track's audio to the time that passes. The sender sets the RTP timestamps, and the
// media service fills short gaps between them with silence: packets stamped a second apart but sent
// together would cost it as much work as many speakers.
type pace struct {
	last   frame         // the latest one allowed
	ahead  time.Duration // how far its audio has run ahead of the clock
	warned bool
}

// allows reports whether the next packet to arrive keeps pace; one that does not is to be dropped.
func (p *pace) allows(f frame) bool {
	audio := time.Duration(int32(f.TS-p.last.TS)) * time.Second / opusRate
	if audio <= 0 && audio > -fillable {
		return true // late or repeated: no new audio
	}
	if audio < 0 || audio > fillable {
		audio = longestPacket // a new stretch (a mute, another device): nothing is filled in
	}
	// The clock counts a tenth extra, so that a sender's fast clock never adds up.
	ahead := max(0, p.ahead-f.arrived.Sub(p.last.arrived)*11/10) + audio
	if ahead > maxAhead {
		return false
	}
	p.last, p.ahead = f, ahead
	return true
}

func (t *track) add(f frame) {
	t.mu.Lock()
	defer t.mu.Unlock()
	at := len(t.frames)
	for at > 0 && int16(f.Seq-t.frames[at-1].Seq) < 0 {
		at--
	}
	if at > 0 && t.frames[at-1].Seq == f.Seq {
		return // a duplicate
	}
	t.frames = slices.Insert(t.frames, at, f)
	t.quiet = false
	if len(t.frames) > maxFrames {
		slog.Warn("frames_dropped", "call_id", t.call.id, "frames", maxFrames/10)
		t.frames = slices.Delete(t.frames, 0, maxFrames/10)
	}
}

// listen streams the track to the media service until it is gone, and has what is said in it
// transcribed.
func (t *track) listen(ctx context.Context, gone <-chan struct{}) {
	tick := time.NewTicker(sendEvery)
	defer tick.Stop()
	defer t.hangUp()
	for {
		last := false
		select {
		case <-gone:
			last = true
		case <-tick.C:
		}
		err := t.send(ctx, last)
		if err != nil {
			slog.Warn("media_stream_lost", "call_id", t.call.id, "error", err)
			agent.Sleep(ctx, retryAfter)
		}
		if last && (err == nil || ctx.Err() != nil) {
			return
		}
	}
}

// send streams the frames that are due. After an error, the next stream gets all that are left.
func (t *track) send(ctx context.Context, last bool) (err error) {
	// Not mid-speech: the speech would be sent again, and what was captioned of it with it.
	if t.stream != nil && len(t.speeches) == 0 && time.Since(t.stream.opened) > renewAfter {
		t.hangUp()
	}
	frames, end := t.unsent(last)
	if len(frames) == 0 && !end {
		return nil
	}
	defer func() {
		if err != nil {
			t.hangUp()
			t.mu.Lock()
			t.quiet = false
			t.mu.Unlock()
		}
	}()
	a := audio{Frames: frames, End: end}
	if t.stream == nil {
		a.Key, a.Stream, a.Hints = t.call.session.MediaKey, t.call.streaming, hotWords
		if t.stream, err = t.call.services.openStream(ctx, t.call.id); err != nil {
			return err
		}
	}
	heard, err := t.stream.send(a)
	if err != nil {
		return err
	}
	if len(frames) > 0 {
		t.sent = frames[len(frames)-1].Seq
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	for _, u := range heard.Speech {
		t.call.transcribe(t.speaker(), u, t.arrived(u.Start))
	}
	for _, ch := range heard.Chunks {
		t.forward(ch)
	}
	if end {
		t.frames = t.after(t.sent)
		t.hangUp()
	} else {
		t.frames = slices.Clone(t.frames[indexOf(t.frames, heard.Keep):])
	}
	return nil
}

// forward hands a chunk to its speech's stream, opening it at the first. Called with t.mu held.
func (t *track) forward(ch chunk) {
	s := t.speeches[ch.Stream]
	if s == nil {
		if t.speeches == nil {
			t.speeches = map[string]*speechStream{}
		}
		s = t.call.openSpeech(t.speaker(), t.arrived(ch.Start), &t.heard)
		t.speeches[ch.Stream] = s
	}
	if !s.dropped {
		select {
		case s.chunks <- ch:
		default: // the gateway is far behind: the whole speech goes to /deliver at its end
			slog.Warn("speech_stream_failed", "call_id", t.call.id, "error", "gateway stream backed up")
			s.cancel()
			s.dropped = true
		}
	}
	if ch.End {
		if s.dropped {
			t.call.transcribe(t.speaker(), s.fallback(ch.Fallback), s.at)
		} else {
			close(s.chunks)
		}
		delete(t.speeches, ch.Stream)
	}
}

// hangUp ends the media stream. Speeches still open are dropped: the next stream sends them again
// from their start, under new names.
func (t *track) hangUp() {
	if t.stream != nil {
		t.stream.close()
		t.stream = nil
	}
	for name, s := range t.speeches {
		s.cancel()
		delete(t.speeches, name)
	}
}

// unsent returns the frames the stream has not had, if they had time to settle, and whether the
// speech in them ends there.
func (t *track) unsent(last bool) (frames []frame, end bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.quiet || len(t.frames) == 0 {
		return nil, false
	}
	end = last || !t.call.enabled.Load() || time.Since(t.frames[len(t.frames)-1].arrived) > idleAfter
	t.quiet = end
	frames = slices.Clone(t.frames)
	if t.stream != nil {
		frames = t.after(t.sent)
	}
	for !end && len(frames) > 0 && time.Since(frames[len(frames)-1].arrived) < reorderFor {
		frames = frames[:len(frames)-1]
	}
	return frames, end
}

// after returns the frames that follow the one numbered `seq`.
func (t *track) after(seq uint16) []frame {
	i := slices.IndexFunc(t.frames, func(f frame) bool { return int16(f.Seq-seq) > 0 })
	if i < 0 {
		i = len(t.frames)
	}
	return slices.Clone(t.frames[i:])
}

// arrived is when the frame at RTP timestamp `ts` did.
func (t *track) arrived(ts uint32) time.Time {
	if i := indexOf(t.frames, ts); i < len(t.frames) {
		return t.frames[i].arrived
	}
	return time.Now()
}

// indexOf returns the first frame at RTP timestamp `ts` or after.
func indexOf(frames []frame, ts uint32) int {
	i := slices.IndexFunc(frames, func(f frame) bool { return int32(f.TS-ts) >= 0 })
	if i < 0 {
		return len(frames)
	}
	return i
}
