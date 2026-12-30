package colleague

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"strings"
	"sync"
	"time"

	"github.com/juspay/xyne-spaces/apps/call-agent-backend/agent"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	// How often the person in control's new audio goes to the media service.
	hearEvery = 200 * time.Millisecond
	// A microphone silent this long (muted) has ended its speech.
	idleAfter = time.Second
	// A frame of the colleague's voice.
	frameEvery = 20 * time.Millisecond
	// Control messages are small: a bigger packet is not read.
	maxControlPacket = 1024
	// Lines of what Ming said, kept for its next session.
	maxKeptLines = 40
	// The grant lasts 4 hours: the colleague leaves before, and the backend dispatches another.
	leaveAfter = 4*time.Hour - 10*time.Minute
	// After a failed try for a Ming session, the wait before the next: doubling up to the max, with jitter.
	retryAfter    = 5 * time.Second
	maxRetryAfter = 2 * time.Minute
	// The media service closes a socket quiet for 30 s: an empty hear keeps it open (and a ping the
	// encryption service's).
	keepAliveEvery = 10 * time.Second
	// A reply asked for and not started by then is lost with its session.
	replyTimeout = 15 * time.Second
	// Status packets waiting to be sealed and sent; more are dropped.
	maxOutbox = 64
	// The person in control's frames kept while nothing takes them (Ming's session is down): the
	// last 10 s of 20 ms frames. Older ones are dropped, so a session that comes back is not handed
	// minutes of speech to answer.
	maxMicFrames = 500
)

// Events from LiveKit and the gateway, handled in the call's loop one at a time.
type (
	// dataIn is the backend's control for this colleague (POST /calls/:callId/colleague-control).
	dataIn       struct{ payload []byte }
	joinedEvt    struct{ id string }
	leftEvt      struct{ id string }
	publishedEvt struct{}
	gatewayEvt   struct {
		gen int
		f   fromGateway
	}
	gatewayGone struct {
		gen int
		err error
	}
	// connected: a new Ming session, with its media service and encryption service sockets, opened
	// in the background (or not).
	connected struct {
		gateway *gatewayConn
		media   *mediaConn
		answers *answerConn
		err     error
	}
)

func (o connected) close() {
	if o.gateway != nil {
		o.gateway.close()
	}
	if o.media != nil {
		o.media.close()
	}
	if o.answers != nil {
		o.answers.close()
	}
}

// call is one call the colleague is in. Only run's goroutine touches what is not under a lock.
type call struct {
	id, identity string
	s            *services
	sess         session
	room         *lksdk.Room
	ctx          context.Context
	events       chan any

	mu     sync.Mutex // over: the call has ended, and nothing more is handed to its loop
	over   bool
	outbox chan func()
	later  sync.Once

	brain   brain
	mic     *mic
	speaker *speaker

	media   *mediaConn  // the controller's turns, sealed for the gateway
	answers *answerConn // Ming's answer, made call audio by the encryption service
	gateway *gatewayConn
	gen     int           // the gateway session's: frames of an older one are ignored
	broken  bool          // a socket or the Ming session is lost (or due): a new one is opened
	opening bool          // a new one is being opened, in the background
	first   *voice        // the session's own Ming session, until it is first tried
	parked  *connected    // a renewed session, taken up once nobody speaks and no reply is on
	delay   time.Duration // the last wait after a failed try
	retryAt time.Time     // not before this after a failed try
	reset   bool          // the next audio heard is someone else's, or starts again
	heardAt time.Time     // the media service's last message

	requested     time.Time // a reply was asked for (commit, greet) and has not started
	cancelOnStart bool      // that reply is stopped as it starts
	held          bool      // the turn in hand goes once that reply is done
	greetLater    *greet    // someone took control before Ming's session was open

	speaking  bool            // the person in control was speaking at the last answer
	turn      []chunk         // the turn in hand, sealed for the gateway
	replying  string          // the reply whose audio is being made
	cancelled map[string]bool // replies stopped here: their late audio is not played
	pending   map[string][]string
	kept      []string
}

// Run is the colleague in the job's call until the room is gone, the job ends or the worker stops.
func (co *Colleague) Run(shutdown context.Context, url, token string, job *livekit.Job, ended <-chan struct{}) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// The room's name is the call's id: a line of its own in every log.
	id := strings.ReplaceAll(strings.ReplaceAll(job.Room.GetName(), "\n", ""), "\r", "")
	c := &call{
		id: id, identity: Identity(job.Id), s: co.services, ctx: ctx,
		events: make(chan any, 256), mic: &mic{}, cancelled: map[string]bool{}, pending: map[string][]string{},
	}
	var err error
	if c.sess, err = c.s.session(ctx, c.id, job.DispatchId); err != nil {
		return err
	}

	left := make(chan struct{}, 1)
	cb := lksdk.NewRoomCallback()
	cb.OnDataPacket = func(data lksdk.DataPacket, params lksdk.DataReceiveParams) {
		// Control comes from the server only: people's own data messages are E2EE, and the SDK drops them.
		user, ok := data.(*lksdk.UserDataPacket)
		var ignored string
		switch {
		case !ok:
			return
		case params.SenderIdentity != "":
			ignored = "not_from_the_server"
		case len(user.Payload) > maxControlPacket:
			ignored = "too_big"
		}
		if ignored != "" {
			slog.Info("data_packet_ignored", "call_id", c.id, "reason", ignored, "sender", params.SenderIdentity, "bytes", len(user.Payload))
			return
		}
		c.post(dataIn{user.Payload})
	}
	cb.OnParticipantConnected = func(rp *lksdk.RemoteParticipant) { c.post(joinedEvt{rp.Identity()}) }
	cb.OnParticipantDisconnected = func(rp *lksdk.RemoteParticipant) { c.post(leftEvt{rp.Identity()}) }
	cb.OnTrackPublished = func(*lksdk.RemoteTrackPublication, *lksdk.RemoteParticipant) { c.post(publishedEvt{}) }
	cb.OnTrackSubscribed = func(remote *webrtc.TrackRemote, _ *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		if remote.Kind() == webrtc.RTPCodecTypeAudio {
			if gen, ok := c.mic.follows(rp.Identity()); ok {
				go c.read(remote, gen)
			}
		}
	}
	cb.OnDisconnected = func() {
		slog.Info("room_left", "call_id", c.id, "reason", c.room.DisconnectReason().String())
		select {
		case left <- struct{}{}:
		default:
		}
	}
	// Nobody is heard until someone takes control.
	c.room = lksdk.NewRoom(cb)
	if err := c.room.JoinWithToken(url, token, lksdk.WithAutoSubscribe(false)); err != nil {
		return err
	}
	defer c.room.Disconnect()
	if c.speaker, err = newSpeaker(c.room); err != nil {
		return err
	}
	go c.speaker.run(ctx)
	// Ming's session opens when someone first takes control, in the background.
	c.broken, c.first = true, &c.sess.voice
	defer c.close(cancel)
	slog.Info("call_joined", "call_id", c.id, "job_id", job.Id)
	c.announce(nil, nil)

	tick := time.NewTicker(hearEvery)
	defer tick.Stop()
	leave := time.After(leaveAfter)
	for {
		select {
		case e := <-c.events:
			c.handle(e)
		case <-tick.C:
			c.tick()
		case <-left:
			return nil
		case <-ended:
			return nil
		case <-shutdown.Done():
			return nil
		case <-leave:
			slog.Info("grant_ending", "call_id", c.id)
			return nil
		}
	}
}

func (c *call) post(e any) bool {
	select {
	case c.events <- e:
		return true
	case <-c.ctx.Done():
		return false
	}
}

// close ends the call's sessions: the current one, a parked one, and one still being opened.
func (c *call) close(cancel context.CancelFunc) {
	cancel()
	c.mu.Lock()
	c.over = true
	c.mu.Unlock()
	c.hangUp()
	if c.parked != nil {
		c.parked.close()
	}
	for {
		select {
		case e := <-c.events:
			if o, ok := e.(connected); ok {
				o.close()
			}
		default:
			return
		}
	}
}

// open opens a Ming session (`v`, or a renewed one) and its other sockets in the background.
func (c *call) open(v *voice) {
	if c.opening {
		return
	}
	c.opening = true
	kept := append([]string(nil), c.kept...)
	go func() {
		var out connected
		if v == nil {
			var renewed voice
			if renewed, out.err = c.s.renew(c.ctx, c.sess.Grant, kept); out.err == nil {
				v = &renewed
			}
		}
		if out.err == nil {
			out = c.dial(*v)
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.over || !c.post(out) {
			out.close()
		}
	}()
}

// dial opens a Ming session through the gateway, then the media service and the encryption
// service for its stream. Nothing is left open when one fails.
func (c *call) dial(v voice) (out connected) {
	if out.gateway, out.err = c.s.openGateway(c.ctx, v.GatewayTicket); out.err != nil {
		return out
	}
	stream := out.gateway.stream
	if out.media, out.err = c.s.openMedia(c.ctx, c.id, c.sess.CallKeyForMedia, stream); out.err == nil {
		out.answers, out.err = c.s.openAnswers(c.ctx, c.sess.Grant, stream)
	}
	if out.err != nil {
		out.close()
		return connected{err: out.err}
	}
	return out
}

// adopt makes an opened Ming session and its sockets the call's, and tells Ming who is talking.
func (c *call) adopt(o connected) {
	c.hangUp()
	c.gen++
	gateway := o.gateway
	c.gateway, c.media, c.answers, c.reset, c.speaking, c.turn, c.replying, c.broken = gateway, o.media, o.answers, true, false, nil, "", false
	c.requested, c.cancelOnStart, c.held, c.heardAt = time.Time{}, false, false, time.Now()
	c.brain.turns, c.brain.replying = 0, ""
	go func(g *gatewayConn, gen int) {
		err := g.read(func(f fromGateway) { c.post(gatewayEvt{gen, f}) })
		c.post(gatewayGone{gen, err})
	}(gateway, c.gen)
	if g := c.greetLater; g != nil {
		c.do([]any{*g})
	} else if p := c.brain.controller; p != nil {
		c.send(map[string]any{"type": "present", "name": p.Name})
	}
}

// quiet reports whether a renewed session can take over: nobody speaking, no reply asked for or on.
func (c *call) quiet() bool {
	return !c.speaking && c.replying == "" && c.requested.IsZero() && len(c.turn) == 0 && !c.speaker.busy()
}

// connect opens and adopts `v` at once (tests).
func (c *call) connect(v voice) error {
	o := c.dial(v)
	if o.err == nil {
		c.adopt(o)
	}
	return o.err
}

func (c *call) hangUp() {
	if c.gateway != nil {
		c.gateway.close()
		c.gateway = nil
	}
	if c.media != nil {
		c.media.close()
		c.media = nil
	}
	if c.answers != nil {
		c.answers.close()
		c.answers = nil
	}
}

// renew asks for a new Ming session told what was said; the current one serves until it is open.
func (c *call) renew() {
	c.open(nil)
}

func (c *call) handle(e any) {
	switch e := e.(type) {
	case dataIn:
		m, ok := controlFor(e.payload, c.identity)
		if !ok {
			slog.Info("control_ignored", "call_id", c.id)
			return
		}
		c.do(c.brain.on(intentOf(m, c.nameOf)))
	case joinedEvt:
		c.announce(c.brain.controller, []string{e.id})
	case leftEvt:
		c.do(c.brain.on(left{e.id}))
	case publishedEvt:
		c.subscribe()
	case gatewayEvt:
		if e.gen == c.gen {
			c.fromGateway(e.f)
		}
	case gatewayGone:
		if e.gen == c.gen && c.ctx.Err() == nil {
			slog.Warn("ming_session_lost", "call_id", c.id, "error", e.err)
			c.broken = true
		}
	case connected:
		c.opening = false
		if e.err != nil {
			c.delay = min(max(2*c.delay, retryAfter), maxRetryAfter)
			wait := c.delay*4/5 + rand.N(c.delay*2/5)
			slog.Warn("voice_not_ready", "call_id", c.id, "error", e.err, "retry_in", wait)
			c.broken, c.retryAt = true, time.Now().Add(wait)
			return
		}
		c.delay = 0
		if c.gateway != nil && !c.broken && !c.quiet() {
			c.parked = &e
			return
		}
		c.adopt(e)
		slog.Info("voice_ready", "call_id", c.id, "lines", len(c.kept))
	}
}

// controlFor reads a server data message as control for `identity`; not ok for anything else.
func controlFor(payload []byte, identity string) (message, bool) {
	var m message
	if json.Unmarshal(payload, &m) != nil || m.Agent != identity || m.From.ID == "" {
		return message{}, false
	}
	switch m.Type {
	case "ai_voice_toggle", "ai_control_request", "ai_control_transfer":
		return m, true
	}
	return message{}, false
}

// intentOf is a control message as the brain takes it, with each person's name from the room.
func intentOf(m message, nameOf func(id string) string) control {
	kind := map[string]string{"ai_control_request": "request", "ai_control_transfer": "transfer"}[m.Type]
	if m.Type == "ai_voice_toggle" {
		kind = map[bool]string{true: "voice_on", false: "voice_off"}[m.Enabled]
	}
	return control{Kind: kind, From: person{m.From.ID, nameOf(m.From.ID)}, To: person{m.NewControllerID, nameOf(m.NewControllerID)}}
}

// nameOf is a participant's name as LiveKit has it in the room; its identity when it has none.
func (c *call) nameOf(id string) string {
	if c.room != nil && id != "" {
		if p := c.room.GetParticipantByIdentity(id); p != nil && p.Name() != "" {
			return p.Name()
		}
	}
	return id
}

func (c *call) fromGateway(f fromGateway) {
	switch f.Type {
	case "response_started":
		c.requested = time.Time{}
		// Asked for before someone spoke again or let go: not theirs to hear now.
		if c.cancelOnStart || c.brain.controller == nil || c.speaking {
			c.cancelOnStart, c.cancelled[f.ResponseID] = false, true
			c.send(map[string]any{"type": "cancel"})
			return
		}
		c.replying = f.ResponseID
		c.do(c.brain.on(replyStarted{f.ResponseID}))
	case "audio":
		if c.cancelled[f.ResponseID] || c.answers == nil {
			return
		}
		out, err := c.answers.say(chunk{f.Seq, f.Data})
		c.play(out, err)
	case "line":
		c.pending[f.ResponseID] = append(c.pending[f.ResponseID], f.Data)
	case "response_done":
		cancelled := f.Cancelled || c.cancelled[f.ResponseID]
		if !cancelled && c.answers != nil {
			out, err := c.answers.sayEnd()
			c.play(out, err)
		}
		if f.ResponseID == c.replying {
			c.replying = ""
		}
		c.do(c.brain.on(replyDone{f.ResponseID, cancelled}))
		delete(c.pending, f.ResponseID)
		if c.held && c.requested.IsZero() && c.replying == "" {
			c.held = false
			c.sendTurn(true)
		}
		if g := c.greetLater; g != nil && c.requested.IsZero() && c.replying == "" && c.gateway != nil && !c.broken {
			c.do([]any{*g})
		}
	case "error":
		slog.Warn("ming_error", "call_id", c.id, "code", oneLine(f.Code))
		if f.Code == "session_full" {
			// No more audio here: the session in hand is lost, and the next taken up at once.
			c.broken = true
			c.do(c.brain.on(sessionFull{}))
		}
	}
}

func (c *call) play(out frames, err error) {
	if err != nil {
		slog.Warn("media_lost", "call_id", c.id, "error", err)
		c.broken = true
		return
	}
	c.speaker.enqueue(out.Frames)
}

// tick sends the person in control's new audio to the media service, and tells the brain what it heard.
func (c *call) tick() {
	if c.parked != nil && (c.broken || c.quiet()) {
		p := *c.parked
		c.parked = nil
		c.adopt(p)
	}
	if c.broken {
		if c.brain.controller != nil && !c.opening && time.Now().After(c.retryAt) {
			c.open(c.first)
			c.first = nil
		}
		return
	}
	if !c.requested.IsZero() && time.Since(c.requested) > replyTimeout {
		slog.Warn("reply_not_started", "call_id", c.id)
		c.broken = true
		return
	}
	fs, end := c.mic.take()
	if len(fs) == 0 && !end && !c.reset && time.Since(c.heardAt) < keepAliveEvery {
		return
	}
	if len(fs) == 0 && c.answers != nil {
		// The encryption service's socket too: it is quiet between answers.
		if err := c.answers.ping(); err != nil {
			slog.Warn("answers_lost", "call_id", c.id, "error", err)
			c.broken = true
			return
		}
	}
	h, err := c.media.hear(fs, end, c.reset)
	if err != nil {
		slog.Warn("media_lost", "call_id", c.id, "error", err)
		c.broken = true
		return
	}
	c.reset, c.heardAt = false, time.Now()
	if h.Speaking && !c.speaking {
		c.do(c.brain.on(speechStarted{c.speaker.busy()}))
	}
	c.speaking = h.Speaking
	for _, t := range h.Turns {
		// The turn's length in 200 ms chunks: nothing the media service wrote goes into the log.
		slog.Info("colleague_turn", "call_id", c.id, "chunks", len(t.Chunks))
		c.turn = append(c.turn, t.Chunks...)
		c.do(c.brain.on(turnEnded{c.speaker.busy()}))
	}
}

// do carries out the brain's actions.
func (c *call) do(actions []any) {
	for _, a := range actions {
		switch a := a.(type) {
		case listen:
			c.mic.follow(a.To)
			c.sendTurn(false)
			c.reset, c.held = true, false
			c.subscribe()
		case announce:
			c.announce(a.Controller, nil)
		case greet:
			if c.gateway == nil || c.broken {
				c.greetLater = &a
				continue
			}
			// A reply asked for and not started (the last person's): it is stopped as it starts, and
			// the greeting goes once it is done, so Ming is never asked for two at once.
			if !c.requested.IsZero() {
				c.cancelOnStart, c.greetLater = true, &a
				continue
			}
			c.greetLater = nil
			c.ask(map[string]any{"type": "greet", "name": a.Name, "previous": nonEmpty(a.Previous)})
		case release:
			c.greetLater = nil
			c.send(map[string]any{"type": "left", "name": a.Name})
		case stop:
			c.cancelOnStart = !c.requested.IsZero()
			if c.replying != "" {
				c.cancelled[c.replying] = true
				c.send(map[string]any{"type": "cancel"})
				c.replying = ""
			}
			if c.answers != nil {
				if err := c.answers.drop(); err != nil {
					c.broken = true
				}
			}
			c.speaker.clear()
		case sendTurn:
			// A reply asked for and not started: it is stopped as it starts, and this turn goes after it.
			if !c.requested.IsZero() {
				c.cancelOnStart, c.held = true, true
				continue
			}
			c.sendTurn(true)
		case dropTurn:
			c.sendTurn(false)
		case keepLine:
			c.kept = append(c.kept, c.pending[a.ID]...)
			if len(c.kept) > maxKeptLines {
				c.kept = c.kept[len(c.kept)-maxKeptLines:]
			}
		case renew:
			c.renew()
		}
	}
}

// oneLine is `s` without line breaks, for a log line.
func oneLine(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\n", ""), "\r", "")
}

func nonEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// sendTurn sends the turn in hand: committed (Ming answers it) or discarded. Either way every chunk
// goes, as the gateway takes them only in order.
func (c *call) sendTurn(commit bool) {
	if len(c.turn) == 0 {
		return
	}
	for _, ch := range c.turn {
		c.send(map[string]any{"type": "audio", "seq": ch.Seq, "data": ch.Data})
	}
	c.turn = nil
	if commit {
		c.ask(map[string]any{"type": "commit"})
	} else {
		c.send(map[string]any{"type": "discard"})
	}
}

// ask sends what makes Ming reply.
func (c *call) ask(v any) {
	c.send(v)
	c.requested = time.Now()
}

// send writes to the Ming session; a failed write loses it.
func (c *call) send(v any) {
	if c.gateway == nil {
		return
	}
	if err := c.gateway.send(v); err != nil {
		slog.Warn("ming_session_lost", "call_id", c.id, "error", err)
		c.broken = true
	}
}

// subscribe follows the person in control's microphone and nothing else.
func (c *call) subscribe() {
	target, _ := c.mic.target()
	for _, rp := range c.room.GetRemoteParticipants() {
		for _, pub := range rp.TrackPublications() {
			p, ok := pub.(*lksdk.RemoteTrackPublication)
			if !ok || p.Kind() != lksdk.TrackKindAudio {
				continue
			}
			want := target != "" && rp.Identity() == target && p.Source() == livekit.TrackSource_MICROPHONE
			if err := p.SetSubscribed(want); err != nil {
				slog.Warn("subscribe_failed", "call_id", c.id, "error", err)
			}
		}
	}
}

// announce tells the room (or `to`) who has control, as a packet the encryption service encrypted:
// their identity only, as each browser has their name. In order, off the call's loop: a slow
// encryption service holds up nothing else.
func (c *call) announce(controller *person, to []string) {
	controlled := map[string]any{"type": "ai_controller_changed"}
	if controller != nil {
		controlled["controller"] = controller.ID
	}
	c.later.Do(func() {
		c.outbox = make(chan func(), maxOutbox)
		go func(out chan func()) {
			for {
				select {
				case f := <-out:
					f()
				case <-c.ctx.Done():
					return
				}
			}
		}(c.outbox)
	})
	send := func() {
		p, err := c.s.status(c.ctx, c.sess.Grant, controlled)
		if err != nil {
			slog.Warn("status_not_sent", "call_id", c.id, "error", err)
			return
		}
		c.publish(p, to)
	}
	select {
	case c.outbox <- send:
	default:
		slog.Warn("status_dropped", "call_id", c.id)
	}
}

func (c *call) publish(p packet, to []string) {
	if err := agent.Publish(c.room, p, to...); err != nil {
		slog.Warn("publish_failed", "call_id", c.id, "error", err)
	}
}

// read collects the person in control's microphone frames until it is gone or control moves.
func (c *call) read(remote *webrtc.TrackRemote, gen int) {
	sif := c.room.SifTrailer()
	for {
		pkt, _, err := remote.ReadRTP()
		if err != nil || !c.mic.add(gen, pkt.SequenceNumber, pkt.Timestamp, pkt.Payload, sif) {
			return
		}
	}
}

// mic is the person in control's microphone: whose it is, and its frames not yet sent.
type mic struct {
	mu     sync.Mutex
	who    string
	gen    int
	frames []frame
	last   time.Time
	ended  bool
}

func (m *mic) follow(p *person) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.who, m.gen, m.frames, m.ended = "", m.gen+1, nil, true
	if p != nil {
		m.who = p.ID
	}
}

func (m *mic) target() (string, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.who, m.gen
}

// follows reports whether `identity`'s microphone is the one to hear, and its generation.
func (m *mic) follows(identity string) (int, bool) {
	who, gen := m.target()
	return gen, who != "" && who == identity
}

// add keeps a frame of generation `gen`; false once that generation is over.
func (m *mic) add(gen int, seq uint16, ts uint32, payload, sif []byte) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if gen != m.gen {
		return false
	}
	// The server fills a mute with frames of its own, which end with the room's trailer.
	if len(payload) == 0 || (len(sif) > 0 && bytes.HasSuffix(payload, sif)) {
		return true
	}
	m.frames = append(m.frames, frame{Seq: seq, TS: ts, Payload: payload})
	if len(m.frames) > maxMicFrames {
		m.frames = append(m.frames[:0], m.frames[len(m.frames)-maxMicFrames:]...)
	}
	m.last, m.ended = time.Now(), false
	return true
}

// take returns the frames not yet sent, and whether the speech in them ends (the microphone went quiet).
func (m *mic) take() ([]frame, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	fs := m.frames
	m.frames = nil
	end := len(fs) == 0 && !m.ended && time.Since(m.last) > idleAfter
	if end {
		m.ended = true
	}
	return fs, end
}

// speaker is the colleague's microphone track: frames the encryption service encrypted, played in time.
type speaker struct {
	track *lksdk.LocalTrack
	mu    sync.Mutex
	queue [][]byte
}

func newSpeaker(room *lksdk.Room) (*speaker, error) {
	track, err := lksdk.NewLocalSampleTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2})
	if err != nil {
		return nil, err
	}
	// Marked encrypted: its frames are, by the encryption service with the frame key, as every client's are.
	opts := &lksdk.TrackPublicationOptions{Name: "xyne-colleague-voice", Source: livekit.TrackSource_MICROPHONE, Encryption: livekit.Encryption_GCM}
	if _, err := room.LocalParticipant.PublishTrack(track, opts); err != nil {
		return nil, err
	}
	return &speaker{track: track}, nil
}

func (s *speaker) run(ctx context.Context) {
	tick := time.NewTicker(frameEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		s.mu.Lock()
		var next []byte
		if len(s.queue) > 0 {
			next, s.queue = s.queue[0], s.queue[1:]
		}
		s.mu.Unlock()
		if next != nil {
			if err := s.track.WriteSample(media.Sample{Data: next, Duration: frameEvery}, nil); err != nil && !errors.Is(err, context.Canceled) {
				slog.Warn("voice_frame_lost", "error", err)
			}
		}
	}
}

func (s *speaker) enqueue(frames [][]byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.queue = append(s.queue, frames...)
}

func (s *speaker) clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.queue = nil
}

// busy reports whether the colleague's voice is still to be heard.
func (s *speaker) busy() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queue) > 0
}
