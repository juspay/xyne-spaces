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
	"strings"
	"time"
)

// The agent's name in what it signs: the encryption service finds its public key under it (its
// `sign` row in service_keys).
const signerName = "xyne-call-agent"

// Signer signs the agent's calls to the encryption service with the agent's own P-256 key: a
// service assertion (header x-service-assertion, the format the backend and Claw use), bound to
// one method, path and exact body. The encryption service takes no unsigned call.
type Signer struct {
	key *ecdsa.PrivateKey
	kid string
}

// NewSigner reads a PKCS#8 PEM P-256 private key (CALL_AGENT_SIGNING_KEY).
func NewSigner(pemText, kid string) (*Signer, error) {
	block, _ := pem.Decode([]byte(strings.ReplaceAll(pemText, `\n`, "\n")))
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("signing key must be a PKCS#8 PEM private key")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("signing key must be an EC P-256 key")
	}
	return &Signer{key: key, kid: kid}, nil
}

// assertion for `method path` on the service `aud`, with `body` as sent: claims iss, aud, iat,
// exp (60 s), jti (single use), htm, htu and bh (SHA-256 hex of the body).
func (s *Signer) assertion(aud, method, path string, body []byte) (string, error) {
	jti := make([]byte, 16)
	if _, err := rand.Read(jti); err != nil {
		return "", err
	}
	bodyHash := sha256.Sum256(body)
	now := time.Now().Unix()
	header, err := json.Marshal(map[string]string{"alg": "ES256", "typ": "xyne-service+jwt", "kid": s.kid})
	if err != nil {
		return "", err
	}
	claims, err := json.Marshal(map[string]any{
		"iss": signerName, "aud": aud, "iat": now, "exp": now + 60,
		"jti": base64.RawURLEncoding.EncodeToString(jti), "htm": strings.ToUpper(method), "htu": path,
		"bh": hex.EncodeToString(bodyHash[:]),
	})
	if err != nil {
		return "", err
	}
	input := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(input))
	r, sv, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		return "", err
	}
	// JWS ES256 wants the raw r||s, 32 bytes each.
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	sv.FillBytes(sig[32:])
	return input + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}
