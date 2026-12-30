/** An agent's `updatedAt` changes around a prompt save, so a review of the agent from before it doesn't hold. */
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ steps: [] as string[] }));
vi.mock("../db.js", () => ({ prisma: { agent: { update: async () => void m.steps.push("touch") } } }));

const { agentRepository } = await import("./agentRepository.js");

beforeEach(() => void (m.steps = []));

it("changes updatedAt before and after the save, also when it fails", async () => {
  expect(await agentRepository.savingPrompt("agent-1", async () => m.steps.push("save") && "saved")).toBe("saved");
  expect(m.steps).toEqual(["touch", "save", "touch"]);
  m.steps = [];
  await expect(agentRepository.savingPrompt("agent-1", async () => { throw new Error("down"); })).rejects.toThrow("down");
  expect(m.steps).toEqual(["touch", "touch"]);
});
