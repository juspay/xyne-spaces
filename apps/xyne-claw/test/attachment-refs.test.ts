import { beforeEach, describe, expect, it, vi } from "vitest";

const gcsDownloadObject = vi.fn(async (_name: string): Promise<Buffer | null> => null);

vi.mock("../src/storage.js", () => ({ gcsDownloadObject }));

const { hydrateAttachmentRefs, ingestAttachments, leftOutNote } = await import("../src/attachment-ingest.js");

const logs: string[] = [];
const log = (m: string) => void logs.push(m);

beforeEach(() => {
  logs.length = 0;
  gcsDownloadObject.mockReset();
  gcsDownloadObject.mockResolvedValue(null);
});

describe("hydrateAttachmentRefs — both attachment shapes are accepted", () => {
  it("passes inline base64 through untouched (recovery-replayed payloads)", async () => {
    const inline = { fileName: "a.txt", mimeType: "text/plain", data: "aGk=" };

    const out = await hydrateAttachmentRefs([inline], log);

    expect(gcsDownloadObject).not.toHaveBeenCalled();
    expect(out).toEqual([inline]);
  });

  it("downloads a gcsRef attachment and inlines its bytes as base64", async () => {
    gcsDownloadObject.mockResolvedValue(Buffer.from("hello attachments"));

    const out = await hydrateAttachmentRefs(
      [
        {
          fileName: "notes.txt",
          mimeType: "text/plain",
          gcsRef: "run-attachments/conv-1/att-123",
          sizeBytes: 17,
        },
      ],
      log,
    );

    expect(gcsDownloadObject).toHaveBeenCalledWith("run-attachments/conv-1/att-123");
    expect(out).toHaveLength(1);
    expect(out[0]!.data).toBe(Buffer.from("hello attachments").toString("base64"));
  });

  it("leaves out one whose size doesn't fit with those before it, without fetching it", async () => {
    gcsDownloadObject.mockResolvedValue(Buffer.from("small"));
    const ref = (fileName: string, sizeBytes: number) => ({ fileName, mimeType: "image/png", gcsRef: `run-attachments/c/${fileName}`, sizeBytes });
    const leftOut: string[] = [];

    const out = await hydrateAttachmentRefs([ref("a", 5), ref("b", 200 * 1024 * 1024), ref("c", 5)], log, leftOut);

    expect([out.map((a) => a.fileName), leftOut]).toEqual([["a", "c"], ["b"]]);
    expect(gcsDownloadObject).toHaveBeenCalledTimes(2);
  });

  it("handles a mixed batch of both shapes in order", async () => {
    gcsDownloadObject.mockResolvedValue(Buffer.from("remote"));

    const out = await hydrateAttachmentRefs(
      [
        { fileName: "inline.txt", mimeType: "text/plain", data: "aQ==" },
        { fileName: "remote.txt", mimeType: "text/plain", gcsRef: "run-attachments/c/r" },
      ],
      log,
    );

    expect(out.map((a) => a.fileName)).toEqual(["inline.txt", "remote.txt"]);
    expect(out[0]!.data).toBe("aQ==");
    expect(out[1]!.data).toBe(Buffer.from("remote").toString("base64"));
  });

  it("fetches a run attachment's object only", async () => {
    gcsDownloadObject.mockResolvedValue(Buffer.from("x"));
    for (const gcsRef of ["claw-sessions/c/session.jsonl", "run-attachments/c", "run-attachments/c/../x", "run-attachments/../c", "run-attachments/c/a/b", "/run-attachments/c/a"]) {
      expect(await hydrateAttachmentRefs([{ fileName: "f", mimeType: "text/plain", gcsRef }], log)).toEqual([]);
    }
    expect(gcsDownloadObject).not.toHaveBeenCalled();
    expect(await hydrateAttachmentRefs([{ fileName: "f", mimeType: "text/plain", gcsRef: "run-attachments/unscoped/a.b_c-1" }], log)).toHaveLength(1);
  });

  it("drops a ref whose bytes cannot be fetched instead of failing the run", async () => {
    gcsDownloadObject.mockResolvedValue(null);

    const out = await ingestAttachments(
      [{ fileName: "gone.png", mimeType: "image/png", gcsRef: "run-attachments/c/gone" }, { fileName: "empty.png", mimeType: "image/png" }],
      log,
    );

    expect([out.imageAttachments, out.leftOut]).toEqual([[], ["gone.png", "empty.png"]]);
    expect(leftOutNote(out.leftOut)).toContain("gone.png, empty.png. Tell the user");
    expect(leftOutNote([])).toBeUndefined();
    expect(logs.join(" ")).toContain("could not be fetched from object storage");
  });

  it("drops the refs after the ones that together reach 200 MB", async () => {
    gcsDownloadObject.mockResolvedValue(Buffer.alloc(100 * 1024 * 1024));
    const leftOut: string[] = [];

    const out = await hydrateAttachmentRefs(
      ["a", "b", "c"].map((name) => ({ fileName: name, mimeType: "text/plain", gcsRef: `run-attachments/c/${name}` })),
      log,
      leftOut,
    );

    expect(out.map((a) => a.fileName)).toEqual(["a", "b"]);
    expect(gcsDownloadObject).toHaveBeenCalledTimes(2);
    expect(logs.join(" ")).toContain("past the 200 MB");
    expect(leftOut).toEqual(["c"]);
  }, 60_000);
});
