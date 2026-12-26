import { refused } from "../mcp/webfetch.js";
import type { ToolExecutionContext } from "./types.js";
import { checkWebEgress } from "./web-egress-guard.js";

const LOCAL_HOST = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/**
 * Why a browser tool may not open `address`, or null: webfetch's checks on the address, then Jev
 * through the run's data plane. A local address stays on the machine the browser runs on, so it
 * isn't checked. The address is checked as the browser reads it (`href`).
 */
export async function refusedAddress(address: unknown, context: ToolExecutionContext | undefined): Promise<string | null> {
  const parsed = typeof address === "string" ? URL.parse(address) : null;
  if (!parsed) return "Error: url must be an absolute http(s) URL (starting with http:// or https://).";
  if (/^https?:$/.test(parsed.protocol) && LOCAL_HOST.test(parsed.hostname)) return null;
  const refusal = await refused(parsed.href);
  if (refusal) return refusal;
  const judged = await checkWebEgress({ kind: "url", texts: [parsed.href], parsed, judge: context?.judgeWebEgressInRun });
  return judged ? `Error: ${judged}` : null;
}
