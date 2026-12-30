/**
 * Bundles the reader (src/reader/main.ts) into dist/reader/main.mjs, for the images that run the
 * services from source: the reader itself runs with plain node and no other files. Then reads one
 * made-up page with it, started as in production, so an image is never built with one that can't start.
 */
import { spawnSync } from "node:child_process";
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

const page = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${path.dirname(outfile)}/`, outfile], {
  env: {},
  cwd: "/",
  input: '{"kind":"page","convert":true}\n<p>one <b>two</b></p>',
  encoding: "utf8",
});
if (page.status !== 0 || page.stdout !== "text 7\none twomarkdown 11\none **two**") {
  throw new Error(`the bundled reader doesn't run: ${page.status} ${page.stderr} ${page.stdout}`);
}
