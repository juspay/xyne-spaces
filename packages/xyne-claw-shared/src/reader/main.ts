/**
 * The reader process (index.ts starts one per file or page): a JSON line and the bytes on stdin,
 * then what they hold on stdout, each part after a line `<name> <bytes>`. It has no environment,
 * network or files to rely on, so everything it needs is in its own bundle.
 */
import type { FileResults } from "./index.js";

/** What the callers keep of an attachment, at most (claw-auth run-files.ts). */
const MAX_TEXT_BYTES = 10 * 1024 * 1024;

function capped(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= MAX_TEXT_BYTES) return text;
  return `${bytes.subarray(0, MAX_TEXT_BYTES).toString("utf8").replace(/\uFFFD$/, "")}\n\n[Truncated: only the first ${MAX_TEXT_BYTES / 1024 / 1024} MB of this text are shown.]`;
}

const readers: { [K in keyof FileResults]: (bytes: Buffer, name: string) => Promise<FileResults[K]> } = {
  xlsx: async (b, name) => capped(await (await import("../attachments/xlsx.js")).xlsxBufferToMarkdown(b, name)),
  docx: async (b, name) => (await import("../attachments/docx.js")).docxBufferToMarkdown(b, name),
  pptx: async (b, name) => (await import("../attachments/pptx.js")).pptxBufferToMarkdown(b, name),
  pdf: async (b, name) => (await import("../attachments/pdf.js")).pdfBufferToMarkdown(b, name),
  // Each entry goes out as it is done; index.ts makes the list of them. Without any, the archive's own text goes.
  zip: async (b, name) => {
    let n = 0;
    const { files, manifest } = await (await import("../attachments/zip.js")).zipBufferToContextFiles(b, name, (entry, file) => send(`entry${n++}`, JSON.stringify({ entry, file })));
    return { files: manifest.length ? [] : files, manifest: [] };
  },
  "kb-xlsx": async (b, name) => (await import("../mcp/spaces-tools/knowledge-base/xlsx.js")).extractXlsxText(b, name),
  "xlsx-text": async (b) => optional((await import("../tools/google/office.js")).xlsxToText(b)),
  "docx-text": async (b) => optional((await import("../tools/google/office.js")).docxToText(b)),
  "pptx-text": async (b) => optional((await import("../tools/google/office.js")).pptxToText(b)),
  "pdf-text": async (b) => {
    const { text, pages } = await (await import("../attachments/pdf.js")).pdfText(b);
    return { text: capped(text), pages };
  },
};

const optional = (text: string | undefined) => (text ? capped(text) : null);

/** Resolves once the part is on its way, so it is there even if the next one never comes. */
const send = (name: string, text: string | Buffer) =>
  new Promise<void>((resolve) => {
    const bytes = typeof text === "string" ? Buffer.from(text) : text;
    process.stdout.write(`${name} ${bytes.length}\n`);
    process.stdout.write(bytes, () => resolve());
  });

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
let input = Buffer.concat(chunks);
chunks.length = 0;
const line = input.indexOf(10);
const header = JSON.parse(input.subarray(0, line).toString("utf8")) as { kind: string; name?: string; convert?: boolean; type?: string };
input = input.subarray(line + 1);

if (header.kind === "page") {
  const { plainText, toMarkdown } = await import("./page.js");
  const html = input.toString("utf8");
  input = Buffer.alloc(0);
  await send("text", plainText(html));
  if (header.convert) await send("markdown", toMarkdown(html));
} else if (header.kind === "thumbnail") {
  const { renderThumbnail } = await import("./thumbnail.js");
  await send("thumbnail", (await renderThumbnail(input, header.type ?? "")) ?? Buffer.alloc(0));
} else {
  await send("result", JSON.stringify(await readers[header.kind as keyof FileResults](input, header.name ?? "")));
}
// A parser may leave a stream open.
process.exit(0);
