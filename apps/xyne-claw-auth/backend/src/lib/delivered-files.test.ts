import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ bytes: vi.fn(), runFor: vi.fn(), reveal: vi.fn(), transit: vi.fn() }));
vi.mock("./data-plane.js", () => ({ fileBytes: m.bytes, dataPlaneRunFor: m.runFor, revealRefs: m.reveal, isTransitRun: m.transit }));
vi.mock("./data-plane-reply.js", () => ({ takeUnfinished: async () => [] }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: () => {}, info: () => {}, error: () => {} }) }));

const { MAX_OPENED_BYTES, openFiles } = await import("./delivered-files.js");
const { finishAnswer, revealProgressPost } = await import("./reveal-answer.js");

const file = { runId: "run_1", ref: "r_00000000000000000000000a" };
const large = (over = {}) => ({ fileName: "a.zip", mimeType: "application/zip", data: "", size: 3, file, ...over });
const small = { fileName: "b.txt", mimeType: "text/plain", data: "aGk=" };

beforeEach(() => {
  m.bytes.mockReset().mockResolvedValue(Buffer.from("zip"));
  m.runFor.mockReset().mockResolvedValue("run_1");
  m.transit.mockReset().mockResolvedValue(false);
  m.reveal.mockReset();
});

it("opens a large file for an answer claw-auth keeps, and keeps it named for Spaces", async () => {
  const answer = { sessionId: "s", result: "Here", attachments: [small, large()] };
  expect(await finishAnswer("s", answer)).toEqual({ ...answer, attachments: [small, { fileName: "a.zip", mimeType: "application/zip", data: "emlw", size: 3 }] });
  m.bytes.mockClear();
  expect(await finishAnswer("s", answer, { keepFiles: true })).toEqual(answer);
  expect(m.bytes).not.toHaveBeenCalled();
});

it("opens the file its sealed metadata names", async () => {
  const marker = `⟦ref:${file.ref}⟧`;
  m.reveal.mockResolvedValue({ [file.ref]: JSON.stringify(large()) });
  expect(await finishAnswer("s", { result: "Here", attachments: [{ sealedJson: marker }] })).toMatchObject({ attachments: [{ data: "emlw" }] });
});

it("drops a file of another run, or one named wrongly", async () => {
  const attachments = [large({ file: { ...file, runId: "run_2" } }), large({ file: { runId: "run_1" } }), small];
  for (const keepFiles of [true, false]) expect(await finishAnswer("s", { result: "Here", attachments }, { keepFiles })).toMatchObject({ attachments: [small] });
  m.runFor.mockResolvedValue(null);
  expect(await finishAnswer("s", { result: "Here", attachments: [large()] })).toMatchObject({ attachments: [] });
  expect(m.bytes).not.toHaveBeenCalled();
});

it("names the files it leaves out, and still gives the answer", async () => {
  m.bytes.mockRejectedValueOnce(new Error("down"));
  const out = await finishAnswer("s", { result: "Here", parts: [{ type: "text", id: "1", text: "Here" }], attachments: [large(), small] });
  expect(out).toMatchObject({ result: expect.stringMatching(/^Here\n\n_Couldn't attach a\.zip:/), attachments: [small] });
  expect(out.parts).toHaveLength(2);
});

it("holds no more than its limit, and takes no short file", async () => {
  const size = MAX_OPENED_BYTES - 1;
  m.bytes.mockResolvedValue({ length: size, toString: () => "" });
  const { attachments, left } = await openFiles([large({ size }), large({ fileName: "c.zip", size: 2 })]);
  expect([attachments.map((a) => a.fileName), left]).toEqual([["a.zip"], ["c.zip"]]);
  expect(m.bytes).toHaveBeenCalledTimes(1);
  m.bytes.mockResolvedValue(Buffer.from("zi"));
  expect((await openFiles([large()])).left).toEqual(["a.zip"]);
});

it("leaves a large file out of live progress: it comes with the answer", async () => {
  const body = { sessionId: "s", attachment: large() };
  await revealProgressPost(body);
  expect(body).toEqual({ sessionId: "s" });
  const plain = { sessionId: "s", attachment: small };
  await revealProgressPost(plain);
  expect(plain.attachment).toEqual(small);
});

it("counts the files that came whole, and takes a smaller limit", async () => {
  const whole = { fileName: "w.pdf", mimeType: "application/pdf", data: "A".repeat(4_000) };
  const { attachments, left } = await openFiles([whole, large({ size: 1_000 })], 3_500);
  expect([attachments, left]).toEqual([[whole], ["a.zip"]]);
});
