package main

import (
	"bytes"
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

const (
	// How often a track's new audio is searched for speech.
	searchEvery = 250 * time.Millisecond
	// How long a late packet is waited for.
	reorderFor = 60 * time.Millisecond
	// A track silent this long (muted) has ended its speech.
	idleAfter = time.Second
	// Frames held while the media service cannot be reached: about two minutes.
	maxFrames = 6000
)

// track is one participant's microphone: its encrypted frames that may still hold speech, and how
// far the media service has searched them.
type track struct {
	call    *call
	speaker func() speakerRef

	mu     sync.Mutex
	frames []frame // in sequence order
	quiet  bool    // no frame came since its speech was last ended

	// Only listen uses these: where the last search ended.
	state    string // the media service's, opaque here
	resume   uint32 // RTP timestamp the next search starts at
	searched uint16 // sequence number of the last frame searched
}

// read collects the track's packets until the track is gone.
func (t *track) read(remote *webrtc.TrackRemote) {
	for {
		pkt, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		// The server fills a mute with frames of its own, which end with the room's trailer.
		injected := len(t.call.sif) > 0 && bytes.HasSuffix(pkt.Payload, t.call.sif)
		if len(pkt.Payload) > 0 && !injected && t.call.enabled.Load() {
			t.add(frame{Seq: pkt.SequenceNumber, TS: pkt.Timestamp, Payload: pkt.Payload, arrived: time.Now()})
		}
	}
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

// listen searches the track for speech until it is gone, and has each span of it transcribed.
func (t *track) listen(ctx context.Context, gone <-chan struct{}) {
	tick := time.NewTicker(searchEvery)
	defer tick.Stop()
	for {
		last := false
		select {
		case <-gone:
			last = true
		case <-tick.C:
		}
		err := t.search(ctx, last)
		if err != nil {
			// Nothing is lost: the next search starts where the last good one ended.
			slog.Warn("speech_search_failed", "call_id", t.call.id, "error", err)
		}
		if last && (err == nil || ctx.Err() != nil) {
			return
		}
	}
}

func (t *track) search(ctx context.Context, last bool) error {
	frames, end := t.unsearched(last)
	if len(frames) == 0 && !end {
		return nil
	}
	found, err := t.call.services.findSpeech(ctx, t.call.id, speechRequest{Key: t.call.session.MediaKey, State: t.state, Frames: frames, End: end})
	t.mu.Lock()
	defer t.mu.Unlock()
	if err != nil {
		t.quiet = false
		return err
	}
	t.state, t.resume = found.State, found.Resume
	if len(frames) > 0 {
		t.searched = frames[len(frames)-1].Seq
	}
	for _, s := range found.Speech {
		// The frames before it too: its first ones decode better with a run-up.
		t.call.transcribe(t.speaker(), s, upTo(t.frames, s.End))
	}
	t.frames = slices.Clone(from(t.frames, found.Keep))
	return nil
}

// unsearched returns the frames to search next, if there are new ones that had time to settle, and
// whether the speech in them ends there.
func (t *track) unsearched(last bool) (frames []frame, end bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.quiet || len(t.frames) == 0 {
		return nil, false
	}
	end = last || !t.call.enabled.Load() || time.Since(t.frames[len(t.frames)-1].arrived) > idleAfter
	settled := len(t.frames)
	for !end && settled > 0 && time.Since(t.frames[settled-1].arrived) < reorderFor {
		settled--
	}
	if !end && (settled == 0 || t.state != "" && t.frames[settled-1].Seq == t.searched) {
		return nil, false
	}
	t.quiet = end
	frames = slices.Clone(t.frames[:settled])
	if t.state != "" {
		frames = from(frames, t.resume)
	}
	return frames, end
}

// from returns the frames at RTP timestamp `ts` and after; upTo, those before it.
func from(frames []frame, ts uint32) []frame { return frames[indexOf(frames, ts):] }
func upTo(frames []frame, ts uint32) []frame { return slices.Clone(frames[:indexOf(frames, ts)]) }

func indexOf(frames []frame, ts uint32) int {
	i := slices.IndexFunc(frames, func(f frame) bool { return int32(f.TS-ts) >= 0 })
	if i < 0 {
		return len(frames)
	}
	return i
}
