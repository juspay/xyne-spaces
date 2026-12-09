/** Builtin MCP servers: `<name>.ts` in this directory, launched as `xyne-mcp-server <name>`. */
import { fileURLToPath } from "node:url";
import { BUILTIN_SERVERS } from "xyne-claw-mcp-common/launch-policy";

/**
 * True in the production build (scripts/build.mjs defines it): the service is
 * dist/main.mjs and each builtin server dist/servers/<name>.mjs, run by plain node.
 * Otherwise (dev, tests) the servers are run from source with tsx.
 */
export const BUNDLED = process.env.XYNE_MCP_BUNDLED === "1";

/** Absolute path of a builtin server's entry file. */
export function builtinServerPath(name: string): string {
  if (!BUILTIN_SERVERS.has(name)) throw new Error(`unknown builtin MCP server ${name}`);
  // Bundled, this code is inlined into dist/main.mjs, so the path is relative to dist/.
  const rel = BUNDLED ? `./servers/${name}.mjs` : `./${name}.ts`;
  return fileURLToPath(new URL(rel, import.meta.url));
}
