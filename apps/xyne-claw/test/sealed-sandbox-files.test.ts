import { expect, it, vi } from "vitest";

const deliver = vi.hoisted(() => vi.fn());
vi.mock("xyne-claw-shared", async (original) => {
  const real = await original<typeof import("xyne-claw-shared")>();
  return { ...real, getAllCustomTools: () => real.getAllCustomTools().map((t) => (t.slug === "sandbox-deliver-files" ? { ...t, execute: deliver } : t)) };
});
const { loadCustomTools } = await import("../src/custom-tools.js");

it("a sealed file goes to the user, its image to the model", async () => {
  const attachment = { sealedJson: "⟦ref:r_000000000000000000000001⟧" };
  const image = { data: "⟦ref:r_000000000000000000000002⟧", mimeType: "image/png" };
  deliver.mockImplementation(async (_params, context) => {
    context.sealedFiles.attachments.push(attachment);
    context.sealedFiles.images.push(image);
    return "Delivered 1 file(s)";
  });
  const pushed = vi.fn();
  const loaded = loadCustomTools({ tools: { custom: [] } }, { userId: "u1", conversationId: "c1", agentSlug: "a" }, { sessionId: "s1", sessionToken: "t", forcedCustomSlugs: ["sandbox-deliver-files"], onAttachment: pushed });
  const tool = loaded.tools.find((t) => t.name === "sandbox-deliver-files")!;
  const result = await tool.execute("call-1", { sessionId: "box", paths: ["x"] }, undefined, undefined, {} as never);
  expect(result.content).toEqual([{ type: "text", text: "Delivered 1 file(s)" }, { type: "image", ...image }]);
  expect(loaded.getAttachments()).toEqual([attachment]);
  expect(pushed).toHaveBeenCalledWith(attachment);
});
