/**
 * Production build into dist/: the service (main.mjs), the reader and each builtin MCP server
 * (servers/<name>.mjs), each one minified file with its dependencies. The runtime image ships dist/ only.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleService } from "../../../packages/xyne-claw-shared/scripts/bundle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const servers = readdirSync(path.join(root, "src/servers"))
  .filter((f) => f.endsWith("-server.ts"))
  .map((f) => [`servers/${path.basename(f, ".ts")}`, `src/servers/${f}`]);

await bundleService({ root, entries: { main: "src/main.ts", ...Object.fromEntries(servers) }, minify: true });
