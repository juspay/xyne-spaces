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

// call is one call being transcribed.
type call struct {
	id         string
	session    session
	auth       *callAuth // the grant and scope token the encryption service needs
	services   *services
	transcript *transcript
	out        publisher // where its packets go: the LiveKit room, or the backend's socket
	sif        []byte    // ends the frames a LiveKit server injects
	enabled    atomic.Bool
	streaming  bool // speech is transcribed as it goes, not once it ends

	ctx     context.Context // until the work in hand must be done
	working sync.WaitGroup  // tracks being streamed and utterances being transcribed

	mu     sync.Mutex
	tracks map[string]func() // by track SID: ends the track
	closed bool              // no more tracks
}

// publisher sends a packet the encryption service made to the recording's listeners, as it is.
type publisher interface {
	publishPacket(p packet) error
}

// start opens the recording `callID` with the ticket the backend gave for it (a LiveKit dispatch,
// or its own for a socket) and loads what an earlier agent of the recording stored.
func (t *Transcriber) start(ctx context.Context, callID, ticket string, out publisher) (*call, error) {
	c := &call{id: callID, services: t.services, streaming: t.streaming, ctx: ctx, out: out, tracks: map[string]func(){}}
	var err error
	if c.session, err = t.services.session(ctx, callID, ticket); err != nil {
		return nil, err
	}
	c.auth = newCallAuth(callID, c.session)
	c.transcript = newTranscript(t.services, t.bucket, callID, c.auth)
	if err := c.transcript.load(ctx); err != nil {
		return nil, err
	}
	return c, nil
}

// run stores the transcript as it grows until the recording ends: `left` says whether its end is
// the recording's or only this agent's connection, `ended` that the server ended the job. On
// `shutdown` it hands off to the agent the backend brings next. `metadata` is the room's, when
// there is one. `over`: the recording ended, rather than this agent's part in it.
func (c *call) run(shutdown context.Context, cancel func(), left <-chan bool, ended <-chan struct{}, metadata <-chan string) (over bool, err error) {
	c.announce()
	save := time.NewTicker(saveEvery)
	defer save.Stop()
	for {
		select {
		case m := <-metadata:
			if enabled := transcriptionEnabled(m, c.enabled.Load()); c.enabled.Swap(enabled) != enabled {
				c.announce()
			}
			continue
		case <-save.C:
			if err := c.transcript.save(c.ctx); err != nil {
				slog.Error("transcript_save_failed", "call_id", c.id, "error", err)
			}
			continue
		case over = <-left:
		case <-ended:
			over = true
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

// listen starts transcribing a speaker's audio, which its input hands to the track returned; nil
// when the recording is closing or already listens to `key`.
func (c *call) listen(key string, speaker func() speakerRef) *track {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.tracks[key] != nil {
		return nil
	}
	gone := make(chan struct{})
	c.tracks[key] = sync.OnceFunc(func() { close(gone) })
	t := &track{call: c, quiet: true, speaker: speaker}
	slog.Info("track_followed", "call_id", c.id, "participant", speaker().Identity)
	c.working.Go(func() { t.listen(c.ctx, gone) })
	return t
}

func (c *call) unfollow(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if end := c.tracks[key]; end != nil {
		end()
		delete(c.tracks, key)
	}
}

// transcribe turns an utterance, said `at`, into a caption in the room and a line of the transcript.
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
	c.publish(*caption.Packet)
	return nil
}

// announce tells the room whether it is being transcribed.
func (c *call) announce() {
	enabled := c.enabled.Load()
	p, err := c.services.statePacket(c.ctx, c.auth, enabled)
	if err != nil {
		slog.Error("state_not_announced", "call_id", c.id, "error", err)
		return
	}
	slog.Info("transcription_state", "call_id", c.id, "enabled", enabled)
	c.publish(p)
}

func (c *call) publish(p packet) {
	if err := c.out.publishPacket(p); err != nil {
		slog.Warn("publish_failed", "call_id", c.id, "error", err)
	}
}
