/**
 * Saving the credentials a person types for a connector, without claw-auth seeing them: the
 * browser encrypts the fields to the data plane's intake key and its device signs the box (op
 * "credential", kind `mcp:<serverType>`); the data plane opens it, tries the credentials on the
 * connector and seals them (its plane/connect.rs). claw-auth stores the ciphertext, and only when
 * they worked, so a typo never replaces a working connection.
 */
import { resolveConnectorDefinition } from "../mcp/connector-definitions.js";
import { credentialIntakeKey, connectionActor, DataPlaneError, obtainConnectorCredential, TypedKeyBox } from "./data-plane.js";
import { badRequest, HttpError } from "./http.js";
import { mcpScopeOf, sealedColumns, type McpCredentialColumns, type McpRowRef } from "./mcp-credential-vault.js";
import type { CredentialScope } from "./provider-credential-scope.js";
import { createLogger } from "../logger.js";
import { SPACES_SERVERS } from "./spaces-session-server-types.js";

const log = createLogger("connector-credentials");

const intakeKind = (serverType: string) => `mcp:${serverType}`;

async function scopeOf(ref: McpRowRef): Promise<CredentialScope> {
  return mcpScopeOf(ref);
}

/** What the browser encrypts a connector's fields to, and for (the row's owner, path and kind). */
export async function connectorIntake(ref: McpRowRef, serverType: string): Promise<Record<string, unknown>> {
  const [scope, key] = await Promise.all([scopeOf(ref), refusals(credentialIntakeKey())]);
  return { ...key, org: scope.org, user: scope.user, ...(scope.agent ? { agent: scope.agent } : {}), path: scope.path, kind: intakeKind(serverType) };
}

/**
 * The box in a save's body, undefined when there is none. Readable `credentials`
 * are refused: an app too old to encrypt them must not get used to sending them.
 */
export function connectorBox(body: unknown): TypedKeyBox | undefined {
  const { credentials, box } = (body ?? {}) as { credentials?: unknown; box?: unknown };
  if (credentials && typeof credentials === "object" && Object.keys(credentials).length > 0) {
    throw badRequest("Credentials are encrypted in the browser; update the app and try again.");
  }
  if (box === undefined) return undefined;
  const parsed = TypedKeyBox.safeParse(box);
  if (!parsed.success) throw badRequest("box must be { keyId, epk, sealed, deviceSignature }");
  return parsed.data;
}

/** A connection asked for without a browser's signature: an app that can't sign, or a page from before it did. */
export const notSigned = () => new HttpError(409, "Connect from Xyne Spaces in your browser. If you're there already, reload the page and try again.");

/** Have the data plane try and seal a connector's typed credentials: the row's columns. Throws HttpError with what to tell the person. */
export async function sealTypedConnector(input: {
  /** The person saving, whose device signed the box. */
  actorUserId: string;
  ref: McpRowRef;
  server: { type: string; name: string };
  box: TypedKeyBox | undefined;
}): Promise<McpCredentialColumns> {
  const { server, box } = input;
  if (SPACES_SERVERS.has(server.type)) throw badRequest(`${server.name} is always connected.`);
  const scope = await scopeOf(input.ref);
  const definition = await resolveConnectorDefinition(server.type, scope.org);
  if (!definition) throw badRequest(`Unknown server type: ${server.type}`);
  const required = definition.credentialFields.filter((f) => !f.optional).map((f) => f.name);
  if (required.length > 0 && !box) throw badRequest(`${server.type} requires '${required[0]}'`);
  // The browser signs a box also when there is nothing to type.
  if (!box) throw notSigned();
  const { name, params } = definition.healthCheck;
  const sealed = obtainConnectorCredential(await connectionActor(input.actorUserId), scope, {
    serverType: server.type,
    httpTemplate: definition.httpTemplate,
    box,
    required,
    check: required.length === 0 ? undefined : { name, params },
  }).catch((err: unknown) => {
    // 422: the connector didn't take them; the data plane sealed nothing.
    if (err instanceof DataPlaneError && err.status === 422) throw badRequest(`Couldn't connect ${server.name}: ${err.reason}. Nothing was saved.`);
    throw err;
  });
  return sealedColumns(await refusals(sealed));
}

/** A data plane refusal (4xx) with its reason, which the browser may act on; anything else is a 502. */
async function refusals<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (!(err instanceof DataPlaneError)) throw err;
    if (err.status < 500) throw new HttpError(err.status, err.reason ?? "refused");
    log.error(`[connector-credentials] ${err.message}`);
    throw new HttpError(502, "Credentials can't be saved right now. Try again.");
  }
}
