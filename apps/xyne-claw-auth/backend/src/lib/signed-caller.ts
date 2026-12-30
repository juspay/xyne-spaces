import type { Request } from "express";
import { SPACES_HOST_TOKEN_HEADER } from "xyne-claw-shared/mcp/protocol";
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion, type CallerService } from "./service-assertion.js";
import { DELEGATION_HEADER, DELEGATION_TYP, EVENT_HEADER, isSpacesEvent, SESSION_TYP, signedBySpaces } from "./spaces-delegation.js";
import { verifySpacesHostToken } from "./spaces-request-auth.js";
import { clawSessionToken } from "./spaces-session.js";

/**
 * Who a request's signed headers say sent it, read before its body and before any route. It decides
 * only which counter the request goes to and how large its body may be: a signature may have run out
 * or been used, and each route still signs the caller in.
 */
export interface SignedCaller {
  /** The service that signed this call. "mcp": the MCP service's host relay. */
  service?: CallerService | "mcp";
  /** An event Spaces signed. */
  event?: boolean;
  /** The Spaces session or person the call is for. */
  person?: string;
}

const callers = new WeakMap<Request, SignedCaller>();

/** What readSignedCaller found; undefined when nothing on the request is signed. */
export function signedCaller(req: Request): SignedCaller | undefined {
  return callers.get(req);
}

function callingService(req: Request): SignedCaller["service"] {
  const raw = req.headers[SERVICE_ASSERTION_HEADER];
  if (raw) {
    const url = req.originalUrl || req.url || "";
    const at = url.indexOf("?");
    const [path, query] = at === -1 ? [url, ""] : [url.slice(0, at), url.slice(at + 1)];
    const found = verifyServiceAssertion(raw, { allow: ["xyne-claw", "xyne-claw-data-plane", "xyne-spaces"], method: req.method, path, query });
    if (typeof found !== "string") return found.iss;
  }
  return verifySpacesHostToken(req.headers[SPACES_HOST_TOKEN_HEADER], "attachments-ingest") ? "mcp" : undefined;
}

async function namedPerson(req: Request): Promise<string | undefined> {
  const session = await signedBySpaces(clawSessionToken(req), SESSION_TYP);
  if (typeof session?.["sid"] === "string") return `session:${session["sid"]}`;
  const delegation = await signedBySpaces(req.headers[DELEGATION_HEADER], DELEGATION_TYP);
  return delegation?.sub ? `person:${delegation.sub}` : undefined;
}

export async function readSignedCaller(req: Request): Promise<SignedCaller | undefined> {
  const service = callingService(req);
  const event = await isSpacesEvent(req.headers[EVENT_HEADER]);
  const person = await namedPerson(req);
  if (!service && !event && !person) return undefined;
  const caller = { ...(service ? { service } : {}), ...(event ? { event } : {}), ...(person ? { person } : {}) };
  callers.set(req, caller);
  return caller;
}
