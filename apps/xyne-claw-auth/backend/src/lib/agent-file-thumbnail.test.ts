import { crc32, deflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
const update = vi.hoisted(() => vi.fn(async () => ({})));
const uploadFile = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../db.js", () => ({ prisma: { chatAttachment: { update } } }));
vi.mock("../services/storageService.js", () => ({ gcsService: { uploadFile } }));

const { createThumbnailQueue, queueAgentFileThumbnail, MAX_QUEUED_BYTES, MAX_SOURCE_BYTES } = await import("./agent-file-thumbnail.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { readThumbnail } = await import("xyne-claw-shared/reader");
type Principal = Parameters<typeof runAs>[0];

const pdf = { id: "att-1", url: "chat-attachments/u/2026/12/report.pdf", mimeType: "application/pdf" };
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 200)]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

function deferred() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

beforeEach(() => {
  update.mockClear();
  uploadFile.mockClear();
});

describe("agent file thumbnail queue", () => {
  it("sends the type and bytes to the renderer and saves what it draws", async () => {
    const render = vi.fn(async () => jpeg);
    const save = vi.fn(async () => {});
    const bytes = Buffer.from("%PDF-1.7");
    await createThumbnailQueue(render, save)(pdf, bytes);
    expect(render).toHaveBeenCalledWith("application/pdf", bytes);
    expect(save).toHaveBeenCalledWith(pdf, jpeg);
  });

  it.each([
    ["unsupported type", { ...pdf, mimeType: "application/zip" }, 10],
    ["empty file", pdf, 0],
    ["file over the size cap", pdf, MAX_SOURCE_BYTES + 1],
  ])("skips an %s", async (_name, source, bytes) => {
    const render = vi.fn(async () => jpeg);
    await createThumbnailQueue(render, vi.fn())(source, Buffer.alloc(bytes));
    expect(render).not.toHaveBeenCalled();
  });

  it("saves nothing when the renderer finds no picture", async () => {
    const save = vi.fn(async () => {});
    await createThumbnailQueue(async () => null, save)(pdf, Buffer.alloc(10));
    expect(save).not.toHaveBeenCalled();
  });

  it("swallows render and save failures", async () => {
    const failingRender = createThumbnailQueue(async () => Promise.reject(new Error("This file couldn't be read: it took longer than 15 seconds.")), vi.fn());
    await expect(failingRender(pdf, Buffer.alloc(10))).resolves.toBeUndefined();
    const failingSave = createThumbnailQueue(async () => jpeg, async () => Promise.reject(new Error("gcs down")));
    await expect(failingSave(pdf, Buffer.alloc(10))).resolves.toBeUndefined();
  });

  it("renders one file at a time", async () => {
    const { gate, release } = deferred();
    let active = 0;
    let peak = 0;
    const render = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await gate;
      active -= 1;
      return jpeg;
    });
    const enqueue = createThumbnailQueue(render, vi.fn(async () => {}));
    const jobs = [1, 2, 3].map((n) => enqueue({ ...pdf, id: `att-${n}` }, Buffer.alloc(10)));
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);
    release();
    await Promise.all(jobs);
    expect(render).toHaveBeenCalledTimes(3);
    expect(peak).toBe(1);
  });

  it("saves each waiting file as the person who queued it", async () => {
    const { gate, release } = deferred();
    const savedBy: Array<string | undefined> = [];
    const render = vi.fn(async () => {
      await gate;
      return jpeg;
    });
    const save = vi.fn(async () => {
      const p = currentPrincipal();
      savedBy.push(p && "userId" in p ? p.userId : undefined);
    });
    const enqueue = createThumbnailQueue(render, save);
    const person = (userId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId: "org-1" });
    const jobs = ["ana", "ben", "cai"].map((userId, n) => runAs(person(userId), () => enqueue({ ...pdf, id: `att-${n}` }, Buffer.alloc(10))));
    release();
    await Promise.all(jobs);
    expect(savedBy.sort()).toEqual(["ana", "ben", "cai"]);
  });

  it("drops new work while too many bytes are waiting, then accepts again", async () => {
    const { gate, release } = deferred();
    const render = vi.fn(async () => {
      await gate;
      return jpeg;
    });
    const enqueue = createThumbnailQueue(render, vi.fn(async () => {}));
    const size = MAX_SOURCE_BYTES;
    const count = Math.floor(MAX_QUEUED_BYTES / size);
    const accepted = Array.from({ length: count }, (_, n) => enqueue({ ...pdf, id: `big-${n}` }, Buffer.alloc(size)));
    await enqueue({ ...pdf, id: "over" }, Buffer.alloc(size));
    release();
    await Promise.all(accepted);
    expect(render).toHaveBeenCalledTimes(count);
    await enqueue({ ...pdf, id: "after" }, Buffer.alloc(10));
    expect(render).toHaveBeenCalledTimes(count + 1);
  });
});

describe("queueAgentFileThumbnail through the reader process", () => {
  it("stores the jpeg the reader draws next to the file and records it on the row", async () => {
    const source = { id: "att-png", url: "chat-attachments/u/2026/12/chart.png", mimeType: "image/png" };
    queueAgentFileThumbnail(source, png(1600, 400));
    await vi.waitFor(() => expect(update).toHaveBeenCalled(), { timeout: 20_000, interval: 50 });
    const [saved, savedPath, savedType] = uploadFile.mock.calls[0] as unknown as [Buffer, string, string];
    expect([saved[0], saved[1]]).toEqual([0xff, 0xd8]);
    expect(savedPath).toBe("chat-attachments/u/2026/12/chart.png_thumb.jpg");
    expect(savedType).toBe("image/jpeg");
    expect(update).toHaveBeenCalledWith({ where: { id: "att-png" }, data: { thumbnailUrl: "chat-attachments/u/2026/12/chart.png_thumb.jpg" } });
  }, 30_000);

  it("saves nothing when the reader finds no picture in the bytes", async () => {
    const save = vi.fn(async () => {});
    await createThumbnailQueue(readThumbnail, save)({ ...pdf, id: "att-bad", mimeType: "image/png" }, Buffer.from("<svg></svg>"));
    expect(save).not.toHaveBeenCalled();
  }, 30_000);
});
