import { DataPlaneError } from "./data-plane.js";
import { errMsg } from "./errors.js";
import { classifyToolError, extractErrorStatus } from "./flow-action-error.js";

/** One word: an error's class, the data plane's reason. */
const word = (v: unknown): string | undefined => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : undefined);

/** The codes Node and undici give a call that got no answer. */
const NETWORK_CODE = /^(?:E(?:CONN(?:REFUSED|RESET|ABORTED)|TIMEDOUT|HOSTUNREACH|HOSTDOWN|NETUNREACH|NETDOWN|ADDRNOTAVAIL|NOTFOUND|AI_AGAIN|PIPE|PROTO)|UND_ERR_[A-Z_]{1,40}|ERR_(?:TLS|SSL)_[A-Z_]{1,60})$/;

/** How deep the causes are followed. */
const MAX_CAUSES = 4;

/** The errors `err` was made from, nearest first. */
function causesOf(err: unknown): Error[] {
  const out: Error[] = [];
  for (let e = err instanceof Error ? err.cause : undefined; e instanceof Error && out.length < MAX_CAUSES; e = e.cause) out.push(e);
  return out;
}

const networkCode = (e: Error): string | undefined => {
  const { code } = e as { code?: unknown };
  return typeof code === "string" && NETWORK_CODE.test(code) ? code : undefined;
};

/** The bot's send words a refusal as `Spaces 403: …` (lib/bot-send.ts). */
const botSendStatus = (err: unknown): number | undefined => {
  const m = /^Spaces (\d{3}):/.exec(errMsg(err));
  return m ? Number(m[1]) : undefined;
};

function describeError(err: unknown): string {
  const real = err instanceof Error ? err : undefined;
  const name = real ? word(real.name) ?? "Error" : typeof err;
  const causes = causesOf(err);
  const status = extractErrorStatus(err) ?? botSendStatus(err);
  const reason = err instanceof DataPlaneError ? word(err.reason) : undefined;
  const cause = word(causes[0]?.name);
  const network = (real ? [real, ...causes] : []).map(networkCode).find(Boolean);
  // Its own answer to the person, which the classifier doesn't give.
  const code = name === "NoConnectionError" ? "CONNECTION_REQUIRED" : classifyToolError(err, { tool: "" }).code;
  return [
    name,
    `code=${code}`,
    ...(status !== undefined ? [`status=${status}`] : []),
    ...(reason ? [`reason=${reason}`] : []),
    ...(cause ? [`cause=${cause}`] : []),
    ...(network ? [`network=${network}`] : []),
  ].join(" ");
}

/**
 * A failed tool call for the log: the error's class, our code for it, the HTTP status, the data
 * plane's reason, the class of its cause and the network code. The message stays out: it is the
 * server's own reply. Never throws, whatever was thrown.
 */
export function toolErrorForLog(err: unknown): string {
  try {
    return describeError(err);
  } catch {
    return "unreadable error";
  }
}
