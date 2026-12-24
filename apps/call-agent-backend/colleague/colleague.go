// Package colleague is the keyless Xyne Colleague, the voice agent that talks with the person who
// hands it control of a call. Like xyne-transcriber it decides what happens but can neither hear
// nor read the call: the media service opens the person's audio and makes the colleague's voice,
// the egress gateway talks to Ming, and the encryption service opens the call's control messages
// and seals its status. The relay (call.go) carries what they seal for one another; the brain
// (brain.go) decides from intents alone.
package colleague

import (
	"net/http"
	"time"
)

// Name is how it shows in the call; its identity starts with IdentityPrefix, as every voice
// agent's does (packages/shared agentIdentity.ts), so the dashboard gives it a tile and controls.
const (
	Name           = "Xyne Colleague"
	IdentityPrefix = "agent-voice-colleague-"
)

// Identity is the colleague's LiveKit identity in the job `jobID`.
func Identity(jobID string) string { return IdentityPrefix + jobID }

// Config is where a Colleague finds the services it asks.
type Config struct {
	BackendURL, BackendKey string
	MediaURL, MediaToken   string
	GatewayURL             string
	EncryptionURL          string
}

type Colleague struct{ services *services }

func New(c Config) *Colleague {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.IdleConnTimeout = 30 * time.Second
	return &Colleague{services: &services{
		http:       &http.Client{Transport: transport},
		backend:    service{URL: c.BackendURL + "/internal/transcription-agent", Header: "x-api-key", Secret: c.BackendKey},
		media:      service{URL: c.MediaURL, Header: "Authorization", Secret: "Bearer " + c.MediaToken},
		gateway:    service{URL: c.GatewayURL},
		encryption: service{URL: c.EncryptionURL + "/internal/encryption/colleague"},
	}}
}
