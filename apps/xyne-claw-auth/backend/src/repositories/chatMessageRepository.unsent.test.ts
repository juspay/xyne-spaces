import { describe, expect, it, vi } from "vitest";

const updateMany = vi.fn(async (_args: unknown) => ({ count: 0 }));
vi.mock("../db.js", () => ({ prisma: { chatMessage: { updateMany: (args: unknown) => updateMany(args) } } }));
const { chatMessageRepository } = await import("./chatMessageRepository.js");

describe("setUnsentText", () => {
  it("fills in only the named person's own unsent question", async () => {
    await chatMessageRepository.setUnsentText("m0", "u1", "marker");
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "m0", userId: "u1", role: "user", status: "failed", content: "" },
      data: { content: "marker", status: "completed" },
    });
  });
});
