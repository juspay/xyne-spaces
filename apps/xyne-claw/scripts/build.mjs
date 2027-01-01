/** Production build into dist/: the service and the Redis client of its watchdog thread. */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleService } from "../../../packages/xyne-claw-shared/scripts/bundle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shared = createRequire(path.join(root, "../../packages/xyne-claw-shared/package.json"));

await bundleService({
  root,
  entries: { main: "src/main.ts", "watchdog-redis": "src/watchdog-redis.ts" },
  splitting: true,
  files: {
    "mermaid.min.js": shared.resolve("mermaid/dist/mermaid.min.js"), // sent to the sandbox for a video's diagrams
    "package.json": path.join(root, "node_modules/@earendil-works/pi-coding-agent/package.json"), // the agent library reads its version
  },
});
