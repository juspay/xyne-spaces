import JSZip from "jszip";
import { expect, it } from "vitest";
import { convertAttachments } from "./convert.js";

it("log lines carry each file's type and size; the derived paths keep its name", async () => {
  const zip = new JSZip();
  zip.file("notes.txt", "hello");
  const data = (text: string) => Buffer.from(text).toString("base64");
  const lines: string[] = [];

  const { derivedContextFiles } = await convertAttachments(
    [
      { fileName: "zebra.zip", mimeType: "application/zip", data: await zip.generateAsync({ type: "base64" }) },
      { fileName: "zebra.svg", mimeType: "image/svg+xml", data: data("<svg/>") },
      { fileName: "zebra.bmp", mimeType: "image/bmp", data: data("BM") },
      { fileName: "a.tiff", mimeType: "image/a zebra", data: data("II") },
    ],
    (line) => void lines.push(line),
  );

  expect(derivedContextFiles.map((f) => f.path)).toEqual(expect.arrayContaining(["zebra.svg", "zebra.zip/notes.txt"]));
  expect(lines).toHaveLength(4);
  expect(lines.join("\n")).not.toContain("zebra");
  expect(lines[0]).toContain("image/svg+xml, 8 base64 chars");
  expect(lines[1]).toContain("image/bmp, 4 base64 chars");
  expect(lines[2]).toContain("unknown type, 4 base64 chars");
});
