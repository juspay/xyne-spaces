/** The real sandbox tools and kata-sdk client against a fake router: what the model writes goes sealed. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { SealedSandboxCall, ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { sandboxCreate, sandboxDeliverFiles, isReadOnlyCommand, sandboxEditFile, sandboxPollJob, sandboxReadFile, sandboxRun, sandboxRunDetached, sandboxWriteFile } from "./tools.js";
import { startFakeK8s, startFakeRouter, type FakeK8s, type FakeRouter } from "./__tests__/fakes.js";

const marker = (n: number) => `⟦ref:r_${String(n).padStart(24, "0")}⟧`;
const seal = vi.fn<SealedSandboxCall>();
let k8s: FakeK8s;
let router: FakeRouter;
let sessionId: string;
let context: ToolExecutionContext;

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => ({}));
  context = {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", conversationId: "conv-sealed", agentSlug: "test-agent" },
    sealedSandboxCall: seal,
  };
  const made = await sandboxCreate.execute({}, context);
  sessionId = (JSON.parse(made) as { sessionId: string }).sessionId;
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  router.sent.length = 0;
  context.sealedFiles = { images: [], attachments: [] };
  seal.mockReset().mockImplementation(async ({ send }) => ({ text: await send("sealed call"), failed: false }));
});

it.each([
  [sandboxRun, { cmd: marker(1), timeoutMs: 5000 }, "run", { command: marker(1) }],
  [sandboxRunDetached, { cmd: marker(1) }, "start", { command: marker(1) }],
  [sandboxPollJob, { jobId: "0123456789abcdef" }, "job", { jobId: "0123456789abcdef" }],
  [sandboxReadFile, { path: marker(1), offset: 3, limit: 2 }, "read", { path: marker(1), offset: 3, limit: 2 }],
  [sandboxWriteFile, { path: marker(1), content: marker(2) }, "write", { path: marker(1), content: marker(2), encoding: "utf8" }],
  [sandboxEditFile, { path: marker(1), oldString: marker(2), newString: "" }, "edit", { path: marker(1), oldString: marker(2), newString: "", replaceAll: false }],
])("a call of the model's is only carried ($slug)", async (tool, params, name, args) => {
  expect(await tool.execute({ sessionId, ...params }, context)).toBe("sealed answer");
  expect(seal.mock.calls[0]![0]).toMatchObject({ tool: name, args, target: { namespace: "test-ns", readOnly: false, shared: false } });
  expect(router.sent.map((s) => s.kind)).toEqual(["sealed"]);
});

it("delivers each file sealed and names the ones that failed", async () => {
  const attachment = { sealedJson: marker(7) };
  const image = { data: marker(8), mimeType: "image/png" };
  seal.mockResolvedValueOnce({ text: marker(5), failed: false, attachment, image }).mockResolvedValueOnce({ text: marker(6), failed: true });
  const out = await sandboxDeliverFiles.execute({ sessionId, paths: [marker(1), marker(2)] }, context);
  expect(out).toBe(`Delivered 1 file(s) to the user: ${marker(5)}\n\nNote: 1 file(s) failed:\n${marker(6)}`);
  expect(context.sealedFiles).toEqual({ images: [image], attachments: [attachment] });
});

it("keeps what was delivered when a later file fails", async () => {
  const sent = { text: marker(5), failed: false, attachment: { sealedJson: marker(7) } };
  seal.mockResolvedValueOnce(sent).mockRejectedValueOnce(new Error("no answer")).mockResolvedValueOnce(sent);
  const out = await sandboxDeliverFiles.execute({ sessionId, paths: [marker(1), "", marker(2), marker(3)] }, context);
  expect(out).toMatch(/^Delivered 2 file\(s\)/);
  expect(out).toMatch(/2 file\(s\) failed:\nAn empty path names no file\.\n.*no answer/);
  expect(context.sealedFiles!.attachments).toHaveLength(2);
});

it("a read-only sandbox takes commands that can't write", () => {
  for (const good of ["cat a", "rg --pretty x", "rg -n pre src", "file a.png", "/usr/bin/grep x a", "/bin/ls"]) expect(isReadOnlyCommand(good), good).toBe(true);
  for (const bad of ["sort -o a b", "uniq a b", "yq -i .a=1 f", "tree -o a", "rg --pre sh x", "rg x '--pr'e=sh", "rg --hostname-bin=x y", "file -C -m a", "file --compile", "file -0C -m a", "A=/cat touch a", "/workspace/cat a", "./cat a"]) expect(isReadOnlyCommand(bad), bad).toBe(false);
});

it("a call with any of its texts sealed is a sealed one", async () => {
  await sandboxWriteFile.execute({ sessionId, path: "/workspace/a", content: marker(2) }, context);
  await sandboxEditFile.execute({ sessionId, path: "/workspace/a", oldString: "x", newString: marker(2) }, context);
  expect(seal.mock.calls.map(([call]) => call.tool)).toEqual(["write", "edit"]);
  expect(router.sent.map((s) => s.kind)).toEqual(["sealed", "sealed"]);
});

it("a command is given as long as a sealed call lasts, and the model is told so", async () => {
  seal.mockResolvedValueOnce({ timedOut: true });
  const out = await sandboxRun.execute({ sessionId, cmd: marker(1), timeoutMs: 600_000 }, context);
  expect(seal.mock.calls[0]![0].timeoutMs).toBe(290_000);
  expect(out).toContain("290000ms");
  expect(out).not.toContain("larger timeoutMs");
  seal.mockRejectedValueOnce(new Error("The operation was aborted due to timeout"));
  expect(await sandboxRun.execute({ sessionId, cmd: marker(1), timeoutMs: 600_000 }, context)).toBe(out);
});

it("tells the model why a call was refused", async () => {
  seal.mockResolvedValueOnce({ refused: "Error: blocked" });
  expect(await sandboxRun.execute({ sessionId, cmd: marker(1) }, context)).toBe("Error: blocked");
  seal.mockResolvedValueOnce({ timedOut: true });
  expect(await sandboxRun.execute({ sessionId, cmd: marker(1) }, context)).toContain("sandbox-run timeout");
});

it("the runtime's own plain command still runs", async () => {
  router.execute = () => ({ stdout: "hi", stderr: "", exit_code: 0 });
  expect(JSON.parse(await sandboxRun.execute({ sessionId, cmd: "echo hi" }, context))).toMatchObject({ stdout: "hi" });
  expect(seal).not.toHaveBeenCalled();
});
