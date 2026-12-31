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
	s, err := newSigner(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), audEncryption)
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
	token, err := s.sign("post", "/internal/encryption/transcription/state", body, "", now)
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
	if header["alg"] != "ES256" || header["typ"] != assertionTyp || header["kid"] != s.kid {
		t.Fatalf("header %v", header)
	}
	hash := sha256.Sum256(body)
	if claims["htm"] != "POST" || claims["htu"] != "/internal/encryption/transcription/state" || claims["bh"] != hex.EncodeToString(hash[:]) ||
		claims["aud"] != audEncryption || claims["iat"] != float64(now.Unix()) || claims["exp"] != float64(now.Add(assertionLifetime).Unix()) || claims["jti"] == "" {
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
	again, _ := s.sign("POST", "/internal/encryption/transcription/state", body, "", now)
	if again == token {
		t.Fatal("two assertions share a jti")
	}
}

func TestAnAssertionCarriesTheHashOfTheScopeTokenSent(t *testing.T) {
	t.Parallel()
	s := testSigner(t)
	claimsOf := func(scopeToken string) map[string]any {
		token, err := s.sign("POST", "/internal/encryption/transcription/state", []byte(`{}`), scopeToken, time.Unix(1_700_000_000, 0))
		if err != nil {
			t.Fatal(err)
		}
		var claims map[string]any
		decode(t, strings.Split(token, ".")[1], &claims)
		return claims
	}
	// SHA-256("abc"), base64url without padding.
	if got := claimsOf("abc")["sth"]; got != "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0" {
		t.Fatalf("sth %v", got)
	}
	if _, ok := claimsOf("")["sth"]; ok {
		t.Fatal("an assertion for a request with no scope token carries sth")
	}
}

func TestASigningKeyMustBeP256(t *testing.T) {
	t.Parallel()
	if _, err := newSigner("not pem", audEncryption); err == nil {
		t.Fatal("accepted a key that is not PEM")
	}
	key, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	if _, err := newSigner(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), audEncryption); err == nil {
		t.Fatal("accepted a P-384 key")
	}
}

// The key id is derived from the public key alone. The expected value is from openssl, for the
// PKCS#8 PEM of this scalar:
//
//	openssl pkey -in key.pem -pubout -outform DER | tail -c 65 | openssl dgst -sha256 -binary | basenc --base64url | tr -d =
func TestTheKeyIDIsTheHashOfThePublicPoint(t *testing.T) {
	t.Parallel()
	d, _ := hex.DecodeString("b200d27e0133c35ab85d43e15fe5cb5d61ccc91fbf978133216ee87f04e0753b")
	raw, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), d)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	pemText := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	s, err := newSigner(pemText, audEncryption)
	if err != nil {
		t.Fatal(err)
	}
	if s.kid != "GPzR6LVkwqCwyg2LjszbaIqxCWC7mWNnmhsjU8ZN1ds" {
		t.Fatalf("kid %q", s.kid)
	}
	// As the env carries it: one line, with \n.
	if one, err := newSigner(strings.ReplaceAll(pemText, "\n", `\n`), audEncryption); err != nil || one.kid != s.kid {
		t.Fatalf("one-line key: %v, %v", one, err)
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
