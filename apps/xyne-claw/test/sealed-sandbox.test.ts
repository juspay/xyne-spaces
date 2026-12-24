import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ seal: vi.fn(), prepare: vi.fn(), finish: vi.fn(), receive: vi.fn(), save: vi.fn() }));
vi.mock("../src/data-plane.js", async (original) => {
  const real = await original<typeof import("../src/data-plane.js")>();
  return { ...real, requireRun: () => ({ runId: "run_1" }), sealArgsFor: m.seal, prepareSandboxCall: m.prepare, finishSandboxCall: m.finish, receiveSandboxFile: m.receive, saveFile: m.save };
});

const { freeTextPointers, ToolCallRefused } = await import("../src/data-plane.js");
const { sealedSandboxCalls } = await import("../src/sealed-sandbox.js");

const marker = (n: number) => `⟦ref:r_${String(n).padStart(24, "0")}⟧`;
const ref = (n: number, chars = 10) => ({ ref: `r_${String(n).padStart(24, "0")}`, marker: marker(n), facts: { chars, tokens: 1, empty: false } });
const target = { sandboxId: "box-1", namespace: "sandboxes", readOnly: false, shared: false };
const send = vi.fn(async (_call: string) => "sealed answer");
const make = sealedSandboxCalls({ runId: "run_1" } as never, ["sandbox-run"])!;
const run = () => make({ target, tool: "run", args: { command: marker(1) }, timeoutMs: 1500, send });

beforeEach(() => {
  vi.clearAllMocks();
  m.receive.mockReset();
  m.prepare.mockResolvedValue({ id: "n.run.1", call: "sealed call" });
});

it("has what the model writes in each sandbox tool sealed", () => {
  sealedSandboxCalls({} as never, ["sandbox-run", "sandbox-edit-file", "sandbox-deliver-files", "git-read", "sandbox-pw-type", "sandbox-pw-wait-for", "sandbox-pw-snapshot", "web-search"]);
  expect(m.seal.mock.calls.map(([slug, schema]) => [slug, freeTextPointers(schema)])).toEqual([
    ["sandbox-run", ["/cmd"]],
    ["sandbox-edit-file", ["/path", "/oldString", "/newString"]],
    ["sandbox-deliver-files", ["/paths/*"]],
    ["git-read", ["/args"]],
    ["sandbox-pw-type", ["/element", "/ref", "/text"]],
    ["sandbox-pw-wait-for", ["/text", "/textGone"]],
    ["sandbox-pw-snapshot", []],
  ]);
  expect(sealedSandboxCalls({} as never, ["web-search"])).toBeUndefined();
});

it("carries the sealed call and answer, and gives the result's marker", async () => {
  m.finish.mockResolvedValue({ inline: ref(2), chars: 10 });
  expect(await run()).toEqual({ text: marker(2), failed: false });
  expect(m.prepare.mock.calls[0]![1]).toEqual({ sandbox: "box-1", namespace: "sandboxes", tool: "run", args: { command: marker(1) }, timeoutSeconds: 2, readOnly: false, shared: false });
  expect(send).toHaveBeenCalledWith("sealed call");
  expect(m.finish.mock.calls[0]![1]).toMatchObject({ sandbox: "box-1", namespace: "sandboxes", id: "n.run.1", answer: "sealed answer" });
});

it("gives an image and a file as they came, sealed", async () => {
  const attachment = { sealedJson: marker(5) };
  m.finish.mockResolvedValue({ inline: ref(2), chars: 5, image: { ref: ref(4), mimeType: "image/png" }, attachment });
  expect(await run()).toEqual({ text: marker(2), failed: false, image: { data: marker(4), mimeType: "image/png" }, attachment });
});

it("saves a long result by name and shows its preview", async () => {
  m.finish.mockResolvedValue({ spilled: { full: ref(3, 900), preview: ref(4, 100) }, chars: 900 });
  const out = (await run()) as { text: string };
  expect(out.text).toContain(marker(4));
  expect(out.text).not.toContain(marker(3));
  expect(m.save.mock.calls[0]![1]).toBe(ref(3).ref);
});

it("sends nothing to the sandbox when the call is refused", async () => {
  m.prepare.mockResolvedValue({ refused: "Error: command blocked" });
  expect(await run()).toEqual({ refused: "Error: command blocked" });
  m.prepare.mockRejectedValue(new ToolCallRefused(409, "sandbox-held"));
  expect(await run()).toEqual({ refused: "Error: this sandbox belongs to another conversation." });
  expect(send).not.toHaveBeenCalled();
});

it("tells a timeout from other failures, and leaves a gone sandbox to the tool", async () => {
  m.finish.mockResolvedValue({ error: "timeout" });
  expect(await run()).toEqual({ timedOut: true });
  m.finish.mockResolvedValue({ error: "sandbox-outdated" });
  expect(await run()).toMatchObject({ refused: expect.stringContaining("older image") });
  m.finish.mockResolvedValue({ inline: ref(2), chars: 5, failed: true });
  expect(await run()).toEqual({ text: marker(2), failed: true });
  send.mockRejectedValueOnce(new Error("Could not connect to the backend sandbox: box-1"));
  await expect(run()).rejects.toThrow("Could not connect to the backend sandbox");
});

it("asks again for the result of a call that ran, and never runs it twice", async () => {
  m.finish.mockRejectedValueOnce(new Error("timed out")).mockResolvedValueOnce({ inline: ref(2), chars: 5 });
  expect(await run()).toMatchObject({ text: marker(2) });
  m.finish.mockRejectedValue(new Error("timed out"));
  expect(await run()).toEqual({ refused: expect.stringContaining("the call ran") });
  expect(send).toHaveBeenCalledTimes(2);
});

it("says nothing ran when a call could not be prepared", async () => {
  m.prepare.mockRejectedValue(new Error("timed out"));
  expect(await run()).toEqual({ refused: expect.stringContaining("nothing ran") });
  expect(send).not.toHaveBeenCalled();
});

const records = () => new ReadableStream<Uint8Array>();
const sendFile = vi.fn(async (_call: string, _ms: number) => records());
const deliver = () => make({ target, tool: "deliver", args: { path: marker(1) }, timeoutMs: 1500, send, sendFile });

it("passes a large file from the router to the data plane, once more when it breaks off", async () => {
  const attachment = { sealedJson: marker(5) };
  m.finish.mockResolvedValue({ stream: true });
  m.prepare.mockResolvedValueOnce({ id: "n.deliver.1", call: "deliver call" }).mockResolvedValueOnce({ id: "n.stream.2", call: "stream call" }).mockResolvedValueOnce({ id: "n.stream.3", call: "stream again" });
  m.receive.mockRejectedValueOnce(new ToolCallRefused(400, "file-incomplete")).mockResolvedValueOnce({ inline: ref(2), chars: 5, attachment });
  expect(await deliver()).toEqual({ text: marker(2), failed: false, attachment });
  expect(m.prepare.mock.calls.map(([, req]) => [req.tool, req.args])).toEqual([["deliver", { path: marker(1) }], ["stream", { path: marker(1) }], ["stream", { path: marker(1) }]]);
  expect(sendFile.mock.calls.map(([call]) => call)).toEqual(["stream call", "stream again"]);
  expect(m.receive.mock.calls[1]![1]).toMatchObject({ sandbox: "box-1", namespace: "sandboxes", id: "n.stream.3" });
});

it("a delivered file that never came is no success, and a result not saved still shows its start", async () => {
  m.finish.mockResolvedValue({ inline: ref(2), chars: 5 });
  expect(await deliver()).toEqual({ refused: "Error: the file did not arrive. Try again." });
  m.finish.mockResolvedValue({ spilled: { full: ref(3, 900), preview: ref(4, 100) }, chars: 900 });
  m.save.mockRejectedValueOnce(new Error("no answer"));
  const out = (await run()) as { text: string };
  expect(out.text).toContain(marker(4));
  expect(out.text).toContain("The call ran");
});

it("tells the agent it can't replace a shared sandbox", async () => {
  m.finish.mockResolvedValue({ error: "sandbox-outdated" });
  const out = await make({ target: { ...target, shared: true }, tool: "run", args: { command: marker(1) }, timeoutMs: 1500, send, sendFile });
  expect(out).toEqual({ refused: expect.stringContaining("only an operator") });
});

it("says so when a large file can't be sent whole", async () => {
  m.finish.mockResolvedValue({ stream: true });
  m.receive.mockRejectedValue(new ToolCallRefused(400, "file-incomplete"));
  expect(await deliver()).toEqual({ refused: "Error: the file could not be sent whole. Try again." });
  expect(m.receive).toHaveBeenCalledTimes(2);
  m.receive.mockResolvedValue({ inline: ref(2), chars: 5, failed: true });
  expect(await deliver()).toEqual({ text: marker(2), failed: true });
});

it("says a command may have run when the connection breaks, and doesn't of a read", async () => {
  send.mockRejectedValueOnce(new TypeError("fetch failed"));
  expect(await run()).toEqual({ refused: expect.stringContaining("may have run") });
  send.mockRejectedValueOnce(new TypeError("fetch failed"));
  await expect(make({ target, tool: "read", args: { path: marker(1) }, timeoutMs: 1500, send, sendFile })).rejects.toThrow("fetch failed");
});

it("closes a file's stream when its upload breaks off", async () => {
  const cancelled = vi.fn();
  sendFile.mockResolvedValueOnce(new ReadableStream({ cancel: cancelled }) as never);
  m.finish.mockResolvedValue({ stream: true });
  // The upload holds the stream it was given.
  m.receive.mockImplementationOnce(async (_run, _call, upload: ReadableStream) => {
    upload.getReader();
    throw new Error("reset");
  }).mockResolvedValue({ inline: ref(2), chars: 5, attachment: { sealedJson: marker(5) } });
  expect(await deliver()).toMatchObject({ failed: false });
  expect(cancelled).toHaveBeenCalled();
});
