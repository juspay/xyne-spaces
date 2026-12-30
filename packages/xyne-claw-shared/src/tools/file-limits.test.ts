import { expect, it, vi } from "vitest";
import { FileReadError } from "../reader/index.js";
import { MAX_DOWNLOAD_BYTES, orUnreadable, readDownload } from "./file-limits.js";

const TOO_LARGE = "The file is over 50 MB, the most that can be read here.";

it("gives the bytes of a download", async () => {
  expect((await readDownload(new Response("hello"))).toString()).toBe("hello");
});

it("stops at a stated size past the limit, before reading it", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({ cancel });
  await expect(readDownload(new Response(body, { headers: { "content-length": String(MAX_DOWNLOAD_BYTES + 1) } }))).rejects.toThrow(TOO_LARGE);
  expect(cancel).toHaveBeenCalled();
});

it("stops reading a download that passes the limit without having said so", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const body = new ReadableStream({ pull: (c) => { sent += 1; c.enqueue(chunk); } });
  await expect(readDownload(new Response(body))).rejects.toThrow(TOO_LARGE);
  expect(sent).toBeLessThan(54);
});

it("a file that can't be read is a sentence for the agent; any other failure is thrown on", async () => {
  expect(await orUnreadable(() => Promise.reject(new FileReadError("it may be damaged")))).toEqual({ text: "This file couldn't be read: it may be damaged.", mime: "text/plain" });
  await expect(orUnreadable(() => Promise.reject(new Error("401")))).rejects.toThrow("401");
});
