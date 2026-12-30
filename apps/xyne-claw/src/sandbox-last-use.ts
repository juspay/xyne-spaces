/** When each conversation sandbox was last used, noted in Redis for every pod. */
import type { LastUse } from "xyne-claw-shared";
import { ownershipClient } from "./run-ownership.js";

/** Longer than a sandbox lives (24 hours), so no note goes before its sandbox. */
const KEEP_SECONDS = 25 * 60 * 60;

const key = (claimName: string): string => `claw:sandbox-last-use:${claimName}`;

/** Undefined without Redis (REDIS_HOST unset), where there is one process. */
export function sandboxLastUse(client = ownershipClient()): LastUse | undefined {
  if (!client) return undefined;
  return {
    async note(claimName, at) {
      await client.set(key(claimName), String(at), "EX", KEEP_SECONDS);
    },
    async read(claimName) {
      const at = await client.get(key(claimName));
      if (at === null) return null;
      if (!/^\d+$/.test(at)) throw new Error("The last use of the sandbox isn't a time.");
      return Number(at);
    },
  };
}
