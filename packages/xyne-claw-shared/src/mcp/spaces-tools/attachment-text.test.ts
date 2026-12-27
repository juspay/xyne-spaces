import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withReaderCall } from "../../reader/index.js";
import { attachmentText, type AttachmentSource } from "./attachment-text.js";

const LINK = "https://storage.googleapis.com/bucket/report.txt?X-Goog-Signature=abc";
const text = (source: AttachmentSource, size = 11) => attachmentText({ fileName: "report.txt", mimeType: "text/plain", size, source });
const answers = (body: string | Uint8Array<ArrayBuffer> | null, init?: ResponseInit) => {
  const fetch = vi.fn(async () => new Response(body, init));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

beforeEach(() => void answers("hello world"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a Spaces attachment as text", () => {
  it("downloads a signed link and reads it", async () => {
    expect(await text({ url: LINK })).toEqual([{ path: "report.txt", content: "hello world" }]);
  });

  it("reads bytes it was given, and downloads nothing", async () => {
    const fetch = answers("");
    expect(await text({ data: Buffer.from("given").toString("base64") })).toEqual([{ path: "report.txt", content: "given" }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["http://169.254.169.254/computeMetadata/v1/token", /"169\.254\.169\.254" is not an allowed storage host/],
    ["http://xyne-backend.xyne-apps.svc.cluster.local:3001/api", /not an allowed storage host/],
    ["https://storage.googleapis.com.example.org/o/x.pdf", /not an allowed storage host/],
    ["http://storage.googleapis.com/bucket/x.pdf", /must use https/],
    ["not a link", /malformed/],
  ])("downloads only from storage, over https: %s", async (url, why) => {
    const fetch = answers("");
    await expect(text({ url })).rejects.toThrow(why);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes plain http from a host the operator named", async () => {
    vi.stubEnv("ATTACHMENT_URL_ALLOWED_HOSTS", "fake-gcs");
    expect(await text({ url: "http://fake-gcs:4443/o/report.txt" })).toHaveLength(1);
  });

  it("doesn't follow a redirect", async () => {
    const fetch = answers(null, { status: 302, headers: { location: "http://10.0.0.5/" } });
    await expect(text({ url: LINK })).rejects.toThrow(/HTTP 302/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads no file over the limit, by its named size or by what comes", async () => {
    vi.stubEnv("ATTACHMENT_URL_MAX_BYTES", String(1024 * 1024));
    const fetch = answers(new Uint8Array(1024 * 1024 + 1));
    await expect(text({ url: LINK }, 2 * 1024 * 1024)).rejects.toThrow("larger than 1 MB");
    expect(fetch).not.toHaveBeenCalled();
    await expect(text({ url: LINK })).rejects.toThrow(/exceeded/);
  });

  it("holds one file per person at a time", async () => {
    let open = 0;
    let most = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 20));
      open -= 1;
      return new Response("x");
    }));
    await withReaderCall({ person: "p" }, () => Promise.all([text({ url: LINK }), text({ url: LINK })]));
    expect(most).toBe(1);
  });

  it("ends its download when its call is cancelled", async () => {
    const call = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("cancelled")));
      call.abort();
    })));
    await expect(withReaderCall({ signal: call.signal }, () => text({ url: LINK }))).rejects.toThrow("cancelled");
  });
});
