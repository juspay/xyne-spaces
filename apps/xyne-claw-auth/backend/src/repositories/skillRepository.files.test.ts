/** An upload that removes a skill's files deletes their texts on the browser's signature. */
import { beforeEach, expect, it, vi } from "vitest";

const id = (c: string) => `t_${c.repeat(24)}`;
const m = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, deleteTexts: vi.fn(), storeText: vi.fn(), saved: vi.fn(), steps: [] as string[] }));
vi.mock("../db.js", () => ({
  prisma: {
    skill: { update: async () => void m.steps.push("touch") },
    skillFile: { findMany: async () => m.rows, deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: async () => void m.saved(),
  },
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), deleteTexts: m.deleteTexts, storeText: m.storeText }));

const { skillRepository } = await import("./skillRepository.js");
const { DataPlaneError } = await import("../lib/data-plane.js");
const actor = { orgId: "org-1", userId: "user-1" };
const skill = { id: "skill-1", orgId: "org-1" };

beforeEach(() => {
  m.saved.mockClear();
  m.steps = [];
  m.storeText.mockReset().mockImplementation(async (_actor: unknown, _kind: unknown, row: { relativePath: string }) => {
    m.steps.push(row.relativePath);
    if (row.relativePath === "bad.md") throw new DataPlaneError(409, "stale");
    return { marker: `⟦text:${id("c")}⟧`, facts: { chars: 1 } };
  });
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

const put = (relativePath: string) => ({ relativePath, content: { plain: "x", reason: "test" } as never });

it("changes the skill's updatedAt before the first text and after the last, also when one fails", async () => {
  await skillRepository.replaceFiles(actor, skill, [put("a.md"), put("c.md")]);
  expect(m.steps).toEqual(["touch", "a.md", "c.md", "touch"]);
  m.steps = [];
  await expect(skillRepository.replaceFiles(actor, skill, [put("a.md"), put("bad.md")])).rejects.toThrow("stale");
  expect(m.steps).toEqual(["touch", "a.md", "bad.md", "touch"]);
});

it("puts no text when a later path or kept marker is refused", async () => {
  await expect(skillRepository.replaceFiles(actor, skill, [put("a.md"), put("SKILL.md")])).rejects.toThrow("reserved");
  await expect(skillRepository.replaceFiles(actor, skill, [put("a.md"), { relativePath: "b.md", content: { marker: "other" } }])).rejects.toThrow("marker it holds");
  expect(m.steps).toEqual([]);
});
