package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"google.golang.org/api/cloudkms/v1"
)

// loadSecrets puts the secrets in `dir` into this process's environment. On the cluster each is a
// file of KMS ciphertext, named as its variable, that the pod's own Google identity can decrypt.
func loadSecrets(ctx context.Context, dir string) error {
	key := os.Getenv("SECRETS_KMS_KEY_NAME")
	if key == "" {
		return nil // local: they are in the environment
	}
	kms, err := cloudkms.NewService(ctx)
	if err != nil {
		return err
	}
	files, err := filepath.Glob(filepath.Join(dir, "[A-Z]*"))
	if err != nil {
		return err
	}
	for _, file := range files {
		name := filepath.Base(file)
		text, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		ciphertext := strings.Join(strings.Fields(string(text)), "")
		answer, err := kms.Projects.Locations.KeyRings.CryptoKeys.Decrypt(key, &cloudkms.DecryptRequest{Ciphertext: ciphertext}).Context(ctx).Do()
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		plain, err := base64.StdEncoding.DecodeString(answer.Plaintext)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if err := os.Setenv(name, strings.TrimSpace(string(plain))); err != nil {
			return err
		}
	}
	return nil
}
