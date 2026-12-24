// Package colleague is the keyless Xyne Colleague: it relays what the media service, the gateway and
// the encryption service seal for one another (call.go), and decides from intents alone (brain.go).
package colleague

import (
	"net/http"
	"time"
)

// Name is how it shows in the call; IdentityPrefix gives it the dashboard's voice-agent tile.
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
