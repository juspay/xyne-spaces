/**
 * Files the data plane keeps encrypted (its plane/file_store.rs): claw-auth hands a file over, keeps
 * its id and relays what a browser opens, encrypted to that browser. It has no way to read one back.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { call, DataPlaneError, ErrorReply, slowReplies } from "./data-plane.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, mintEncryptionScopeToken } from "./encryption-scope-token.js";
import { errMsg } from "./errors.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import type { TransitKey } from "./transit.js";

/** On a store what the file is, on an open what the browser needs to read it. */
export const FILE_HEADER = "x-claw-file";
export const FileId = z.string().regex(/^f_[0-9a-f]{32}$/);
/** The data plane gives an upload 10 minutes (STORE_LIMIT); an answer takes as long as its reader. */
const STORE_TIMEOUT_MS = 10 * 60_000;

/** The person a file belongs to, or who asks, with the conversation for a chat's file. */
export type FileOwner = { orgId: string; userId: string; conversationId?: string | undefined };
export type NewFile = { kind: "chat"; mimeType: string; name?: string | undefined } | { kind: "app"; app: string; mimeType: string };

const Stored = z.object({ id: FileId, size: z.number(), endsAt: z.number().nullable(), hash: z.string().optional() });
export type StoredFile = z.infer<typeof Stored>;
/** An app's file: `hash` is the same for the same content, within one app. */
const StoredForApp = Stored.extend({ hash: z.string() });
export type AppFile = z.infer<typeof StoredForApp>;
const Done = z.object({});

const scoped = (owner: FileOwner, ops: Array<"encrypt" | "decrypt">) => ({
  [ENCRYPTION_SCOPE_TOKEN_HEADER]: mintEncryptionScopeToken({ sessionId: `files-${randomUUID()}`, orgId: owner.orgId, userId: owner.userId, conversationId: owner.conversationId, ops, ttlSeconds: 900 }),
});

async function send(path: string, headers: Record<string, string>, body: Buffer | string, opts: { stream?: true; timeoutMs?: number; signal?: AbortSignal | undefined }): Promise<Response> {
  if (!CONFIG.clawDataPlaneUrl) throw new DataPlaneError(503, "CLAW_DATA_PLANE_URL not configured");
  const { signal, ...rest } = opts;
  const init = { method: "POST", headers: { ...serviceAuthHeaders("xyne-claw-data-plane", "POST", path), ...headers }, body, dispatcher: slowReplies(), ...(signal ? { signal } : {}) };
  const res = await internalFetch(`${CONFIG.clawDataPlaneUrl}${path}`, init as unknown as RequestInit, rest).catch((err: unknown) => {
    throw new DataPlaneError(503, `data plane unreachable: ${errMsg(err)}`);
  });
  if (res.ok) return res;
  const reason = ErrorReply.safeParse(await res.json().catch(() => ({}))).data?.error;
  throw new DataPlaneError(res.status, `data plane ${path} ${res.status}: ${reason ?? "unknown"}`, reason);
}

/** Store `data` as `owner`'s; a chat's file for the conversation `owner` names, an app's for none. */
export async function storeFile(owner: FileOwner, file: Extract<NewFile, { kind: "app" }>, data: Buffer): Promise<AppFile>;
export async function storeFile(owner: FileOwner, file: NewFile, data: Buffer): Promise<StoredFile>;
export async function storeFile(owner: FileOwner, file: NewFile, data: Buffer): Promise<StoredFile> {
  const about = Buffer.from(JSON.stringify(file), "utf8").toString("base64url");
  const res = await send("/v1/files/store", { "content-type": "application/octet-stream", [FILE_HEADER]: about, ...scoped(owner, ["encrypt"]) }, data, { timeoutMs: STORE_TIMEOUT_MS });
  const parsed = (file.kind === "app" ? StoredForApp : Stored).safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new DataPlaneError(502, "data plane: bad /v1/files/store reply");
  return parsed.data;
}

/** `owner`'s chat file `id` as a file of their app `app`, which stays when the chat goes. */
export function copyFileToApp(owner: Omit<FileOwner, "conversationId">, id: string, app: string): Promise<AppFile> {
  return call("/v1/files/copy", { id, app }, StoredForApp, scoped(owner, ["encrypt", "decrypt"]), STORE_TIMEOUT_MS);
}

/** File `id` for the browser that signed, encrypted to its key. `shared`: `reader` opens someone else's, in `workspace` if it is shared with one. */
export function openStoredFile(
  reader: Omit<FileOwner, "conversationId">,
  open: { id: string; key: TransitKey; deviceSignature: string; shared?: { workspace?: string } | undefined },
  signal?: AbortSignal,
): Promise<Response> {
  return send("/v1/files/open-for", { "content-type": "application/json", ...scoped(reader, ["decrypt"]) }, JSON.stringify(open), { stream: true, signal });
}

/** Let others open `id`, as its owner's browser signed it. */
export async function shareFile(owner: FileOwner, share: { id: string; workspace?: string | undefined; until?: number | undefined; deviceSignature: string }): Promise<void> {
  await call("/v1/files/share", share, Done, scoped(owner, ["encrypt"]));
}

/** None of `owner`'s files in the app or conversation is shared any more. */
export async function unshareFiles(owner: FileOwner, where: { app: string } | { conversation: string }): Promise<void> {
  await call("/v1/files/unshare", where, Done, scoped(owner, ["encrypt"]));
}

/** Delete `owner`'s files in `conversation`: at once with their signature, else after 30 days. */
export async function deleteConversationFiles(owner: FileOwner, conversation: string, deviceSignature?: string): Promise<void> {
  await call("/v1/files/delete", { conversation, ...(deviceSignature ? { deviceSignature } : {}) }, Done, scoped(owner, ["encrypt"]), 60_000);
}
