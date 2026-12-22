package transcriber

import (
	"testing"

	"github.com/livekit/protocol/livekit"
)

func TestCallIsOverOnlyWhenTheServerEndedIt(t *testing.T) {
	over := map[livekit.DisconnectReason]bool{
		livekit.DisconnectReason_ROOM_DELETED:        true,
		livekit.DisconnectReason_ROOM_CLOSED:         true,
		livekit.DisconnectReason_PARTICIPANT_REMOVED: true,
	}
	for n := range livekit.DisconnectReason_name {
		reason := livekit.DisconnectReason(n)
		if callOver(reason) != over[reason] {
			t.Errorf("%s: over = %v", reason, callOver(reason))
		}
	}
}
