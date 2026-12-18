package main

import (
	"context"
	"slices"
	"testing"
	"time"
)

func testTrack(s *services) *track {
	c := &call{id: "room", services: s, ctx: context.Background()}
	c.enabled.Store(true)
	return &track{call: c, quiet: true, speaker: func() speakerRef { return speakerRef{} }}
}

// hear adds 20 ms frames that arrived `ago`, numbered and timed from their index.
func (t *track) hear(ago time.Duration, seqs ...int) {
	for _, i := range seqs {
		t.add(frame{Seq: uint16(65534 + i), TS: uint32(i * 960), arrived: time.Now().Add(-ago)})
	}
}

func timestamps(frames []frame) []int {
	out := []int{}
	for _, f := range frames {
		out = append(out, int(f.TS/960))
	}
	return out
}

func TestFramesAreOrderedOnceAcrossTheSequenceWrap(t *testing.T) {
	tr := testTrack(nil)
	tr.hear(0, 0, 1, 3, 2, 3, 5, 4, 0)
	if got := timestamps(tr.frames); !slices.Equal(got, []int{0, 1, 2, 3, 4, 5}) {
		t.Fatal(got)
	}
}

func TestOnlySettledNewFramesAreSearched(t *testing.T) {
	tr := testTrack(nil)
	if frames, end := tr.unsearched(false); frames != nil || end {
		t.Fatal("an empty track has nothing to search")
	}
	tr.hear(100*time.Millisecond, 0, 1, 2, 3)
	tr.hear(0, 4) // a packet before it may still come
	frames, end := tr.unsearched(false)
	if got := timestamps(frames); !slices.Equal(got, []int{0, 1, 2, 3}) || end {
		t.Fatal(got, end)
	}
	tr.state, tr.resume, tr.searched = "s", 2*960, frames[3].Seq
	if frames, _ := tr.unsearched(false); frames != nil {
		t.Fatal("nothing new has settled")
	}
	tr.frames[4].arrived = time.Now().Add(-100 * time.Millisecond)
	if frames, _ := tr.unsearched(false); !slices.Equal(timestamps(frames), []int{2, 3, 4}) {
		t.Fatal("the next search starts at resume")
	}
}

func TestSpeechEndsOnceWhenAudioStops(t *testing.T) {
	for name, stop := range map[string]func(*track) bool{
		"muted":        func(tr *track) bool { tr.frames[1].arrived = time.Now().Add(-2 * time.Second); return false },
		"switched off": func(tr *track) bool { tr.call.enabled.Store(false); return false },
		"gone":         func(*track) bool { return true },
	} {
		tr := testTrack(nil)
		tr.hear(0, 0, 1)
		last := stop(tr)
		if frames, end := tr.unsearched(last); !end || len(frames) != 2 {
			t.Errorf("%s: the speech did not end", name)
		}
		if _, end := tr.unsearched(last); end {
			t.Errorf("%s: the speech ended twice", name)
		}
	}
}

func TestAFailedSearchLosesNothing(t *testing.T) {
	answers := []any{400, speechAnswer{State: "s1", Resume: 3 * 960, Keep: 2 * 960}}
	var asked []map[string]any
	tr := testTrack(newServices(service{}, fake(t, func(_ string, body map[string]any) any {
		asked = append(asked, body)
		return answers[len(asked)-1]
	}), service{}, service{}))
	tr.hear(2*time.Second, 0, 1, 2, 3, 4)
	if tr.search(context.Background(), false) == nil {
		t.Fatal("expected an error")
	}
	if err := tr.search(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	if n := len(asked[1]["frames"].([]any)); n != 5 || asked[1]["end"] != true {
		t.Fatalf("the second search had %d frames, end %v", n, asked[1]["end"])
	}
	if got := timestamps(tr.frames); tr.state != "s1" || !slices.Equal(got, []int{2, 3, 4}) {
		t.Fatal(tr.state, got)
	}
}
