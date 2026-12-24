import { describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../db.js", () => ({ prisma: { chatAttachment: { update: vi.fn() } } }));
vi.mock("../services/storageService.js", () => ({ gcsService: { uploadFile: vi.fn() } }));

const { createThumbnailQueue, MAX_QUEUED_BYTES, MAX_SOURCE_BYTES } = await import("./agent-file-thumbnail.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
type Principal = Parameters<typeof runAs>[0];

const pdf = { id: "att-1", url: "chat-attachments/u/2026/12/report.pdf", mimeType: "application/pdf", size: 10 };
const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);

function deferred() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

describe("agent file thumbnail queue", () => {
  it("renders and saves a supported file", async () => {
    const render = vi.fn(async () => jpeg);
    const save = vi.fn(async () => {});
    await createThumbnailQueue(render, save)(pdf, new Uint8Array(10));
    expect(render).toHaveBeenCalledWith(expect.any(Uint8Array), "application/pdf");
    expect(save).toHaveBeenCalledWith(pdf, jpeg);
  });

  it.each([
    ["unsupported type", { ...pdf, mimeType: "application/zip" }, 10],
    ["empty file", pdf, 0],
    ["file over the size cap", pdf, MAX_SOURCE_BYTES + 1],
  ])("skips an %s", async (_name, source, bytes) => {
    const render = vi.fn(async () => jpeg);
    await createThumbnailQueue(render, vi.fn())(source, new Uint8Array(bytes));
    expect(render).not.toHaveBeenCalled();
  });

  it("saves nothing when the render gives no image", async () => {
    const save = vi.fn(async () => {});
    await createThumbnailQueue(async () => null, save)(pdf, new Uint8Array(10));
    expect(save).not.toHaveBeenCalled();
  });

  it("swallows render and save failures", async () => {
    const failingRender = createThumbnailQueue(async () => Promise.reject(new Error("bad pdf")), vi.fn());
    await expect(failingRender(pdf, new Uint8Array(10))).resolves.toBeUndefined();
    const failingSave = createThumbnailQueue(async () => jpeg, async () => Promise.reject(new Error("gcs down")));
    await expect(failingSave(pdf, new Uint8Array(10))).resolves.toBeUndefined();
  });

  it("runs at most two renders at once", async () => {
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
    const jobs = [1, 2, 3, 4, 5].map((n) => enqueue({ ...pdf, id: `att-${n}` }, new Uint8Array(10)));
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(2);
    release();
    await Promise.all(jobs);
    expect(render).toHaveBeenCalledTimes(5);
    expect(peak).toBe(2);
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
    const jobs = ["ana", "ben", "cai"].map((userId, n) =>
      runAs(person(userId), () => enqueue({ ...pdf, id: `att-${n}` }, new Uint8Array(10))),
    );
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
    const chunk = MAX_SOURCE_BYTES;
    const count = Math.floor(MAX_QUEUED_BYTES / chunk);
    const accepted = Array.from({ length: count }, (_, n) => enqueue({ ...pdf, id: `big-${n}` }, new Uint8Array(chunk)));
    await enqueue({ ...pdf, id: "over" }, new Uint8Array(chunk));
    release();
    await Promise.all(accepted);
    expect(render).toHaveBeenCalledTimes(count);
    await enqueue({ ...pdf, id: "after" }, new Uint8Array(10));
    expect(render).toHaveBeenCalledTimes(count + 1);
  });
});
