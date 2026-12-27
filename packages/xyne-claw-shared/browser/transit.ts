/**
 * Transit (xyne-claw-encryption docs/transit-keys.md), the browser's side, shared by the Claw
 * frontend and the dashboard's Ask AI. Browser-only (works in a Web Worker); compiled by each app.
 *
 * A non-extractable P-256 key pair kept in IndexedDB, shared by this profile's tabs. Its public
 * half goes with each chat request (`x-claw-transit-key`); with transit on, the reply comes back
 * encrypted to it:
 *
 *   stream   `ENC:s1|<run>|<step>.<seq>|…` deltas under the run's key, which the data plane
 *            wrapped for this key (GET /chat/stream-keys/:runId).
 *   history  answers and tool cards hold `⟦ref:r_…⟧` markers, opened for this key with
 *            POST /chat/:convId/open, signed by the user's device (device.ts).
 *   texts    stored agent texts (`⟦text:t_…⟧`: prompts, skills, instructions), opened for this
 *            key with POST /texts/open (openTexts), signed the same way.
 *
 * with `iv || ct || tag`. Anything not encrypted passes through unchanged.
 */
import { sanitizeCitations } from "../src/citation-sanitizer";
import { collectRefMarkers, collectTextMarkers, fillRefMarkers, fillSealedJson, TWIN_TEXTS_CONVERSATION } from "../src/text-refs";
import { textPlaces, type StoredTexts } from "../src/stored-texts";
import { AskIntake, askSignature, clawOrg, forgetClawOrg, openSignature, sealAsk, textOpenSignature, type AskTask } from "./device";
import { z } from "zod";
import { b64url, BytesSchema, CryptoKeySchema, fetchData, HttpError, keySlot, randomB64url, unb64url } from "./util";
import { aesOpen, openingKey } from "./sealed-box";

/** The tag on a streamed delta sealed under its run's key: `ENC:s1|<run>|<step>.<seq>|<body>`. */
const SEALED_DELTA = "ENC:s1";
/** HKDF info, and the start of the AAD, for a run key locked to this browser (src/plane/transit.rs STREAM_INFO). */
const STREAM_INFO = "claw-stream/v1";
/** The same for history opened for this browser (src/plane/transit.rs OPEN_INFO). */
const OPEN_INFO = "claw-open/v1";
// only 500 requests can be opened at a time (Ref request )
const OPEN_BATCH = 500;
const dec = new TextDecoder();

/** This profile's transit key as kept in IndexedDB; `point` is the uncompressed public point. */
const BrowserKey = z.object({ id: z.string(), privateKey: CryptoKeySchema, point: BytesSchema });
type BrowserKey = z.infer<typeof BrowserKey>;
const StreamKeys = z.object({ streamKeys: z.array(z.object({ keyId: z.string(), epk: z.string(), box: z.string() })) });
/** History for this key: each reference's text sealed to it (`items` empty when none was found). */
const Opened = z.object({ epk: z.string(), items: z.record(z.string(), z.string()) }).partial();
const OpenedTitles = z.object({ chats: z.array(Opened) });
/** Texts for this key: `items` by `t_…@n`, and the active version of each `t_…` asked for. */
const OpenedTexts = z.object({ epk: z.string(), items: z.record(z.string(), z.string()), active: z.record(z.string(), z.number()) }).partial();
/** A streamed `ENC:s1|<run>|<step>.<seq>|<body>` delta, split. */
const SealedDelta = z
  .string()
  .transform((s) => s.split("|"))
  .pipe(z.tuple([z.literal(SEALED_DELTA), z.string().min(1), z.string().min(1), z.string().min(1)]));

/** A tool card, as the citation check reads it. */
export const ToolCard = z.looseObject({ result: z.unknown().optional() });
/** A transit run's citation tokens (`citationTokens`), for checking its opened answer. */
export const CitationTokens = z.array(z.string());
/** A transit run's final answer: its text and the run's citation tokens. */
export const TransitAnswer = z.looseObject({ content: z.string(), citationTokens: CitationTokens });
/** A `/live` `delta` event: the run's chunks, `ENC:s1` ones sealed under the run's key. */
export const LiveDeltaChunks = z.object({
  chunks: z.array(z.looseObject({ type: z.string().optional(), partId: z.string().optional(), delta: z.string().optional() })),
});
/** One stored message, as transit opens and checks it. */
export const TransitMessage = z.looseObject({ id: z.string(), role: z.string(), content: z.string() });
/** A conversation's message history, as transit opens and checks it. */
export const TransitHistory = z.looseObject({
  data: z.array(TransitMessage),
  invocationsByMsgId: z.record(z.string(), z.array(ToolCard)).optional(),
  citationTokensByMsgId: z.record(z.string(), CitationTokens).optional(),
});

const slot = keySlot("xyne-claw-transit", BrowserKey);
let keyPromise: Promise<BrowserKey | null> | undefined;

async function newKey(): Promise<BrowserKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { id: randomB64url(12), privateKey: pair.privateKey, point };
}

/** This profile's key: from IndexedDB, else made and kept there; one per page when IndexedDB is unavailable. */
function browserKey(): Promise<BrowserKey | null> {
  keyPromise ??= (async () => {
    if (!globalThis.crypto?.subtle) return null;
    try {
      const kept = await slot.get();
      if (kept) return kept;
      const key = await newKey();
      await slot.put(key);
      return key;
    } catch {
      return newKey().catch(() => null);
    }
  })();
  return keyPromise;
}

const publicKey = (key: BrowserKey) => `${key.id}.${b64url(key.point)}`;

/** The header that asks for a transit run; empty when this browser can't decrypt. */
export async function transitHeaders(): Promise<Record<string, string>> {
  const key = await browserKey();
  return key ? { "x-claw-transit-key": publicKey(key) } : {};
}

/** A run key the data plane locked to `key`: ECDH with its one-time key → HKDF → AES-GCM open. */
async function unlockRunKey(key: BrowserKey, locked: { epk: string; box: string }, runId: string): Promise<CryptoKey> {
  const unlocking = await openingKey(key.privateKey, key.point, unb64url(locked.epk), STREAM_INFO);
  const raw = await aesOpen(unlocking, `${STREAM_INFO}|${runId}`, unb64url(locked.box)); // fails if it's another run's copy
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]); // decrypt-only, can't be read out
}

/** Adds the texts of an open's answer to `texts`, by reference id. */
async function unlockTexts(key: BrowserKey, out: z.output<typeof Opened>, texts: Map<string, string>): Promise<void> {
  if (!out.epk || !out.items) return;
  const aes = await openingKey(key.privateKey, key.point, unb64url(out.epk), OPEN_INFO);
  for (const [id, sealed] of Object.entries(out.items)) {
    texts.set(id, dec.decode(await aesOpen(aes, `${OPEN_INFO}|${id}`, unb64url(sealed))));
  }
}

/** One chat's transit reader: decrypts streamed deltas and opens markers. Run keys are fetched once per run. */
export class TransitReader {
  private runKeys = new Map<string, Promise<CryptoKey>>();
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(baseUrl: string, headers: Record<string, string>) {
    this.baseUrl = baseUrl;
    this.headers = headers;
  }

  /** The AES key that decrypts run `runId`'s stream: fetched and unlocked once, then reused. */
  private runKey(runId: string): Promise<CryptoKey> {
    let p = this.runKeys.get(runId);
    if (!p) {
      p = this.fetchRunKey(runId);
      p.catch(() => this.runKeys.delete(runId)); // a failure isn't kept: the next piece retries
      this.runKeys.set(runId, p);
    }
    return p;
  }

  /** Ask for the run's locked copies, take the one locked to this browser, and unlock it. */
  private async fetchRunKey(runId: string): Promise<CryptoKey> {
    const key = await browserKey(); // this browser's transit key (its private half stays here)
    if (!key) throw new Error("no transit key in this browser");
    const { streamKeys } = await fetchData(`${this.baseUrl}/stream-keys/${encodeURIComponent(runId)}`, StreamKeys, undefined, this.headers);
    const mine = streamKeys.find((w) => w.keyId === key.id);
    if (!mine) throw new Error("this browser's key is not on the run");
    return unlockRunKey(key, mine, runId);
  }

  /** A streamed delta's text: decrypted when it is `ENC:s1`, else as it came. */
  async text(delta: string, partId: string | undefined, kind: "text" | "reasoning"): Promise<string> {
    if (!delta.startsWith(`${SEALED_DELTA}|`)) return delta;
    const sealed = SealedDelta.safeParse(delta).data;
    if (!sealed || !partId) throw new Error("malformed transit delta");
    const [, runId, at, body] = sealed;
    const aes = await this.runKey(runId);
    return dec.decode(await aesOpen(aes, `${runId}|${partId}|${kind}|${at}`, unb64url(body)));
  }

  /**
   * `value` with its markers opened (conversation `convId`), and each `{ sealedJson: "⟦ref⟧" }`
   * replaced by its opened JSON; a marker that can't be opened stays, plain text passes through.
   * `card`: they are an approval card's, which may be posted in another conversation than `convId`.
   */
  async openMarkers<T>(convId: string, value: T, again = true, card = false): Promise<T> {
    const ids = collectRefMarkers(value);
    const key = ids.length > 0 ? await browserKey() : null;
    if (!key) return value;
    const texts = new Map<string, string>();
    for (let i = 0; i < ids.length; i += OPEN_BATCH) {
      const refs = ids.slice(i, i + OPEN_BATCH);
      const deviceSignature = await openSignature(convId, publicKey(key), refs);
      const out = await fetchData(
        `${this.baseUrl}/${encodeURIComponent(convId)}/open`,
        Opened,
        { refs, key: { id: key.id, publicKey: b64url(key.point) }, deviceSignature, ...(card ? { card } : {}) },
        this.headers,
      );
      await unlockTexts(key, out, texts);
    }
    const opened = fillRefMarkers(fillSealedJson(value, texts), texts) as T;
    // An opened sealed JSON (a card's citations) can hold markers of its own: one more pass for those.
    const asked = new Set(ids);
    return again && collectRefMarkers(opened).some((id) => !asked.has(id)) ? this.openMarkers(convId, opened, false, card) : opened;
  }
}

/**
 * The signed-in person's Digital Twin rows (proposed memories, pipeline events) opened for this
 * browser, through `{apiBase}/digital-twin`; as they came when it can't open them.
 */
export const openTwinTexts = <T>(apiBase: string, value: T, headers: Record<string, string> = {}): Promise<T> =>
  new TransitReader(`${apiBase}/digital-twin`, headers).openMarkers(TWIN_TEXTS_CONVERSATION, value).catch(() => value);

/** A chat list's row, as claw-auth lists it: its title is text or one marker (the made title, else the first message). */
export interface ListedChat {
  conversationId: string;
  title: string;
  /** First is the agent the title was sealed for. */
  agentSlugs: string[];
}
/** The most chats one request may name (routes/agent-chat.ts conversations/open). */
const TITLE_BATCH = 100;
/** As long as claw-auth's own title from a first message. */
const TITLE_CHARS = 80;
/** Titles opened since the page loaded, by reference id; and the ones being opened now. */
const titles = new Map<string, string>();
const opening = new Set<string>();
const titleRef = (title: string): string | undefined => /^⟦ref:(r_[0-9a-f]{24})⟧$/.exec(title)?.[1];

/** The first text of a chat started by a Spaces message: it names the message, not what it says. */
const MESSAGE_TASK = /^Reply to message \S+ in this conversation\.$/;

/** A listed chat's title as text; "" while it is a marker `openChatTitles` hasn't opened. */
export function chatTitleText(title: string): string {
  const ref = titleRef(title);
  const text = ref ? (titles.get(ref) ?? "").trim().slice(0, TITLE_CHARS) : title;
  return MESSAGE_TASK.test(text) ? "Conversation in Spaces" : text;
}

/**
 * Opens the listed chats' titles that are markers, in one request (`baseUrl`: claw-auth's
 * agent-chat routes), for `chatTitleText`. True when it opened any.
 */
export async function openChatTitles(baseUrl: string, listed: readonly ListedChat[]): Promise<boolean> {
  const chats = listed.flatMap((c) => {
    const ref = titleRef(c.title);
    return ref && c.agentSlugs[0] && !titles.has(ref) && !opening.has(ref) ? [{ agentSlug: c.agentSlugs[0], conversationId: c.conversationId, ref }] : [];
  });
  if (chats.length === 0) return false;
  // Before the first await: another view of the same list doesn't ask again.
  for (const c of chats) opening.add(c.ref);
  try {
    const key = await browserKey();
    if (!key) return false;
    for (let i = 0; i < chats.length; i += TITLE_BATCH) {
      const signed = await Promise.all(
        chats.slice(i, i + TITLE_BATCH).map(async (c) => ({ ...c, deviceSignature: await openSignature(c.conversationId, publicKey(key), [c.ref]) })),
      );
      const out = await fetchData(`${baseUrl}/conversations/open`, OpenedTitles, { key: { id: key.id, publicKey: b64url(key.point) }, chats: signed });
      for (const opened of out.chats) await unlockTexts(key, opened, titles);
    }
  } finally {
    for (const c of chats) opening.delete(c.ref);
  }
  return chats.some((c) => titles.has(c.ref));
}

/**
 * A listed run or conversation: the pair its run text opens under. A row's `open` (claw-auth's
 * open scope: a delegated run's parent's pair) wins over its own fields.
 */
export type RunTextRow = { agentSlug?: string | null; conversationId?: string | null; open?: { agentSlug: string; conversationId: string | null } | null };

/**
 * `rows` with their run text opened: one openMarkers call per (agentSlug, conversationId) pair,
 * against `{apiBase}/agent-chat/:slug/chat/:convId/open`. A row with no conversation, or whose
 * pair this browser can't open, comes back as it came.
 */
export async function openRows<R extends RunTextRow>(apiBase: string, rows: readonly R[], headers: Record<string, string> = {}): Promise<R[]> {
  const pairs = new Map<string, { slug: string; conv: string; at: number[] }>();
  rows.forEach((r, i) => {
    const { agentSlug: slug, conversationId: conv } = r.open ?? r;
    if (!slug || !conv) return;
    const k = `${slug}\n${conv}`;
    const p = pairs.get(k) ?? { slug, conv, at: [] };
    p.at.push(i);
    pairs.set(k, p);
  });
  const out = [...rows];
  await Promise.all(
    [...pairs.values()].map(async ({ slug, conv, at }) => {
      const reader = new TransitReader(`${apiBase}/agent-chat/${encodeURIComponent(slug)}/chat`, headers);
      const opened = await reader.openMarkers(conv, at.map((i) => rows[i]!)).catch(() => null);
      opened?.forEach((r, j) => (out[at[j]!] = r));
    }),
  );
  return out;
}

/**
 * Stored texts (`t_…` active, `t_…@n` one version) opened for this browser through claw-auth's
 * POST {baseUrl}/texts/open, keyed by the id asked for and by `t_…@n`. One the data plane refused
 * is missing; empty when this browser can't decrypt.
 */
export async function openTexts(baseUrl: string, headers: Record<string, string>, ids: readonly string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const key = ids.length > 0 ? await browserKey() : null;
  if (!key) return texts;
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += OPEN_BATCH) {
    const batch = unique.slice(i, i + OPEN_BATCH);
    const open = async () => {
      const deviceSignature = await textOpenSignature(await clawOrg(baseUrl, headers), publicKey(key), batch);
      return fetchData(`${baseUrl}/texts/open`, OpenedTexts, { texts: batch, key: { id: key.id, publicKey: b64url(key.point) }, deviceSignature }, headers);
    };
    const out = await open().catch((err: unknown) => {
      if (!(err instanceof HttpError && err.reason === "signature-wrong-org")) throw err;
      forgetClawOrg();
      return open();
    });
    // The AAD binds each box to its `t_…@n`, so claw-auth can't hand one text's box in as another's.
    await unlockTexts(key, out, texts);
    for (const id of batch) {
      const v = out.active?.[id];
      const text = v === undefined ? undefined : texts.get(`${id}@${v}`);
      if (text !== undefined) texts.set(id, text);
    }
  }
  return texts;
}

/**
 * `value`, a reply holding `kind`, with its stored texts opened (openTexts) in the fields that hold
 * them (src/stored-texts.ts). A marker that can't be opened stays, and so does one in any other field.
 */
export async function openTextMarkers<T>(baseUrl: string, headers: Record<string, string>, value: T, kind: StoredTexts): Promise<T> {
  if (textPlaces(value, kind).length === 0) return value;
  const out = structuredClone(value);
  const places = textPlaces(out, kind);
  const keys = places.map(({ marker }) => collectTextMarkers(marker)[0]!);
  const texts = await openTexts(baseUrl, headers, keys);
  places.forEach(({ set }, i) => {
    const text = texts.get(keys[i]!);
    if (text !== undefined) set(text);
  });
  return out;
}

/**
 * One small model task (`AskTask`): its fields sealed here for the data plane and signed by this
 * device, relayed by claw-auth, and the result opened with this browser's key. `api` calls
 * claw-auth's routes under /ask and gives their `data`, or throws the app's own error; `signed`
 * runs the signature, approving this browser first where the app does that.
 */
export async function askClaw(ask: {
  task: AskTask;
  input: Record<string, unknown>;
  api: (path: string, body?: Record<string, unknown>) => Promise<unknown>;
  signed: (sign: () => Promise<string>) => Promise<string>;
}): Promise<unknown> {
  const { task, api } = ask;
  const key = await browserKey();
  if (!key) throw new Error("This browser can't encrypt what you send. Use Chrome, Safari or Edge.");
  const transitKey = publicKey(key);
  const intake = AskIntake.parse(await api("/ask/intake"));
  const { box: input, hash } = await sealAsk(intake, task, ask.input);
  const deviceSignature = await ask.signed(() => askSignature({ task, org: intake.org, input: hash, intakeKey: intake.publicKey, transitKey }));
  const answer = Opened.parse(await api("/ask", { task, input, key: { id: key.id, publicKey: b64url(key.point) }, deviceSignature }));
  // Read under this ask's own hash: the AAD binds the box to it, so another ask's answer doesn't open.
  const result = new Map<string, string>();
  await unlockTexts(key, answer, result);
  const json = result.get(`ask/${hash}`);
  if (json === undefined) throw new Error("The answer is not for this request.");
  return JSON.parse(json) as unknown;
}

/** The run's citation check, as the runtime does it on plain text. */
export function checkCitations(answer: string, toolInvocations: Array<{ result?: unknown }> | undefined, citationTokens: readonly string[] | undefined): string {
  return citationTokens ? sanitizeCitations(answer, toolInvocations, citationTokens) : answer;
}

/**
 * Opened history's assistant answers with their citations checked (message id → content), for
 * the messages that carry citation tokens; empty when `history` isn't a TransitHistory.
 */
export function checkedAnswers(history: unknown): Map<string, string> {
  const h = TransitHistory.safeParse(history).data;
  const out = new Map<string, string>();
  for (const m of h?.data ?? []) {
    const tokens = h?.citationTokensByMsgId?.[m.id];
    if (m.role === "assistant" && tokens) out.set(m.id, checkCitations(m.content, h?.invocationsByMsgId?.[m.id], tokens));
  }
  return out;
}