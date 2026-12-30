import { afterEach, expect, it, vi } from "vitest";
import { readEmail } from "./gmail.js";

afterEach(() => vi.unstubAllGlobals());

async function read(html: string): Promise<string> {
  const message = { id: "m1", threadId: "t1", payload: { mimeType: "text/html", headers: [], body: { data: Buffer.from(html).toString("base64url") } } };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(message), { headers: { "content-type": "application/json" } })));
  return (await readEmail("token", "m1")).text;
}

it("reads an HTML mail as text with its links and lines", async () => {
  const text = await read(
    `<style>p{color:red}</style><p>Hello&nbsp;<b>Ada</b></p><ul><li>one</li><li>two</li></ul><a data-href="https://track.test" href="https://real.test/?a=1&amp;b=2">Reset</a> <a href="#top">Top</a><br/>Bye`,
  );
  expect(text).toContain("Hello Ada\none\ntwo\nReset (https://real.test/?a=1&b=2) Top\nBye");
  expect(text).not.toContain("color");
});

it("reads a long mail of unclosed tags in a moment", async () => {
  const start = performance.now();
  await read(`${"<a href=".repeat(50_000)}${"<style ".repeat(50_000)}`);
  expect(performance.now() - start).toBeLessThan(3000);
}, 60_000);
