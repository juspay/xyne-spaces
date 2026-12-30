/**
 * Bundles the reader (src/reader/main.ts) into dist/reader/main.mjs, for the images that run the
 * services from source: the reader itself runs with plain node and no other files. Then reads one
 * made-up page and draws two thumbnails with it, started as in production, so an image is never built
 * with one that can't start, under the same memory limit on Linux. The WASM files the thumbnails need
 * are copied next to it.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist/reader/main.mjs");

await build({
  absWorkingDir: root,
  entryPoints: ["src/reader/main.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: true,
  legalComments: "none",
  // CommonJS dependencies inside an ESM bundle still call require().
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  logLevel: "warning",
});

const resolve = createRequire(import.meta.url).resolve;
copyFileSync(resolve("@embedpdf/pdfium/pdfium.wasm"), path.join(path.dirname(outfile), "pdfium.wasm"));
copyFileSync(path.join(path.dirname(resolve("@jsquash/webp/decode.js")), "codec/dec/webp_dec.wasm"), path.join(path.dirname(outfile), "webp_dec.wasm"));

const PRLIMIT = "/usr/bin/prlimit";
const node = [process.execPath, "--permission", `--allow-fs-read=${path.dirname(outfile)}/`, outfile];
const [command, ...args] = process.platform === "linux" && existsSync(PRLIMIT) ? [PRLIMIT, `--data=${448 * 1024 * 1024}`, ...node] : node;
const read = (input) => spawnSync(command, args, { env: {}, cwd: "/", input });

const page = read('{"kind":"page","convert":true}\n<p>one <b>two</b></p>');
if (page.status !== 0 || page.stdout.toString("utf8") !== "text 7\none twomarkdown 11\none **two**") {
  throw new Error(`the bundled reader doesn't run: ${page.status} ${page.stderr} ${page.stdout}`);
}

const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
const WEBP = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAQAAAA8Q87//8x8OMqL/AQA=", "base64");
for (const [type, bytes] of [["application/pdf", Buffer.from(PDF)], ["image/webp", WEBP]]) {
  const thumb = read(Buffer.concat([Buffer.from(`${JSON.stringify({ kind: "thumbnail", type })}\n`), bytes]));
  const line = thumb.stdout.indexOf(10);
  const size = Number(thumb.stdout.subarray(0, line).toString("latin1").replace("thumbnail ", ""));
  if (thumb.status !== 0 || !(size > 0) || thumb.stdout[line + 1] !== 0xff || thumb.stdout[line + 2] !== 0xd8) {
    throw new Error(`the bundled reader makes no ${type} thumbnail: ${thumb.status} ${thumb.stderr}`);
  }
}
