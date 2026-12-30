import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();


describe("attachment ingest URL inputs", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("downloads a signed URL and materializes it as base64 for ingest", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("hello world", { headers: { "content-length": "11" } })));

    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    const attachments = await materializeIngestAttachments([{
      fileName: "report.txt",
      mimeType: "text/plain",
      url: "https://storage.googleapis.com/bucket/signed-report-url",
      size: 11,
    }]);

    expect(attachments).toEqual([{
      fileName: "report.txt",
      mimeType: "text/plain",
      data: Buffer.from("hello world").toString("base64"),
    }]);
    // The fence parses the URL and does not follow redirects (a 302 to an internal host
    // would otherwise bypass the host allowlist), so assert both.
    expect(fetch).toHaveBeenCalledWith(
      "https://storage.googleapis.com/bucket/signed-report-url",
      expect.objectContaining({ redirect: "manual", signal: expect.any(AbortSignal) }),
    );
  });

  it("does not follow a redirect from the storage host", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.5/" } })));

    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    await expect(materializeIngestAttachments([{
      fileName: "report.txt",
      mimeType: "text/plain",
      url: "https://storage.googleapis.com/bucket/signed-report-url",
    }])).rejects.toThrow(/HTTP 302/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("attachment ingest limits", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });
  const MB = 1024 * 1024;
  const item = (i: number, rest: object = {}) => ({ fileName: `${i}.txt`, mimeType: "text/plain", url: `https://storage.googleapis.com/b/${i}`, ...rest });

  it("stops a download that goes past the limit without having said its size", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 80) controller.close();
        else controller.enqueue(new Uint8Array(MB));
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    await expect(materializeIngestAttachments([item(1)])).rejects.toThrow("exceeds URL ingest limit");
    expect(sent).toBeLessThan(60);

    // One that says it is larger isn't read at all.
    const cancel = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ cancel }), { headers: { "content-length": String(51 * MB) } })));
    await expect(materializeIngestAttachments([item(1)])).rejects.toThrow("exceeds URL ingest limit");
    expect(cancel).toHaveBeenCalled();
  });

  it("refuses more than 20 attachments, or a stated size over the limit, without a download", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    await expect(materializeIngestAttachments(Array.from({ length: 21 }, (_, i) => item(i)))).rejects.toThrow("At most 20 attachments");
    await expect(materializeIngestAttachments([item(1, { size: 51 * MB })])).rejects.toThrow("exceeds URL ingest limit");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops at 200 MB together", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(45 * MB))));
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    await expect(materializeIngestAttachments([1, 2, 3, 4, 5].map((i) => item(i)))).rejects.toThrow(/"5\.txt" .*more than 20\.0.* exceeds the 200\.0/);

    const inline = (bytes: number) => ({ fileName: "in.txt", mimeType: "text/plain", data: `data:text/plain;base64,${Buffer.alloc(bytes).toString("base64")}` });
    const four = [1, 2, 3, 4].map((i) => item(i));
    expect(await materializeIngestAttachments([...four, inline(20 * MB)])).toHaveLength(5);
    await expect(materializeIngestAttachments([...four, inline(20 * MB + 1)])).rejects.toThrow(/"in\.txt" .* exceeds the 200\.0/);
    // One that could never pass is told its own limit.
    await expect(materializeIngestAttachments([...four, item(5, { size: 60 * MB })])).rejects.toThrow("exceeds URL ingest limit");
  }, 60_000);

  it("downloads one after another", async () => {
    let open = 0;
    let most = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open--;
      return new Response("x");
    }));
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    await materializeIngestAttachments([1, 2, 3].map((i) => item(i)));
    expect([most, vi.mocked(fetch).mock.calls.length]).toEqual([1, 3]);
    // One deadline for all of them.
    expect(new Set(vi.mocked(fetch).mock.calls.map(([, init]) => init?.signal)).size).toBe(1);
  });
});

describe("URL ingest SSRF fence", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  const reject = async (url: string): Promise<string> => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("fetch should not be called"); }));
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    try {
      await materializeIngestAttachments([{ fileName: "x.pdf", mimeType: "application/pdf", url }]);
      return "";
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  it("blocks the cloud metadata server (would leak this pod's credentials)", async () => {
    const msg = await reject("http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token");
    expect(msg).toMatch(/not an allowed storage host/i);
    expect(msg).not.toContain("computeMetadata");
  });

  it("blocks internal cluster hosts", async () => {
    expect(await reject("http://xyne-backend.xyne-apps.svc.cluster.local:3001/api/internal/whatever"))
      .toMatch(/not an allowed storage host/i);
  });

  it("blocks a lookalike host that merely contains the allowed one", async () => {
    expect(await reject("https://storage.googleapis.com.evil.tld/o/x.pdf"))
      .toMatch(/not an allowed storage host/i);
  });

  it("takes plain http only for a host the deployment configured, outside production", async () => {
    vi.stubEnv("ATTACHMENT_URL_ALLOWED_HOSTS", "fake-gcs.local");
    try {
      expect(await reject("http://storage.googleapis.com/bucket/o/a.txt")).toMatch(/must use https/);
      expect(await reject("http://fake-gcs.local/bucket/o/a.txt")).toMatch(/fetch should not be called/);
      vi.stubEnv("NODE_ENV", "production");
      expect(await reject("http://fake-gcs.local/bucket/o/a.txt")).toMatch(/must use https/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows a genuine GCS signed URL", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { headers: { "content-length": "2" } })));
    const { materializeIngestAttachments } = await import("../src/routes/attachments.js");
    const out = await materializeIngestAttachments([{
      fileName: "a.txt", mimeType: "text/plain",
      url: "https://storage.googleapis.com/bucket/o/a.txt?X-Goog-Signature=abc",
    }]);
    expect(out[0]?.fileName).toBe("a.txt");
  });
});
