/**
 * Client for xyne-claw-encryption: seal and open data for the current run.
 *
 * The scope of every item is the run's own (org, user, agent, conversation from the
 * scope token claw-auth issued, run-encryption-scope.ts) plus a path naming what it is.
 * The runtime holds no key; each call carries this pod's service assertion and the run's
 * scope token, and the service checks both before it touches anything.
 *
 * Large payloads are split into chunks, each sealed under `<path>/<i>-of-<n>`: a chunk
 * can't be moved, reordered or dropped without failing to open.
 */

import { z } from "zod";
import { SERVER } from "./config.js";
import { currentRunSessionId } from "./run-context.js";
import { runScopeFor } from "./run-encryption-scope.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { internalFetch } from "./safe-fetch.js";

const SCOPE_TOKEN_HEADER = "x-claw-scope-token";
const TRANSFER_TOKEN_HEADER = "x-claw-transfer-token";
const CHUNK_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const MAX_BATCH_ITEMS = 200;
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
/** Separates a record's chunk ciphertexts on its single line (base64url never contains a space). */
const CHUNK_SEPARATOR = " ";

class EncryptionUnavailableError extends Error {}

/** The blob doesn't open in this run's scope: sealed by another user's / conversation's run, or damaged. */
export class SealedForOtherScopeError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(`${path} can't be opened in this run (${reason})`);
  }
}

const ErrorReply = z.object({ error: z.string().optional().catch(undefined) }).catch({});
/** One item of an encrypt, decrypt or reseal reply: its output, or why it failed. */
const ItemReply = z.object({ ciphertext: z.string().optional(), data: z.string().optional(), error: z.string().optional() });
const ItemsReply = z.object({ items: z.array(ItemReply) });

interface ItemScope {
  org: string;
  user: string;
  agent?: string;
  conversation?: string;
  path: string;
}

function runContext(sessionId: string | undefined): { token: string; scope: (path: string) => ItemScope } {
  const id = sessionId ?? currentRunSessionId();
  const run = id ? runScopeFor(id) : undefined;
  if (!run) throw new EncryptionUnavailableError("this run has no encryption scope");
  const { org, sub, agt, conv } = run.claims;
  return {
    token: run.token,
    scope: (path) => ({ org, user: sub, ...(agt ? { agent: agt } : {}), ...(conv ? { conversation: conv } : {}), path }),
  };
}

/** A fork: sent to the data plane, which checks the user's device asked for it and has the
 *  vault re-seal it (the vault re-seals for the data plane only). */
const SESSION_FORK = "sessions/fork";
const MAX_FORK_REFS = 500;

/** POST to the service with the run's token; returns the status and the reply (null when not JSON). */
async function post(op: string, tokenHeader: Record<string, string>, body: unknown): Promise<{ status: number; ok: boolean; reply: unknown }> {
  const [base, aud] = op === SESSION_FORK ? [SERVER.dataPlaneUrl, "xyne-claw-data-plane" as const] : [SERVER.encryptionUrl, "xyne-claw-encryption" as const];
  const url = `${base}/v1/${op}`;
  try {
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("POST", url, { aud }), ...tokenHeader },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: res.status, ok: res.ok, reply: await res.json().catch(() => null) };
  } catch (err) {
    throw new EncryptionUnavailableError(`encryption service unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const failed = (op: string, status: number, reply: unknown) => {
  const error = ErrorReply.parse(reply).error;
  return new EncryptionUnavailableError(`encryption service ${op} failed (${status}${error ? `: ${error}` : ""})`);
};

type Op = "encrypt" | "decrypt" | typeof SESSION_FORK;

/** One batched call: a reply item per item sent, in order. `extra`: more body fields. */
async function call(op: Op, token: string, items: unknown[], extra: Record<string, unknown> = {}): Promise<Array<z.infer<typeof ItemReply>>> {
  const { status, ok, reply } = await post(op, { [op === SESSION_FORK ? TRANSFER_TOKEN_HEADER : SCOPE_TOKEN_HEADER]: token }, { items, ...extra });
  const parsed = ItemsReply.safeParse(reply);
  if (!ok || !parsed.success || parsed.data.items.length !== items.length) throw failed(op, status, reply);
  return parsed.data.items;
}

export const chunkPath = (path: string, i: number, n: number) => `${path}/${i + 1}-of-${n}`;

/** Items in batches within the service's per-call limits. */
function batches<T extends { size: number }>(items: T[]): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    if (current.length > 0 && (current.length >= MAX_BATCH_ITEMS || bytes + item.size > MAX_BATCH_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += item.size;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** Each item's output (`key` of its reply) by owner, or SealedForOtherScopeError naming the owner's path. */
async function batched<I>(
  op: Op,
  token: string,
  key: "ciphertext" | "data",
  items: Array<{ owner: number; size: number; path: string; item: I }>,
  owners: number,
  extra?: Record<string, unknown>,
): Promise<string[][]> {
  const out: string[][] = Array.from({ length: owners }, () => []);
  for (const batch of batches(items)) {
    const replies = await call(op, token, batch.map((b) => b.item), extra);
    batch.forEach((b, i) => {
      const value = replies[i]![key];
      if (typeof value !== "string") throw new SealedForOtherScopeError(b.path, replies[i]!.error ?? "unknown");
      out[b.owner]!.push(value);
    });
  }
  return out;
}

/**
 * Seal many records for the current run (or `sessionId`) in as few calls as the batch
 * limits allow. Each result is the record's chunk ciphertexts, space-separated.
 */
export async function sealRecords(records: Array<{ path: string; data: Buffer | string }>, sessionId?: string): Promise<string[]> {
  if (records.length === 0) return [];
  const { token, scope } = runContext(sessionId);
  const items = records.flatMap((record, owner) => {
    const bytes = typeof record.data === "string" ? Buffer.from(record.data, "utf8") : record.data;
    const n = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
    return Array.from({ length: n }, (_, i) => {
      const chunk = bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
      return { owner, size: chunk.length, path: record.path, item: { scope: scope(chunkPath(record.path, i, n)), data: chunk.toString("base64") } };
    });
  });
  return (await batched("encrypt", token, "ciphertext", items, records.length)).map((p) => p.join(CHUNK_SEPARATOR));
}

/** Open records sealRecords produced, for a run in the same scope. Throws if any does not open. */
export async function openRecords(records: Array<{ path: string; sealed: string }>, sessionId?: string): Promise<Buffer[]> {
  if (records.length === 0) return [];
  const { token, scope } = runContext(sessionId);
  const items = records.flatMap((record, owner) => {
    const chunks = record.sealed.split(CHUNK_SEPARATOR).filter(Boolean);
    return chunks.map((ciphertext, i) => ({ owner, size: ciphertext.length, path: record.path, item: { scope: scope(chunkPath(record.path, i, chunks.length)), ciphertext } }));
  });
  return (await batched("decrypt", token, "data", items, records.length)).map((p) => Buffer.concat(p.map((d) => Buffer.from(d, "base64"))));
}

/**
 * Re-seal chunk ciphertexts for another conversation of the same user and agent under a
 * claw-auth transfer token (a forked session), as the user's device asked (`deviceSignature`,
 * checked by the data plane). Paths are the chunks' own; the plaintext stays in the
 * encryption service. Throws if any chunk does not move.
 */
export async function resealChunks(transferToken: string, deviceSignature: string, chunks: Array<{ path: string; ciphertext: string }>): Promise<string[]> {
  const items = chunks.map((c, owner) => ({ owner, size: c.ciphertext.length, path: c.path, item: c }));
  return (await batched(SESSION_FORK, transferToken, "ciphertext", items, chunks.length, { deviceSignature })).map((p) => p[0]!);
}

const ForkReply = z.object({ copied: z.array(z.string()), missing: z.array(z.string()), failed: z.array(z.string()) });

/**
 * The second half of a fork: copy the references a forked transcript points at, and the
 * source's saved results with their names, for the target conversation (the data plane
 * re-seals them under the same ids). Throws if the data plane refuses or any doesn't move.
 */
export async function forkRefs(transferToken: string, deviceSignature: string, refs: string[]): Promise<{ copied: number; missing: number }> {
  const out = { copied: 0, missing: 0 };
  let i = 0;
  do {
    const batch = refs.slice(i, i + MAX_FORK_REFS);
    const { status, ok, reply } = await post(SESSION_FORK, { [TRANSFER_TOKEN_HEADER]: transferToken }, { refs: batch, ...(i === 0 ? { files: true } : {}), deviceSignature });
    const parsed = ForkReply.safeParse(reply);
    if (!ok || !parsed.success) throw failed("fork", status, reply);
    if (parsed.data.failed.length > 0) throw new EncryptionUnavailableError(`${parsed.data.failed.length} references could not be re-sealed`);
    out.copied += parsed.data.copied.length;
    out.missing += parsed.data.missing.length;
    i += MAX_FORK_REFS;
  } while (i < refs.length);
  return out;
}
