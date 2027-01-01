/** An upload that removes a skill's files deletes their texts on the browser's signature. */
import { beforeEach, expect, it, vi } from "vitest";

const id = (c: string) => `t_${c.repeat(24)}`;
const m = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, deleteTexts: vi.fn(), saved: vi.fn() }));
vi.mock("../db.js", () => ({
  prisma: {
    skillFile: { findMany: async () => m.rows, deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: async () => void m.saved(),
  },
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), deleteTexts: m.deleteTexts }));

const { skillRepository } = await import("./skillRepository.js");
const { DataPlaneError } = await import("../lib/data-plane.js");
const actor = { orgId: "org-1", userId: "user-1" };
const skill = { id: "skill-1", orgId: "org-1" };

beforeEach(() => {
  m.saved.mockClear();
  m.deleteTexts.mockReset().mockResolvedValue(1);
  m.rows = ["a", "b"].map((c) => ({ relativePath: `${c}.md`, content: `⟦text:${id(c)}⟧`, contentType: null, sizeBytes: 1 }));
});

const keepA = [{ relativePath: "a.md", content: { marker: `⟦text:${id("a")}⟧` } }];

it("names only the removed files' texts, with the signature", async () => {
  await skillRepository.replaceFiles(actor, skill, keepA, "sig");
  expect(m.deleteTexts).toHaveBeenCalledWith(actor, [id("b")], "sig");
});

it("saves the files when the data plane refuses the deletion, and fails on anything else", async () => {
  m.deleteTexts.mockRejectedValueOnce(new DataPlaneError(403, "refused", "signature-expired"));
  await skillRepository.replaceFiles(actor, skill, keepA);
  expect(m.saved).toHaveBeenCalledTimes(1);
  m.deleteTexts.mockRejectedValueOnce(new DataPlaneError(503, "down"));
  await expect(skillRepository.replaceFiles(actor, skill, keepA)).rejects.toThrow("down");
});

it("refuses two files with the same path", async () => {
  await expect(skillRepository.replaceFiles(actor, skill, [...keepA, ...keepA])).rejects.toMatchObject({ status: 400 });
  expect(m.saved).not.toHaveBeenCalled();
});
