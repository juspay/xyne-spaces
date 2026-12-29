package colleague

import (
	"reflect"
	"testing"
)

var (
	asha = person{"u1", "Asha"}
	ravi = person{"u2", "Ravi"}
)

func expect(t *testing.T, got []any, want ...any) {
	t.Helper()
	if len(want) == 0 {
		want = nil
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v\nwant %#v", got, want)
	}
}

func TestControlFollowsTheDashboardsRules(t *testing.T) {
	var b brain
	// Anyone takes control when nobody has it, and is greeted.
	expect(t, b.on(control{Kind: "voice_on", From: asha}), listen{&asha}, announce{&asha}, greet{"Asha", ""})
	// Nobody else takes it, or lets it go, or hands it on.
	expect(t, b.on(control{Kind: "request", From: ravi}))
	expect(t, b.on(control{Kind: "voice_off", From: ravi}))
	expect(t, b.on(control{Kind: "transfer", From: ravi, To: ravi}))
	// The person in control hands it on: the new one is greeted, told whom from.
	expect(t, b.on(control{Kind: "transfer", From: asha, To: ravi}), listen{&ravi}, announce{&ravi}, greet{"Ravi", "Asha"})
	// And lets go: nothing more is said, and Ming hears so.
	expect(t, b.on(control{Kind: "voice_off", From: ravi}), listen{nil}, announce{nil}, stop{}, release{"Ravi"})
	expect(t, b.on(control{Kind: "voice_off", From: ravi}))
	// "Ask" takes it too when it is free.
	expect(t, b.on(control{Kind: "request", From: ravi}), listen{&ravi}, announce{&ravi}, greet{"Ravi", ""})
}

func TestThePersonInControlLeaving(t *testing.T) {
	b := brain{controller: &asha}
	expect(t, b.on(left{"u2"}))
	expect(t, b.on(left{"u1"}), listen{nil}, announce{nil}, stop{}, release{"Asha"})
}

func TestTurnsGoToMingOnlyFromThePersonInControl(t *testing.T) {
	var b brain
	expect(t, b.on(turnEnded{}), dropTurn{})
	b.on(control{Kind: "voice_on", From: asha})
	expect(t, b.on(turnEnded{}), sendTurn{})
	expect(t, b.on(replyStarted{"r1"}))
	// Talking over the colleague stops it, and the turn still goes.
	expect(t, b.on(speechStarted{}), stop{})
	expect(t, b.on(turnEnded{Audible: true}), stop{}, sendTurn{})
	expect(t, b.on(speechStarted{}))
}

func TestWhatMingSaidIsKeptUnlessItWasCut(t *testing.T) {
	b := brain{controller: &asha}
	b.on(replyStarted{"r1"})
	expect(t, b.on(replyDone{"r1", false}), keepLine{"r1"})
	b.on(replyStarted{"r2"})
	expect(t, b.on(replyDone{"r2", true}))
}

func TestANewMingSessionAfterItsTurns(t *testing.T) {
	b := brain{controller: &asha}
	for range MaxTurns {
		b.on(turnEnded{})
	}
	b.on(replyStarted{"r8"})
	expect(t, b.on(replyDone{"r8", false}), keepLine{"r8"}, renew{})
	if b.turns != 0 {
		t.Fatal("the new session's turns count from zero")
	}
	// Or when Ming refuses more audio.
	b.on(replyStarted{"r9"})
	expect(t, b.on(sessionFull{}), renew{})
	if b.replying != "" {
		t.Fatal("no reply survives its session")
	}
}

func TestControlChangingCutsTheReply(t *testing.T) {
	b := brain{controller: &asha}
	b.on(replyStarted{"r1"})
	expect(t, b.on(control{Kind: "transfer", From: asha, To: ravi}), listen{&ravi}, announce{&ravi}, stop{}, greet{"Ravi", "Asha"})
}
