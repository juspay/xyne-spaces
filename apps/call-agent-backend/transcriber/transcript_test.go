package transcriber

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"cloud.google.com/go/storage"
)

// bucket is one object behind the part of GCS's JSON API the client uses.
type bucket struct {
	mu         sync.Mutex
	object     []byte
	generation int
	metadata   map[string]string
}

func (b *bucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if r.Method == http.MethodGet {
		if b.object == nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		w.Header().Set("x-goog-generation", fmt.Sprint(b.generation))
		_, _ = w.Write(b.object)
		return
	}
	if r.URL.Query().Get("ifGenerationMatch") != fmt.Sprint(b.generation) {
		http.Error(w, "changed", http.StatusPreconditionFailed)
		return
	}
	_, params, _ := mime.ParseMediaType(r.Header.Get("content-type"))
	parts := multipart.NewReader(r.Body, params["boundary"])
	part, _ := parts.NextPart()
	var meta struct{ Metadata map[string]string }
	_ = json.NewDecoder(part).Decode(&meta)
	part, _ = parts.NextPart()
	b.object, _ = io.ReadAll(part)
	b.metadata = meta.Metadata
	b.generation++
	sum := crc32.Checksum(b.object, crc32.MakeTable(crc32.Castagnoli))
	_ = json.NewEncoder(w).Encode(map[string]any{
		"generation": fmt.Sprint(b.generation),
		"crc32c":     binary.BigEndian.AppendUint32(nil, sum), // base64 in JSON
	})
}

func (b *bucket) handle(t *testing.T) *storage.BucketHandle {
	server := httptest.NewServer(b)
	t.Cleanup(server.Close)
	t.Setenv("STORAGE_EMULATOR_HOST", server.URL)
	gcs, err := storage.NewClient(context.Background(), storage.WithJSONReads())
	if err != nil {
		t.Fatal(err)
	}
	return gcs.Bucket("b")
}

// merger stands in for the encryption service: the stored object with the entries appended.
func merger(_ string, body map[string]any) any {
	var object []byte
	if stored, ok := body["stored"].(string); ok {
		object, _ = base64.StdEncoding.DecodeString(stored)
	}
	for _, e := range body["entries"].([]any) {
		object = append(object, e.(string)+";"...)
	}
	return transcriptAnswer{Object: object, WrappedKey: "wk", Stats: json.RawMessage(fmt.Sprintf(`{"entryCount":%d}`, strings.Count(string(object), ";")))}
}

func TestTwoAgentsOfOneCallKeepEachOthersLines(t *testing.T) {
	b := &bucket{}
	ctx, stored := context.Background(), b.handle(t)
	s := newServices(service{}, service{}, service{}, fake(t, merger))
	open := func() *transcript {
		tr := newTranscript(s, stored, "call/1.x", "grant")
		if err := tr.load(ctx); err != nil {
			t.Fatal(err)
		}
		return tr
	}
	save := func(tr *transcript, entries ...string) {
		for _, e := range entries {
			tr.add(e)
		}
		if err := tr.save(ctx); err != nil {
			t.Fatal(err)
		}
	}

	old := open()
	save(old)
	if b.object != nil || old.report(nil)["hasTranscript"] != false {
		t.Fatal("an empty transcript is not stored")
	}
	save(old, "a")
	next := open()
	save(next) // nothing new, but it needs the object's stats for its report
	save(old, "b")
	save(next, "c", "d")
	if string(b.object) != "a;b;c;d;" {
		t.Fatalf("stored %q", b.object)
	}
	if b.metadata["xyne-transcript-stats"] != `{"entryCount":4}` || b.metadata["xyne-wrapped-key"] != "wk" {
		t.Fatal(b.metadata)
	}
	report, _ := json.Marshal(next.report(nil))
	if string(report) != `{"hasTranscript":true,"sealed":{"path":"transcriptions/call_1_x.sealed","stats":{"entryCount":4},"wrappedKey":"wk"}}` {
		t.Fatal(string(report))
	}
}
