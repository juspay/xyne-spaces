/** A file the data plane holds, on its way to Spaces: named, never opened here. */
import JSZip from "jszip";
import { expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../lib/data-plane.js", () => ({ spacesBotCall: call, SPACES_FILE_TIMEOUT_MS: 245_000, DataPlaneError: class extends Error {}, fileBytes: vi.fn(), dataPlaneRunFor: vi.fn() }));
vi.mock("../../lib/spaces-bot.js", () => ({ botBearer: async () => "token", spacesBotUrl: (p: string) => p }));
vi.mock("../../lib/safe-fetch.js", () => ({ internalFetch: async () => new Response(JSON.stringify({ clientManifest: "sealed" })) }));
vi.mock("../../config.js", () => ({ CONFIG: { spacesTransitLane: 1, spacesInternalUrl: "http://spaces.test" } }));

const { botFiles, spacesBot, uploadGroups } = await import("./client.js");
const { prepareAgentResultForPosting } = await import("./attachments.js");

const file = { runId: "run_1", ref: "r_00000000000000000000000a" };
const large = (n: number) => ({ fileName: `big-${n}.zip`, mimeType: "application/zip", data: "", size: 8_000_000, file });
const small = (n: number) => ({ fileName: `${n}.txt`, mimeType: "text/plain", data: "aGk=" });

it("sends the file's name with a token that may read it, and waits for the upload", async () => {
  call.mockResolvedValue({ status: 201, facts: { messageId: "m1" } });
  await spacesBot("files/filesUpload", { body: { channelId: "c1" }, files: botFiles([large(1), small(1)]) }, { clawAgentId: "a1", workspaceId: "w1" });
  expect(call.mock.calls[0]![0]).toMatchObject({
    files: [{ name: "big-1.zip", mimeType: "application/zip", file }, { name: "1.txt", mimeType: "text/plain", dataB64: "aGk=" }],
    markers: true,
    timeoutMs: 245_000,
  });
  await spacesBot("files/filesUpload", { body: { channelId: "c1" }, files: botFiles([small(1)]) }, { clawAgentId: "a1", workspaceId: "w1" });
  expect(call.mock.calls[1]![0]).toMatchObject({ markers: false });
  expect(call.mock.calls[1]![0].timeoutMs).toBeUndefined();
});

it("bundles the small files beside the large ones, within the message's limit", async () => {
  const { text, attachments } = await prepareAgentResultForPosting("Done", [large(1), ...Array.from({ length: 10 }, (_, i) => small(i))]);
  expect(attachments.map((a) => [a.mimeType, a.file])).toEqual([["application/zip", undefined], ["application/zip", file]]);
  expect(text).toContain("10 file(s) zipped");
  const many = await prepareAgentResultForPosting("Done", Array.from({ length: 11 }, (_, i) => large(i)));
  expect(many.attachments).toHaveLength(7);
  expect(many.text).toContain("not attached: big-7.zip, big-8.zip, big-9.zip, big-10.zip");
});

it("sends files too large for one upload in more messages of the thread, and names one that fails", async () => {
  call.mockReset();
  const big = (n: number) => ({ ...large(n), size: 4_500_000 });
  call.mockResolvedValueOnce({ status: 201, facts: { messageId: "m1", conversationId: "t1" } }).mockResolvedValueOnce({ status: 500, error: { code: "x" } }).mockResolvedValue({ status: 200, facts: {} });
  const facts = await spacesBot("files/filesUpload", { body: { channelId: "c1", markdownText: "Here" }, files: botFiles([big(1), big(2), big(3), small(1)]) }, { clawAgentId: "a1", workspaceId: "w1" });
  expect(facts.messageId).toBe("m1");
  const sent = call.mock.calls.map(([c]) => [c.route, c.body, c.files?.map((f: { name: string }) => f.name)]);
  expect(sent).toEqual([
    ["files/filesUpload", { channelId: "c1", markdownText: "Here" }, ["big-1.zip", "big-2.zip"]],
    ["files/filesUpload", { channelId: "c1", conversationId: "t1" }, ["big-3.zip", "1.txt"]],
    ["chat/postMessage", { channelId: "c1", conversationId: "t1", markdownText: "_big-3.zip, 1.txt could not be attached, or may be missing._", metadata: { contentFormat: "markdown" } }, undefined],
  ]);
  expect(call.mock.calls[0]![0].files[0]).not.toHaveProperty("size");
});

it("sends the text with the next files when the first are too large to be taken", async () => {
  call.mockReset();
  call.mockResolvedValueOnce({ status: 413, error: { code: "files-too-large" } }).mockResolvedValue({ status: 201, facts: { messageId: "m2", conversationId: "t1" } });
  const zip = { fileName: "all.zip", mimeType: "application/zip", data: "A".repeat(20_000_000) };
  const facts = await spacesBot("files/filesUpload", { body: { channelId: "c1", markdownText: "Here" }, files: botFiles([zip, small(1)]) }, { clawAgentId: "a1", workspaceId: "w1" });
  expect(facts.messageId).toBe("m2");
  expect(call.mock.calls[1]![0].body).toMatchObject({ markdownText: "Here" });
  expect(call.mock.calls[2]![0].body.markdownText).toContain("all.zip");
});

it("groups files by what one upload takes", () => {
  const bytes = (mb: number) => ({ name: "a", mimeType: "a/b", dataB64: "A".repeat(Math.floor((mb * 1024 * 1024 * 4) / 3)) });
  expect(uploadGroups([]).length).toBe(0);
  expect(uploadGroups(Array.from({ length: 11 }, () => bytes(0))).map((g) => g.length)).toEqual([10, 1]);
  expect(uploadGroups([bytes(4), bytes(4), bytes(4)]).map((g) => g.length)).toEqual([2, 1]);
  expect(uploadGroups([bytes(20), bytes(1)]).map((g) => g.length)).toEqual([1, 1]);
});

it("keeps a place for the full answer beside ten files", async () => {
  const { attachments } = await prepareAgentResultForPosting("x".repeat(10_000), Array.from({ length: 10 }, (_, i) => small(i)));
  expect(attachments.length).toBeLessThanOrEqual(10);
  expect(attachments[0]!.mimeType).toBe("text/html");
});

it("puts an image the PDF can't show into the zip, with its bytes", async () => {
  const image = { fileName: "shot.png", mimeType: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64") };
  const { attachments } = await prepareAgentResultForPosting("Done", [image, ...Array.from({ length: 10 }, (_, i) => small(i))]);
  expect(attachments.map((a) => a.mimeType)).toEqual(["application/zip"]);
  const zip = await JSZip.loadAsync(Buffer.from(attachments[0]!.data, "base64"));
  expect(await zip.file("shot.png")!.async("base64")).toBe(image.data);
});
