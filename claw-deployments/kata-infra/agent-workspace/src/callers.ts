/**
 * Who may call this server.
 *
 * Each call carries the token the claw runtime signed for one port of one sandbox (X-Sandbox-Token,
 * public apps/xyne-claw/src/service-assertion.ts signSandboxCall), which the sandbox router checks and
 * passes on. It counts once, for the body and the query it was signed with. A sealed call also carries the
 * call the data plane signed (sandbox_calls.rs), which counts once too.
 *
 * They are checked here when the sandbox's template gives the public keys, {"<kid>": "<P-256 public key PEM>"}:
 * WORKSPACE_RUNTIME_PUBLIC_KEYS and WORKSPACE_DATA_PLANE_PUBLIC_KEYS. Without them any call is taken.
 */

import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostname } from "node:os";
import { pipeline } from "node:stream";

/** The controller names a sandbox's pod after the sandbox. */
const SANDBOX = hostname();
const MAX_LIFETIME_SECONDS = 120;
/** The VM's clock may be off, and the router reads a whole body before it passes a call on. */
const CLOCK_SKEW_SECONDS = 120;
/** Of one call. /write receives whole files as base64 JSON. */
export const MAX_BODY_BYTES = 50 * 1024 * 1024;
/** The runtime signs for the path it calls: the router's own for a sealed call. */
const SIGNED_PATH: Record<string, string> = { "/tool": "/sealed/tool", "/file": "/sealed/file" };

type Claims = Record<string, unknown>;

/** The keys in the setting `name`; undefined when it isn't set. One that can't be read stops the start. */
function publicKeys(name: string): Map<string, KeyObject> | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const keys = new Map(Object.entries(JSON.parse(raw) as Record<string, string>).map(([kid, pem]) => [kid, createPublicKey(pem.replace(/\\n/g, "\n"))]));
  if (keys.size === 0 || [...keys.values()].some((key) => key.asymmetricKeyDetails?.namedCurve !== "prime256v1")) throw new Error(`${name} must hold P-256 public keys by id.`);
  return keys;
}

const RUNTIME_KEYS = publicKeys("WORKSPACE_RUNTIME_PUBLIC_KEYS");
const DATA_PLANE_KEYS = publicKeys("WORKSPACE_DATA_PLANE_PUBLIC_KEYS");

const partOf = (part: string): Claims => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Claims;

/** The claims of a JWT one of `keys` signed for this sandbox, that is good now; else undefined. */
function claimsOf(jwt: unknown, keys: Map<string, KeyObject>, typ: string, issuer: string): Claims | undefined {
  try {
    const [head, body, signature, ...more] = String(jwt).split(".") as [string, string, string];
    const { alg, typ: given, kid } = partOf(head);
    const key = keys.get(String(kid));
    if (alg !== "ES256" || given !== typ || !key || more.length > 0) return undefined;
    if (!verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))) return undefined;
    const claims = partOf(body);
    const { iss, aud, sbx, iat, exp } = claims;
    if (iss !== issuer || aud !== "xyne-sandbox-router" || sbx !== SANDBOX || typeof iat !== "number" || typeof exp !== "number") return undefined;
    const now = Date.now() / 1000;
    return exp - iat <= MAX_LIFETIME_SECONDS && iat <= now + CLOCK_SKEW_SECONDS && exp > now - CLOCK_SKEW_SECONDS ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** Calls this sandbox took, until they expire. */
const taken = new Map<string, number>();

/** Whether the call `claims` names wasn't taken before; it is now. */
function takeOnce({ iss, jti, exp }: Claims): boolean {
  if (typeof jti !== "string" || !jti) return false;
  const now = Date.now() / 1000;
  for (const [other, until] of taken) if (until < now) taken.delete(other);
  const id = `${String(iss)} ${jti}`;
  if (taken.has(id)) return false;
  taken.set(id, (exp as number) + CLOCK_SKEW_SECONDS);
  return true;
}

/**
 * Whether the runtime signed this request for `port` of this sandbox, and it wasn't taken before: then the
 * check of its body, once that is read; else undefined.
 */
export function fromRuntime(request: IncomingMessage, port: number): ((body: Buffer) => boolean) | undefined {
  if (!RUNTIME_KEYS) return () => true;
  const claims = claimsOf(request.headers["x-sandbox-token"], RUNTIME_KEYS, "xyne-sandbox+jwt", "xyne-claw");
  if (claims?.["port"] !== port) return undefined;
  // A runtime from before it signed the method and path leaves them out.
  const { htm, htu, htq, jti, bh } = claims;
  const [path, ...query] = request.url!.split("?") as [string, ...string[]];
  if ((htm !== undefined || htu !== undefined) && (htm !== request.method || htu !== (SIGNED_PATH[path] ?? path))) return undefined;
  // One from before a call counted once leaves these out.
  if (jti === undefined && bh === undefined) return () => true;
  if ((htq ?? "") !== query.join("?") || !takeOnce(claims)) return undefined;
  // The runtime signed the body of a sealed call as the router got it, which checked it.
  return path in SIGNED_PATH ? () => true : (body) => createHash("sha256").update(body).digest("base64url") === bh;
}

/** Whether the data plane signed `call` for this sandbox, and it wasn't taken before. */
export function fromDataPlane(call: unknown): boolean {
  if (!DATA_PLANE_KEYS) return true;
  const claims = claimsOf(call, DATA_PLANE_KEYS, "claw-sandbox-call+jwt", "xyne-claw-data-plane");
  return claims !== undefined && takeOnce(claims);
}

/** The whole body, or undefined when it is over MAX_BODY_BYTES. */
async function bodyOf(request: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The browser tools' port: a checked call goes on to the Playwright MCP server, which listens on loopback only. */
export function browserServer(port: number, playwrightPort: number): Server {
  const refuse = (response: ServerResponse, status: number, message: string) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ message }));
  const passOn = async (request: IncomingMessage, response: ServerResponse) => {
    const signed = fromRuntime(request, port);
    if (!signed) {
      request.resume();
      return refuse(response, 401, "Unauthorized");
    }
    const body = await bodyOf(request);
    if (!body) return refuse(response, 413, "Call too large.");
    if (!signed(body)) return refuse(response, 401, "Unauthorized");
    const { "x-sandbox-token": _checked, ...headers } = request.headers;
    const onward = httpRequest({ host: "127.0.0.1", port: playwrightPort, method: request.method, path: request.url, headers: { ...headers, host: `127.0.0.1:${playwrightPort}` }, agent: false });
    onward.on("response", (answer) => {
      response.writeHead(answer.statusCode!, answer.headers);
      response.flushHeaders(); // a stream's first event may come much later
      pipeline(answer, response, () => undefined);
    });
    onward.on("error", () => (response.headersSent ? response.destroy() : response.writeHead(502).end()));
    response.on("close", () => onward.destroy());
    onward.end(body);
  };
  return createServer((request, response) => {
    // the caller left before its body was read
    passOn(request, response).catch(() => response.destroy());
  });
}
