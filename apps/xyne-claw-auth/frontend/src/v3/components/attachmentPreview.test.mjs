import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { afterEach, test } from "node:test";
import { openAttachmentBlob, openSandboxedPreview } from "./attachmentPreview.ts";

const cleanup = [];
const opened = [];
globalThis.window = {
  open: (url) => opened.push(resolveObjectURL(url)),
  setTimeout: (fn) => cleanup.push(fn),
};
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  opened.length = 0;
  delete globalThis.document;
});

test("document types and filenames open inside an empty sandbox", async () => {
  for (const [type, name] of [
    ["text/html; charset=utf-8", "a.txt"], ["image/svg+xml", "a.png"], ["application/xml", "a"],
    ["image/png", "a.SVG"], ["application/pdf", "a.html"], ["video/mp4", "a.XML"],
  ]) {
    openAttachmentBlob(new Blob([], { type }), name);
    const html = await opened.pop().text();
    assert.match(html, /<iframe .*sandbox="" .*src="blob:/);
  }
});

test("designs allow scripts within the sandbox", async () => {
  openSandboxedPreview(new Blob(), "Design");
  assert.match(await opened[0].text(), /sandbox="allow-scripts allow-forms allow-modals"/);
});

test("PDF, photos and videos open directly", () => {
  for (const type of ["application/pdf", "image/jpeg", "video/mp4"]) {
    openAttachmentBlob(new Blob([], { type }), "file");
    assert.equal(opened.pop().type, type);
  }
});

test("other types download with the original filename", () => {
  let filename;
  globalThis.document = { createElement: () => ({ click() { filename = this.download; } }) };
  openAttachmentBlob(new Blob([], { type: "image/other" }), "photo");
  assert.equal(filename, "photo");
  assert.equal(opened.length, 0);
});
