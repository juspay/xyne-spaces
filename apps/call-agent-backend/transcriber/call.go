package transcriber

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// How often new lines are stored, which is what a crash of this agent can lose.
	saveEvery = 5 * time.Second
	// How long the speech still in hand may take once the call is over, and when this pod is
	// stopping (within its grace period).
	finishWithin  = 5 * time.Minute
	handOffWithin = 40 * time.Second
)

// hotWords are the domain terms the recogniser is told to expect, as the Python agent did. Never
// people's names: biased towards a name, it hears one in a breath or a click.
var hotWords = []string{
	"Xyne Calls", "Juspay Euler", "Namma Cloud", "Xyne Chats",
	"Xyne Tickets", "Juspay Hyperswitch", "Xyne Support",
	"Namma Yatri", "Xyne Spaces", "Juspay", "Xyne Code",
	"Xyne Training", "Namma Bengaluru", "Xyne Automatic",
	"Juspay Payments Operating System", "Xyne AI",
	"Xyne Assistant", "Namma Shuttle", "Xyne Agent",
	"Xyne Bot", "Juspay Technologies", "Namma Switch",
}

// call is one call being transcribed, wherever its audio comes from: a LiveKit room (livekit.go) or
// a Google Meet meeting (meet.go).
type call struct {
	id         string
	session    session
	auth       *callAuth // the grant and scope token the encryption service needs
	services   *services
	transcript *transcript
	publish    func(packet) // to everyone in the call; nil when nobody is there to read captions
	enabled    atomic.Bool
	streaming  bool // speech is transcribed as it goes, not once it ends

	ctx     context.Context // until the work in hand must be done
	working sync.WaitGroup  // tracks being streamed and utterances being transcribed

	mu     sync.Mutex
	tracks map[string]func() // by the track's ID: ends it
	closed bool              // no more tracks
}

// open takes the call up: from its start, or from what an earlier agent stored. `ctx` ends when the
// work in hand must be done.
func (t *Transcriber) open(ctx context.Context, id string, s session) (*call, error) {
	c := &call{id: id, session: s, auth: newCallAuth(id, s), services: t.services, ctx: ctx, tracks: map[string]func(){}}
	c.transcript = newTranscript(t.services, t.bucket, id, c.auth)
	return c, c.transcript.load(ctx)
}

// run stores the new lines now and then until `end` says whether the call is over, or the worker
// shuts down, then finishes and returns which it was. `cancel` ends the call's context.
func (c *call) run(shutdown context.Context, end <-chan bool, cancel func()) (over bool, err error) {
	save := time.NewTicker(saveEvery)
	defer save.Stop()
	for {
		select {
		case <-save.C:
			if err := c.transcript.save(c.ctx); err != nil {
				slog.Error("transcript_save_failed", "call_id", c.id, "error", err)
			}
			continue
		case over = <-end:
		case <-shutdown.Done():
		}
		return over, c.finish(over, cancel)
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
	return c.services.transcriptReady(ctx, c.id, c.session.Token, c.transcript.report(err))
}

// follow has a new track listened to until it is unfollowed or the call finishes. It returns nil
// when it is followed already or the call takes no more.
func (c *call) follow(id string, speaker func(since time.Time) speakerRef) *track {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.tracks[id] != nil {
		return nil
	}
	gone := make(chan struct{})
	c.tracks[id] = sync.OnceFunc(func() { close(gone) })
	t := newTrack(c, id, speaker)
	slog.Info("track_followed", "call_id", c.id, "track", id)
	c.working.Go(func() { t.listen(c.ctx, gone) })
	return t
}

func (c *call) unfollow(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if end := c.tracks[id]; end != nil {
		end()
		delete(c.tracks, id)
	}
}

// transcribe turns an utterance, said `at`, into a caption for the call and a line of the transcript.
func (c *call) transcribe(speaker speakerRef, u utterance, at time.Time) {
	c.working.Go(func() {
		started := time.Now()
		if err := c.caption(speaker, u, float64(at.UnixMilli())/1000); err != nil {
			slog.Error("utterance_lost", "call_id", c.id, "error", err)
			return
		}
		slog.Info("utterance_transcribed", "call_id", c.id, "took_ms", time.Since(started).Milliseconds())
	})
}

func (c *call) caption(speaker speakerRef, u utterance, at float64) error {
	text, err := c.services.transcribe(c.ctx, c.session.STTTarget, u)
	if err != nil {
		return err
	}
	caption, err := c.services.caption(c.ctx, c.auth, text, speaker, at)
	if err != nil || caption.Packet == nil {
		return err
	}
	c.transcript.add(caption.Entry)
	if c.publish != nil {
		c.publish(*caption.Packet)
	}
	return nil
}
