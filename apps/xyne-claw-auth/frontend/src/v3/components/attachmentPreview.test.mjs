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

test("text attachments open as plain text even with an HTML filename", async () => {
  for (const type of ["text/plain; charset=utf-8", "text/markdown", "text/csv", "text/json", "application/json"]) {
    openAttachmentBlob(new Blob(["<b>hello</b>"], { type }), "note.html");
    const preview = opened.pop();
    assert.equal(preview.type, "text/plain; charset=utf-8");
    assert.equal(await preview.text(), "<b>hello</b>");
  }
});

test("generic documents use their filename type inside the sandbox", async () => {
  for (const [name, mime] of [["a.html", "text/html"], ["a.SVG", "image/svg+xml"], ["a.xml", "application/xml"]]) {
    for (const type of ["", "application/octet-stream"]) {
      openAttachmentBlob(new Blob(["hello"], { type }), name);
      const html = await opened.pop().text();
      const [, url] = html.match(/sandbox="" .*src="(blob:[^"]+)"/);
      assert.equal(resolveObjectURL(url).type, mime);
    }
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
