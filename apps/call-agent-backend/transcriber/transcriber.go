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
	// EncryptionSigner signs every call to the encryption service (CALL_AGENT_SIGNING_KEY).
	EncryptionSigner *Signer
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
		service{url: c.BackendURL + "/internal/transcription-agent", header: "x-api-key", secret: c.BackendKey},
		service{url: c.MediaURL, header: "Authorization", secret: "Bearer " + c.MediaToken},
		service{url: c.GatewayURL},
		service{url: c.EncryptionURL + "/internal/encryption/transcription", signer: c.EncryptionSigner},
	)}
}
