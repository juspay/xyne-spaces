// Package transcriber is xyne-transcriber, the agent that transcribes calls. It decides what happens
// when in a call, but can neither hear nor read it: the media service finds the speech and cuts it
// out, the egress gateway has it transcribed, the encryption service makes the captions and the
// transcript, and all that passes through here is encrypted.
package transcriber

import "cloud.google.com/go/storage"

// Config is where a Transcriber finds the services it asks, and its bucket.
type Config struct {
	BackendURL, BackendKey string
	MediaURL, MediaToken   string
	GatewayURL             string
	EncryptionURL          string
	Bucket                 *storage.BucketHandle
	// STTStreaming transcribes speech as it goes (the gateway's /stt/stream); off, each speech
	// goes whole once it ends (/deliver).
	STTStreaming bool
}

type Transcriber struct {
	services  *services
	bucket    *storage.BucketHandle
	streaming bool
}

func New(c Config) *Transcriber {
	return &Transcriber{bucket: c.Bucket, streaming: c.STTStreaming, services: newServices(
		service{URL: c.BackendURL + "/internal/transcription-agent", Header: "x-api-key", Secret: c.BackendKey},
		service{URL: c.MediaURL, Header: "Authorization", Secret: "Bearer " + c.MediaToken},
		service{URL: c.GatewayURL},
		service{URL: c.EncryptionURL + "/internal/encryption/transcription"},
	)}
}
