import { afterEach, expect, it, vi } from "vitest";
import { createPptTool } from "./tools.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const model = { provider: "litellm", apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:1/v1" };
const create = (slides: unknown[], image?: (url: string) => Promise<Response>) => {
  const fetch = vi.fn(async (url: unknown) => image && !String(url).startsWith(model.baseUrl) ? image(String(url)) : Response.json({ choices: [{ message: { content: JSON.stringify({ title: "T", slides }) } }] }));
  vi.stubGlobal("fetch", fetch);
  const text = createPptTool.execute({ query: "q", num_slides: 3 }, { config: {}, meta: {}, providerConfig: model } as never) as Promise<string>;
  return { fetch, text };
};
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("places a public https image, and asks for none at another address", async () => {
  vi.stubEnv("HTTPS_PROXY", "http://proxy.test:3128");
  const box = { x: 1, y: 1, w: 1, h: 1 };
  const links = ["https://1.1.1.1/a.png", "https://10.0.0.5/b.png", "http://1.1.1.1/c.png", "https://1.1.1.1/to-internal.png"];
  const { fetch, text } = create([{ objects: links.map((path) => ({ type: "image", options: { ...box, path } })) }], async (url) =>
    url.endsWith("/to-internal.png")
      ? new Response(null, { status: 302, headers: { location: "https://10.0.0.5/b.png" } })
      : new Response(Buffer.from(PNG.split(",")[1]!, "base64")));
  const result = await text;
  expect(result).toContain("3 image(s) left out");
  expect(fetch.mock.calls.map(([url]) => String(url)).slice(1).sort()).toEqual([links[0], links[3]]);
  // the slide JSON for the next edit keeps the link, not the picture
  const json = result.slice(result.indexOf('{"title"'));
  expect(json).toContain(links[0]);
  expect(json).not.toContain("base64");
});

it("places no file or http link, and says how many were left out", async () => {
  const box = { x: 1, y: 1, w: 1, h: 1 };
  const { fetch, text } = create([
    { objects: [{ type: "image", options: { ...box, data: PNG } }, { type: "image", options: { ...box, path: "/no/such/file.png" } }] },
    { background: { path: "http://img.test/a.png" }, objects: [{ type: "image", src: "http://img.test/b.png", options: box }] },
  ]);
  expect(await text).toContain("3 image(s) left out");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("refuses a deck with too many slides or objects", async () => {
  expect(await create(Array.from({ length: 61 }, () => ({}))).text).toContain("at most 60");
  expect(await create([{ objects: Array.from({ length: 501 }, () => ({})) }]).text).toContain("at most 500");
});
