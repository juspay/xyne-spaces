/**
 * The production build of claw-auth, the runtime and the MCP service: each one's scripts/build.mjs
 * calls this with its entries, and esbuild bundles them with their dependencies as ESM into dist/.
 * There are no source maps. Without `minify` a stack keeps its function names, and its line is the
 * one in dist/, which the same build of that commit gives again.
 */
import { spawnSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { logValuesPlugin } from "./log-values.mjs";

/** esbuild plugins for every service's code. vitest and `tsx watch` don't go through this build: there, a log line prints its values in full. */
const plugins = (expected) => [logValuesPlugin({ expected })];

const shared = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reader = path.join(shared, "src/reader/main.ts");

/**
 * `splitting`: entries share their modules through dist/chunk-*.mjs, so a module loaded from two
 * entries in one process is one instance. `files`: what the code reads next to itself, as
 * { "path under dist/": source }.
 */
export async function bundleService({ root, entries, external = [], splitting = false, minify = false, files = {} }) {
  const outdir = path.join(root, "dist");
  rmSync(outdir, { recursive: true, force: true });
  const options = {
    absWorkingDir: root,
    outdir,
    bundle: true,
    minify,
    platform: "node",
    format: "esm",
    target: "node22",
    outExtension: { ".js": ".mjs" },
    legalComments: "none",
    define: { "process.env.XYNE_BUNDLED": '"1"', __dirname: "__bundleDir", __filename: "__bundleFile" },
    // CommonJS dependencies inside an ESM bundle still call require(), and read files next to them.
    banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url), __bundleDir = import.meta.dirname, __bundleFile = import.meta.filename;' },
    logLevel: "warning",
  };
  await build({ ...options, entryPoints: { ...entries, "log-check": path.join(shared, "scripts/log-check.ts") }, splitting, external, plugins: plugins(true) });
  checkLog(path.join(outdir, "log-check.mjs"));
  // The process files and web pages are read in: one file, which needs no other.
  await build({ ...options, entryPoints: { "reader/main": reader }, plugins: plugins(false) });
  checkReader(path.join(outdir, "reader/main.mjs"));
  for (const [to, from] of Object.entries(files)) cpSync(from, path.join(outdir, to), { recursive: true });
}

/** Reads a made-up page with the reader, started as in production: a build never holds one that can't start. */
function checkReader(file) {
  const page = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${path.dirname(file)}/`, file], {
    env: {},
    cwd: "/",
    input: '{"kind":"page","convert":true}\n<p>one <b>two</b></p>',
    encoding: "utf8",
  });
  if (page.status !== 0 || page.stdout !== "text 7\none twomarkdown 11\none **two**") {
    throw new Error(`the bundled reader doesn't run: ${page.status} ${page.stderr} ${page.stdout}`);
  }
}

/** Writes one line with the bundle's logger: a file's name has to come out as its length, an id as it is. */
function checkLog(file) {
  const line = spawnSync(process.execPath, [file, "a made-up name", "run-1"], { env: {}, encoding: "utf8" });
  if (!line.stdout.includes("read 14 chars for run-1") || line.stdout.includes("made-up")) {
    throw new Error(`the bundle's log lines don't print as they should: ${line.status} ${line.stderr} ${line.stdout}`);
  }
  rmSync(file);
}
