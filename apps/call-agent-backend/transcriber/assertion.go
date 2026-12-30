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

// The header each request to the backend is signed in.
const assertionHeader = "x-service-assertion"

// signer signs one short-lived assertion per request with this agent's own P-256 key (ES256): it
// names the method, the path and the exact body, and is used once.
type signer struct {
	key *ecdsa.PrivateKey
	kid string
}

// newSigner reads a PKCS#8 PEM P-256 private key. Its id is derived from the public key, so it is
// never configured: base64url of SHA-256 over the uncompressed point (0x04 || X || Y).
func newSigner(privateKeyPEM string) (*signer, error) {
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
	point, err := key.PublicKey.Bytes()
	if err != nil {
		return nil, fmt.Errorf("signing key: %w", err)
	}
	sum := sha256.Sum256(point)
	return &signer{key: key, kid: b64url(sum[:])}, nil
}

// sign answers the assertion for one request: `method` to `path` (no query) with exactly `body`.
func (s *signer) sign(method, path string, body []byte, now time.Time) (string, error) {
	header, err := json.Marshal(map[string]string{"alg": "ES256", "typ": "xyne-service+jwt", "kid": s.kid})
	if err != nil {
		return "", err
	}
	bodyHash := sha256.Sum256(body)
	payload, err := json.Marshal(map[string]any{
		"iss": "xyne-call-agent",
		"aud": "xyne-spaces",
		"iat": now.Unix(),
		"exp": now.Add(time.Minute).Unix(),
		"jti": rand.Text(),
		"htm": method,
		"htu": path,
		"bh":  hex.EncodeToString(bodyHash[:]),
	})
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

func b64url(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
