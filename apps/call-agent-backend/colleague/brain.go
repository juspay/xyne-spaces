package colleague

// The brain decides what the colleague does from what happens in the call, told as intents: who
// asked for control, that someone started speaking, that a turn ended, that a reply started or
// finished. It never sees audio, text or a message's body; the relay (call.go) carries those, sealed,
// and does what the brain answers.

// MaxTurns is how many spoken turns one Ming session takes before a new one (Ming's own limit on
// audio clips is near it).
const MaxTurns = 8

// person is a participant as LiveKit names them.
type person struct{ ID, Name string }

// Intents: what the brain is told.
type (
	// control is a control message for this colleague: its kind (voice_on, voice_off, request,
	// transfer), who sent it (LiveKit's word, not the message's) and, for a transfer, to whom.
	control struct {
		Kind     string
		From, To person
	}
	// left: a participant left the call.
	left struct{ ID string }
	// speechStarted: the person in control started speaking. `Audible`: the colleague's voice can
	// still be heard (a reply in progress or still playing).
	speechStarted struct{ Audible bool }
	// turnEnded: the person in control finished a turn, its audio sealed in hand.
	turnEnded    struct{ Audible bool }
	replyStarted struct{ ID string }
	replyDone    struct {
		ID        string
		Cancelled bool
	}
	// sessionFull: Ming refused more audio in this session.
	sessionFull struct{}
)

// Actions: what the relay is told to do.
type (
	// listen: follow this person's microphone (none: nobody's), from a fresh start.
	listen struct{ To *person }
	// announce: tell the room who has control.
	announce struct{ Controller *person }
	// greet: Ming greets the new person in control.
	greet struct{ Name, Previous string }
	// release: Ming hears that nobody talks with it any more.
	release struct{ Name string }
	// stop: stop speaking now: Ming's reply, its queued audio and what is still playing.
	stop struct{}
	// sendTurn: the turn in hand goes to Ming, which answers it. dropTurn: it is thrown away.
	sendTurn struct{}
	dropTurn struct{}
	// keepLine: what Ming said in this reply is kept for the next session.
	keepLine struct{ ID string }
	// renew: a new Ming session, told the lines kept so far.
	renew struct{}
)

type brain struct {
	controller *person
	// The reply Ming is making, if any.
	replying string
	// Spoken turns in this Ming session.
	turns int
}

// on returns what to do about one intent, in order.
func (b *brain) on(intent any) []any {
	switch i := intent.(type) {
	case control:
		return b.control(i)
	case left:
		if b.controller != nil && b.controller.ID == i.ID {
			return b.setController(nil)
		}
	case speechStarted:
		// Talking over the colleague stops it.
		if b.replying != "" || i.Audible {
			b.replying = ""
			return []any{stop{}}
		}
	case turnEnded:
		if b.controller == nil {
			return []any{dropTurn{}}
		}
		var out []any
		if b.replying != "" || i.Audible {
			b.replying = ""
			out = append(out, stop{})
		}
		b.turns++
		return append(out, sendTurn{})
	case replyStarted:
		b.replying = i.ID
	case replyDone:
		if i.ID == b.replying {
			b.replying = ""
		}
		var out []any
		if !i.Cancelled {
			out = append(out, keepLine{i.ID})
		}
		if b.turns >= MaxTurns && b.replying == "" {
			b.turns = 0
			out = append(out, renew{})
		}
		return out
	case sessionFull:
		b.turns, b.replying = 0, ""
		return []any{renew{}}
	}
	return nil
}

// control follows the dashboard's rules (python-agent colleague session.py): anyone may take
// control when nobody has it; only the person in control lets go of it or hands it on.
func (b *brain) control(c control) []any {
	holds := b.controller != nil && b.controller.ID == c.From.ID
	switch {
	case (c.Kind == "voice_on" || c.Kind == "request") && b.controller == nil:
		return b.setController(&c.From)
	case c.Kind == "voice_off" && holds:
		return b.setController(nil)
	case c.Kind == "transfer" && holds && c.To.ID != "":
		return b.setController(&c.To)
	}
	return nil
}

func (b *brain) setController(p *person) []any {
	previous := b.controller
	if (p == nil && previous == nil) || (p != nil && previous != nil && p.ID == previous.ID) {
		return nil
	}
	b.controller = p
	out := []any{listen{p}, announce{p}}
	// Whatever it was saying was for the last person in control; with nobody in control, nothing is.
	if b.replying != "" || p == nil {
		b.replying = ""
		out = append(out, stop{})
	}
	switch {
	case p != nil && previous != nil:
		out = append(out, greet{p.Name, previous.Name})
	case p != nil:
		out = append(out, greet{p.Name, ""})
	default:
		out = append(out, release{previous.Name})
	}
	return out
}
