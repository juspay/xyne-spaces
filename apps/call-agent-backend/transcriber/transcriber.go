// Package transcriber is xyne-transcriber, the agent that transcribes calls. It decides what happens
// when in a call, but can neither hear nor read it: the media service finds the speech and cuts it
// out, the egress gateway has it transcribed, the encryption service makes the captions and the
// transcript, and all that passes through here is encrypted.
package transcriber

import (
	"context"

	"cloud.google.com/go/storage"
)

// Config is where a Transcriber finds the services it asks, and its bucket.
type Config struct {
	BackendURL           string
	MediaURL, MediaToken string
	GatewayURL           string
	EncryptionURL        string
	// SigningKey (PKCS#8 PEM, P-256) signs every request to the backend and to the encryption
	// service, under the key id derived from its public key.
	SigningKey string
	Bucket     *storage.BucketHandle
	// STTStreaming transcribes speech as it goes (the gateway's /stt/stream); off, each speech
	// goes whole once it ends (/deliver).
	STTStreaming bool
}

type Transcriber struct {
	services  *services
	bucket    *storage.BucketHandle
	streaming bool
}

func New(c Config) (*Transcriber, error) {
	toBackend, err := newSigner(c.SigningKey, audBackend)
	if err != nil {
		return nil, err
	}
	toEncryption, err := newSigner(c.SigningKey, audEncryption)
	if err != nil {
		return nil, err
	}
	return &Transcriber{bucket: c.Bucket, streaming: c.STTStreaming, services: newServices(
		service{url: c.BackendURL + "/internal/transcription-agent", signer: toBackend},
		service{url: c.MediaURL, header: "Authorization", secret: "Bearer " + c.MediaToken},
		service{url: c.GatewayURL},
		service{url: c.EncryptionURL + "/internal/encryption/transcription", signer: toEncryption},
	)}, nil
}

// WorkerToken is a fresh LiveKit token to register as a worker with.
func (t *Transcriber) WorkerToken(ctx context.Context) (string, error) {
	return t.services.workerToken(ctx)
}
