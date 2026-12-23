import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateMany } = vi.hoisted(() => ({
  updateMany: vi.fn(async (args?: { where?: { id?: { in?: string[] } } }) => ({ count: args?.where?.id?.in?.length ?? 0 })),
}));
vi.mock("../db.js", () => ({ prisma: { chatAttachment: { updateMany } } }));

const { markFilesPostedToThread, postedFileIds } = await import("./thread-posted-files.js");

const files = [
  { id: "att-1", originalFilename: "report.pdf" },
  { id: "att-2", originalFilename: "chart.png" },
  { id: "att-3", originalFilename: "notes.md" },
];

describe("files posted to the thread", () => {
  beforeEach(() => updateMany.mockClear());

  it("picks only the files that went out in the post", () => {
    expect(postedFileIds(files, ["chart.png", "report.pdf"])).toEqual(["att-1", "att-2"]);
  });

  it("leaves out files bundled under another name, such as a zip", () => {
    expect(postedFileIds(files, ["agent-files.zip"])).toEqual([]);
  });

  it("marks the posted files once, leaving an existing mark as it is", async () => {
    expect(await markFilesPostedToThread(files, ["notes.md"])).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["att-3"] }, postedToThreadAt: null },
      data: { postedToThreadAt: expect.any(Date) },
    });
  });

  it("writes nothing when no file went out", async () => {
    expect(await markFilesPostedToThread(files, [])).toBe(0);
    expect(await markFilesPostedToThread([], ["report.pdf"])).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
