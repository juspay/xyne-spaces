import { afterEach, expect, it, vi } from "vitest";
import { createPptTool } from "./tools.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const model = { provider: "litellm", apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:1/v1" };
const create = (slides: unknown[]) => {
  const fetch = vi.fn(async (..._args: unknown[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ title: "T", slides }) } }] }));
  vi.stubGlobal("fetch", fetch);
  const text = createPptTool.execute({ query: "q", num_slides: 3 }, { config: {}, meta: {}, providerConfig: model } as never) as Promise<string>;
  return { fetch, text };
};
afterEach(() => vi.unstubAllGlobals());

it("places embedded images only, and says how many were left out", async () => {
  const box = { x: 1, y: 1, w: 1, h: 1 };
  const { fetch, text } = create([
    { objects: [{ type: "image", options: { ...box, data: PNG } }, { type: "image", options: { ...box, path: "/no/such/file.png" } }] },
    { background: { path: "https://img.test/a.png" }, objects: [{ type: "image", src: "https://img.test/b.png", options: box }] },
  ]);
  expect(await text).toContain("3 image(s) left out");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("refuses a deck with too many slides or objects", async () => {
  expect(await create(Array.from({ length: 61 }, () => ({}))).text).toContain("at most 60");
  expect(await create([{ objects: Array.from({ length: 501 }, () => ({})) }]).text).toContain("at most 500");
});
