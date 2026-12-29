package transcriber

import (
	"fmt"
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

// The dashboard reads the state only from this topic, and only with a boolean `enabled`.
func TestTheStatePacketIsPlainAndOnTheTopicClientsRead(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		user := statePacket(enabled).ToProto().GetUser()
		want := fmt.Sprintf(`{"enabled":%t,"type":"transcription_state"}`, enabled)
		if string(user.GetPayload()) != want || user.GetTopic() != "ai-actions" {
			t.Fatal(string(user.GetPayload()), user.GetTopic())
		}
	}
}
