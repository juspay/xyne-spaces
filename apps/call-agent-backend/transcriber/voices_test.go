package transcriber

import (
	"testing"
	"time"
)

func TestAVoiceIsWhoeverMeetShowsWhileItSpeaks(t *testing.T) {
	asha, ravi := &person{"p1", "Asha  Rao"}, &person{"p2", "Ravi"}
	start := time.Now()
	second := func(s float64) time.Time { return start.Add(time.Duration(s * float64(time.Second))) }
	var v voices
	name := func(voice uint32, known bool, from, to float64) string {
		v.reach(second(to))
		return v.of(voice, known, second(from)).Name
	}
	if got := name(1, true, 0, 1); got != unknownSpeaker {
		t.Fatal("nobody was shown yet:", got)
	}
	v.show(asha, second(1.2)) // shown a little late
	if got := name(1, true, 1, 6); got != "Asha Rao" {
		t.Fatal(got)
	}
	// Ravi answers; the page still shows Asha for a moment.
	v.show(ravi, second(7))
	if got := name(2, true, 6.5, 10); got != "Ravi" {
		t.Fatal(got)
	}
	// Asha says a word while Meet shows Ravi: her voice is known by now.
	if got := name(1, true, 11, 12); got != "Asha Rao" {
		t.Fatal(got)
	}
	// Voices without a number of their own go by the moment alone.
	if got := name(9, false, 11, 12); got != "Ravi" {
		t.Fatal(got)
	}
	v.show(nil, second(12))
	if got := name(9, false, 12, 13); got != unknownSpeaker {
		t.Fatal(got)
	}
}

func TestAPersonHasTheBackendsIdentity(t *testing.T) {
	// botIdentity('p1') in the backend's meetBotService.ts.
	if got := (person{"p1", ""}).ref(); got != (speakerRef{unknownSpeaker, "meet-bot-f64551fcd6f07823"}) {
		t.Fatal(got)
	}
}
