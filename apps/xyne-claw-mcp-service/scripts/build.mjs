/**
 * Production build: the service and each builtin MCP server bundled by esbuild
 * into minified ESM under dist/ (dist/main.mjs, dist/servers/<name>.mjs), with
 * their dependencies inlined and no sourcemaps. The runtime image ships dist/
 * only, not the TypeScript sources or node_modules.
 */
import { build } from "esbuild";
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "dist");

const servers = readdirSync(path.join(root, "src/servers"))
  .filter((f) => f.endsWith("-server.ts"))
  .map((f) => path.join("src/servers", f));

rmSync(outdir, { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: [
    { in: "src/main.ts", out: "main" },
    ...servers.map((f) => ({ in: f, out: path.join("servers", path.basename(f, ".ts")) })),
  ],
  outdir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outExtension: { ".js": ".mjs" },
  minify: true,
  sourcemap: false,
  legalComments: "none",
  // Bundled code runs from dist/: builtin servers are dist/servers/<name>.mjs (servers/index.ts).
  define: { "process.env.XYNE_MCP_BUNDLED": '"1"' },
  // CommonJS dependencies inside an ESM bundle still call require().
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  // Native: pdfjs (pulled in by xyne-claw-shared's tool registry) needs it at load to polyfill
  // DOMMatrix. Shipped next to dist/ as node_modules/@napi-rs (Dockerfile).
  external: ["@napi-rs/canvas"],
  logLevel: "warning",
});
