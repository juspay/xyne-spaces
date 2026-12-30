package transcriber

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The header each request to the backend and the encryption service is signed in, its JWT type, and
// the two services' names.
const (
	assertionHeader = "x-service-assertion"
	assertionTyp    = "xyne-service+jwt"
	assertionIssuer = "xyne-call-agent"
	audBackend      = "xyne-spaces"
	audEncryption   = "xyne-encryption"
	// How long one assertion lives: it is made for one request, at the moment it is sent.
	assertionLifetime = 60 * time.Second
)

// signer signs one short-lived assertion per request to one service (`aud`) with this agent's own
// P-256 key (ES256): it names the method, the path, the exact body and the scope token sent with it,
// and is used once.
type signer struct {
	key *ecdsa.PrivateKey
	kid string
	aud string
}

// newSigner reads a PKCS#8 PEM P-256 private key, for requests to `aud`; its id is derived from the
// public key (keyID).
func newSigner(privateKeyPEM, aud string) (*signer, error) {
	block, _ := pem.Decode([]byte(strings.ReplaceAll(privateKeyPEM, `\n`, "\n")))
	if block == nil {
		return nil, errors.New("signing key is not PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("signing key: %w", err)
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("signing key is not a P-256 key")
	}
	kid, err := keyID(&key.PublicKey)
	if err != nil {
		return nil, fmt.Errorf("signing key: %w", err)
	}
	return &signer{key: key, kid: kid, aud: aud}, nil
}

// keyID is a P-256 public key's id: base64url (no padding) of SHA-256 over its uncompressed point
// (0x04 || X || Y). Anyone holding the public key computes the same id, so it is never configured.
func keyID(pub *ecdsa.PublicKey) (string, error) {
	point, err := pub.Bytes()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(point)
	return b64url(sum[:]), nil
}

// sign answers the assertion for one request: `method` to `path` (no query) with exactly `body`,
// sending `scopeToken` as its `x-scope-token` ("" when it sends none). The assertion also carries a
// hash of that token (`sth`), so the token can't be sent on under another signature.
func (s *signer) sign(method, path string, body []byte, scopeToken string, now time.Time) (string, error) {
	bodyHash := sha256.Sum256(body)
	header, err := json.Marshal(map[string]string{"alg": "ES256", "typ": assertionTyp, "kid": s.kid})
	if err != nil {
		return "", err
	}
	claims := map[string]any{
		"iss": assertionIssuer,
		"aud": s.aud,
		"iat": now.Unix(),
		"exp": now.Add(assertionLifetime).Unix(),
		"jti": rand.Text(),
		"htm": strings.ToUpper(method),
		"htu": path,
		"bh":  hex.EncodeToString(bodyHash[:]),
	}
	if scopeToken != "" {
		claims["sth"] = scopeTokenHash(scopeToken)
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	input := b64url(header) + "." + b64url(payload)
	digest := sha256.Sum256([]byte(input))
	r, sv, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		return "", err
	}
	// JWS ES256 is the raw r||s, each 32 bytes.
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	sv.FillBytes(sig[32:])
	return input + "." + b64url(sig), nil
}

// scopeTokenHash is `sth`: base64url (no padding) of SHA-256 over the exact `x-scope-token` value.
func scopeTokenHash(scopeToken string) string {
	sum := sha256.Sum256([]byte(scopeToken))
	return b64url(sum[:])
}

func b64url(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
