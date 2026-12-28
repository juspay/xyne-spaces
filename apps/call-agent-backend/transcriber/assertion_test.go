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
	"math/big"
	"strings"
	"testing"
	"time"
)

// testSigner is a signer with a fresh P-256 key, as main reads it (PKCS#8 PEM).
func testSigner(t *testing.T) *signer {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	s, err := newSigner(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "kid-1")
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestAnAssertionNamesTheRequestAndVerifiesWithTheKey(t *testing.T) {
	t.Parallel()
	s := testSigner(t)
	body := []byte(`{"enabled":true}`)
	now := time.Unix(1_700_000_000, 0)
	token, err := s.sign("post", "/internal/encryption/transcription/state", body, now)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWS: %q", token)
	}
	var header map[string]string
	var claims map[string]any
	decode(t, parts[0], &header)
	decode(t, parts[1], &claims)
	if header["alg"] != "ES256" || header["typ"] != assertionTyp || header["kid"] != "kid-1" {
		t.Fatalf("header %v", header)
	}
	hash := sha256.Sum256(body)
	if claims["htm"] != "POST" || claims["htu"] != "/internal/encryption/transcription/state" || claims["bh"] != hex.EncodeToString(hash[:]) ||
		claims["aud"] != assertionAud || claims["iat"] != float64(now.Unix()) || claims["exp"] != float64(now.Add(assertionLifetime).Unix()) || claims["jti"] == "" {
		t.Fatalf("claims %v", claims)
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sig) != 64 {
		t.Fatalf("signature %v (%d bytes)", err, len(sig))
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !ecdsa.Verify(&s.key.PublicKey, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("the signature does not verify")
	}
	again, _ := s.sign("POST", "/internal/encryption/transcription/state", body, now)
	if again == token {
		t.Fatal("two assertions share a jti")
	}
}

func TestASigningKeyMustBeP256(t *testing.T) {
	t.Parallel()
	if _, err := newSigner("not pem", "kid"); err == nil {
		t.Fatal("accepted a key that is not PEM")
	}
	key, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	if _, err := newSigner(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "kid"); err == nil {
		t.Fatal("accepted a P-384 key")
	}
}

func decode(t *testing.T, part string, into any) {
	t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(part)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatal(err)
	}
}
