package transcriber

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	// How long after someone starts to speak Meet's page shows it.
	shownAfter = 300 * time.Millisecond
	// Longer than any utterance and its way here.
	shownFor = 10 * time.Minute
	// Who speaks when Meet does not show it.
	unknownSpeaker = "Google Meet"
)

// person is someone in a Google Meet meeting, as its page shows them.
type person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// voices tells who is heard in a Google Meet meeting. The audio names a voice only by a number; the
// page shows who is speaking. Each utterance is time that both can be compared in, so a voice
// is whoever was shown for most of what it has said.
type voices struct {
	mu     sync.Mutex
	shown  []shown // in order of time
	now    time.Time
	votes  map[uint32]map[person]time.Duration
	people []string
}

// shown is who Meet shows speaking from `at` on, until the next.
type shown struct {
	person *person // nil: nobody
	at     time.Time
}

func (v *voices) show(p *person, at time.Time) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.shown = append(v.shown, shown{p, at})
	old := slices.IndexFunc(v.shown, func(s shown) bool { return at.Sub(s.at) < shownFor })
	if old > 1 {
		v.shown = slices.Delete(v.shown, 0, old-1) // the last old one still holds
	}
}

// reach notes how far the meeting has got.
func (v *voices) reach(at time.Time) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.now = at
}

func (v *voices) meet(people []string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.people = slices.Sorted(slices.Values(people))
}

func (v *voices) names() []string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.people
}

// of returns who spoke with this voice from `since` until now. Without a number of its own (`known`
// is false) different people can share a voice, so then only this time counts.
func (v *voices) of(voice uint32, known bool, since time.Time) speakerRef {
	v.mu.Lock()
	defer v.mu.Unlock()
	votes := map[person]time.Duration{}
	if known {
		if v.votes == nil {
			v.votes = map[uint32]map[person]time.Duration{}
		}
		if v.votes[voice] == nil {
			v.votes[voice] = votes
		}
		votes = v.votes[voice]
	}
	since = since.Add(shownAfter)
	for i, s := range v.shown {
		until := v.now
		if i+1 < len(v.shown) {
			until = v.shown[i+1].at
		}
		if s.at.Before(since) {
			s.at = since
		}
		if spoke := until.Sub(s.at); spoke > 0 && s.person != nil {
			votes[*s.person] += spoke
		}
	}
	var who person
	for p, spoke := range votes {
		if spoke > votes[who] || (spoke == votes[who] && p.ID < who.ID) {
			who = p
		}
	}
	return who.ref()
}

// ref names the person as the backend does (its meetBotService.ts, botIdentity and speakerName).
func (p person) ref() speakerRef {
	if p.ID == "" {
		return speakerRef{Name: unknownSpeaker, Identity: "meet-bot-default"}
	}
	sum := sha256.Sum256([]byte(p.ID))
	ref := speakerRef{Name: strings.Join(strings.Fields(p.Name), " "), Identity: "meet-bot-" + hex.EncodeToString(sum[:])[:16]}
	if ref.Name == "" {
		ref.Name = unknownSpeaker
	}
	return ref
}
