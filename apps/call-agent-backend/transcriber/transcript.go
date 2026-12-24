package transcriber

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"sync"
	"time"

	"cloud.google.com/go/storage"
	"google.golang.org/api/googleapi"
)

// transcript is the call's stored transcript: an object only the encryption service can open,
// which it rebuilds from the stored one and the entries added since.
type transcript struct {
	services *services
	object   *storage.ObjectHandle
	path     string
	auth     *callAuth

	mu      sync.Mutex
	pending []string // encrypted entries not in the stored object yet

	// Only load, save and report use these, one at a time.
	stored     []byte // as in the bucket; nil when there is none
	generation int64
	latest     transcriptAnswer // the last one this agent stored
}

// How the transcription agent names its objects, which the backend reads by the same rule.
var unsafeInPath = regexp.MustCompile(`[^A-Za-z0-9_-]`)

func newTranscript(s *services, bucket *storage.BucketHandle, callID string, auth *callAuth) *transcript {
	path := "transcriptions/" + unsafeInPath.ReplaceAllString(callID, "_") + ".sealed"
	return &transcript{services: s, object: bucket.Object(path), path: path, auth: auth}
}

func (t *transcript) add(entry string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pending = append(t.pending, entry)
}

// load reads what is stored, if anything: an earlier agent of this call may have written it.
func (t *transcript) load(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	r, err := t.object.NewReader(ctx)
	if errors.Is(err, storage.ErrObjectNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer r.Close()
	stored, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	t.stored, t.generation = stored, r.Attrs.Generation
	return nil
}

// save stores the entries added since the last save. When another agent of the call stored
// something meanwhile, it starts again from that, so neither's lines are lost. An object taken
// over from an earlier agent is saved once even without new entries, for its stats.
func (t *transcript) save(ctx context.Context) error {
	for range 5 {
		t.mu.Lock()
		entries := append([]string{}, t.pending...)
		t.mu.Unlock()
		if len(entries) == 0 && (t.stored == nil || t.latest.Stats != nil) {
			return nil
		}
		next, err := t.services.updateTranscript(ctx, t.auth, t.stored, entries)
		if err != nil {
			return err
		}
		generation, err := t.write(ctx, next)
		var refused *googleapi.Error
		if errors.As(err, &refused) && refused.Code == http.StatusPreconditionFailed {
			if err := t.load(ctx); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		t.stored, t.generation, t.latest = next.Object, generation, next
		t.mu.Lock()
		t.pending = t.pending[len(entries):]
		t.mu.Unlock()
		slog.Info("transcript_stored", "path", t.path, "new_entries", len(entries), "stats", next.Stats)
		return nil
	}
	return fmt.Errorf("%s keeps changing", t.path)
}

// write stores the object only if it is still the one this agent last saw.
func (t *transcript) write(ctx context.Context, next transcriptAnswer) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	unchanged := storage.Conditions{GenerationMatch: t.generation, DoesNotExist: t.generation == 0}
	w := t.object.If(unchanged).NewWriter(ctx)
	w.ChunkSize = 0 // one request; a failed one is saved again
	w.ContentType = "application/octet-stream"
	// What the backend reads without opening the object.
	w.Metadata = map[string]string{"xyne-transcript-stats": string(next.Stats), "xyne-wrapped-key": next.WrappedKey}
	if _, err := w.Write(next.Object); err != nil {
		return 0, errors.Join(err, w.Close())
	}
	if err := w.Close(); err != nil {
		return 0, err
	}
	return w.Attrs().Generation, nil
}

// report is what the backend is told when the call is over.
func (t *transcript) report(saveErr error) map[string]any {
	report := map[string]any{"hasTranscript": t.stored != nil}
	if t.latest.Stats != nil {
		// No wrappedKey: the backend refuses ciphertext in this body and reads it from the object.
		report["sealed"] = map[string]any{"path": t.path, "stats": json.RawMessage(t.latest.Stats)}
	}
	if saveErr != nil {
		report["notStored"] = map[string]any{"reason": "write_failed"}
	}
	return report
}
