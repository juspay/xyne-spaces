import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

const reply = vi.fn<(url: string) => Response>();
vi.hoisted(() => {
  process.env["BITBUCKET_BASE_URL"] = "https://bitbucket.example.net";
});
vi.mock("xyne-claw-shared/mcp/safe-fetch", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  safeFetch: async (url: string) => reply(url),
  configuredFetch: async (url: string) => reply(url),
}));
const { runConnectorTool } = await import("./index.js");

const token = `${randomUUID()}+/=`;
const username = "reader";
const basic = Buffer.from(`${username}:${token}`).toString("base64");
const file = { fileName: "a.png", contentType: "image/png", fileData: Buffer.from("x").toString("base64") };
const pr = { workspace: "P", repository: "r", projectKey: "P", repoSlug: "r", pull_request_id: 1, prId: 1, prNumber: 1 };
const run = (type: string, tool: string, params: Record<string, unknown>) =>
  runConnectorTool(type, tool, { username, token, apiKey: token }, params, (text) => text).then((result) => result.content, (err: Error) => err.message);
/** A failed reply whose text is cut inside `value`. */
const failing = (value: string, cut: number) => new Response(`${"x".repeat(cut - 10)}${value}`, { status: 500 });

beforeEach(() => void reply.mockReset());

it.each([
  ["bitbucket", "get-pr-comments", pr],
  ["bitbucket", "get-pr-template", pr],
  ["bitbucket", "list-pull-requests", pr],
  ["bitbucket", "upload-pr-screenshot", { ...pr, ...file }],
  ["github", "github-repo-snapshot", { owner: "o", repo: "r" }],
  ["github", "upload-pr-attachment", { ...file, owner: "o", repo: "r" }],
  ["postman", "runMonitor", { monitorId: "1-2" }],
] as const)("%s %s: a failed reply is cut after its sign-in is hidden", async (type, tool, params) => {
  for (const value of [token, Buffer.from(token).toString("base64"), encodeURIComponent(token), ...(type === "bitbucket" ? [basic] : [])]) {
    reply.mockImplementation(() => failing(value, type === "postman" ? 400 : 300));
    const text = await run(type, tool, params);
    expect(text).toMatch(/x{250}/);
    expect(text).not.toContain(value.slice(0, 8));
  }
});

it("an uploaded file whose comment failed comes back without the token too", async () => {
  const encoded = Buffer.from(token).toString("base64");
  reply.mockImplementation((url) =>
    url.endsWith("/comments") ? new Response(`${encoded} ${"x".repeat(168)}${token}`, { status: 500 }) : url.startsWith("https://uploads.") ? Response.json({ url: "https://github.example/a" }) : Response.json({ id: 1 }));
  const text = await run("github", "upload-pr-attachment", { ...file, owner: "o", repo: "r", prNumber: 1 });
  expect(text).toContain("could not comment on #1");
  for (const value of [token, encoded]) expect(text).not.toContain(value.slice(0, 8));
});
