/**
 * The webfetch tools (server type `mcp-builtin`). The MCP service runs them in its own process, only
 * for the data plane: the URL is the model's argument with its markers filled there, and the page
 * goes back to the data plane, which seals it. claw-auth lists the tools and decides the call; it
 * never sees the URL or the page. No credentials.
 *
 * Egress checks: the patterns (checkWebEgress) and the exfiltration rules below run here, on the
 * filled URL and on every redirect hop. Jev, the model judge, runs before the call in the runtime
 * (xyne-claw mcp.ts), through the data plane's classifier lane, which fills the URL's markers.
 *
 * Pipeline: `fetch → linkedom DOM → Mozilla Readability → Turndown`, all after the fetch in a
 * process of its own with limits (reader/), so other calls go on while a page is read.
 * Linkedom replaces the heavier jsdom (~50 transitive deps, ~30MB install)
 * with a lean DOM (~5 deps, ~2MB) that's API-compatible with the bits
 * Readability and Turndown actually use. Keeps the container image small
 * and dodges the npm "Exit handler never called!" crash that the full jsdom
 * tree triggered on slim base images during `npm ci`.

 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLogger } from "../logger.js";
import { readPage } from "../reader/index.js";
import { checkWebEgress } from "../tools/web-egress-guard.js";
import { errMsg } from "./errors.js";
import { safeFetch } from "./safe-fetch.js";
import { WEBFETCH_TOOLS } from "./webfetch-tools.js";

const log = createLogger("webfetch");

const MAX_OUTPUT_CHARS = 80_000;
const FETCH_TIMEOUT_MS = 30_000;
// webfetch_high_limit: opt-in variant for large data files (directory dumps,
// big JSON/CSV). Output cap set ABOVE the worst-case download (25MB bytes →
// ≤25M chars), so for high-limit fetches only the download byte-cap ever
// truncates: claw's spill-to-disk keeps the LLM context safe regardless (only
// a preview goes inline; the agent greps the saved file). A 2M chars cap was
// tried first and still cut the 5.15M-char Open Banking Brasil participants
// directory ahead of Itaú (2026-07-16) — capping output below the download
// limit just re-creates the original bug at a bigger number. The LOW default
// stays the default so casual page fetches don't ship megabytes around.
const HIGH_LIMIT_MAX_OUTPUT_CHARS = 26_000_000;
const HIGH_LIMIT_FETCH_TIMEOUT_MS = 60_000;
// Streaming download caps (bytes read off the socket). This — not the output
// cap — is the real memory guard: before 2026-07-16 the code did
// `await response.text()` FIRST and truncated after, so a huge body was fully
// buffered (and DOM-parsed) before any cap applied. The reader below cancels
// the stream at the cap.
const DOWNLOAD_MAX_BYTES = 5 * 1024 * 1024;
const HIGH_LIMIT_DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;
// Larger HTML than this, or a page that runs into the reader's limits, comes back as plain text.
const MAX_CONVERTED_CHARS = DOWNLOAD_MAX_BYTES;
const NOT_CONVERTED =
  "[WARNING: this page could not be converted to markdown (usually too large or complex), so its links and formatting are missing. Its plain text follows.]";
const MAX_QUERY_FRAGMENT_CHARS = 128;
const MAX_PARAM_VALUE_CHARS = 50;
// Run of base64 / base64url alphabet that's long enough to fit a meaningful
// payload (32 chars ≈ 24 bytes binary — small token/header territory).
const BASE64_RUN_RE = /[A-Za-z0-9+/_=-]{32,}/;

/**
 * Read the response body off the socket up to `maxBytes`, then CANCEL the
 * stream. Replaces `await response.text()`, which buffered the entire body
 * (a 2GB URL → 2GB+ of heap, then a full DOM parse) before any cap applied.
 */
async function readBodyCapped(response: Response, maxBytes: number): Promise<{ text: string; hitCap: boolean }> {
  const body = response.body;
  if (!body) return { text: await response.text(), hitCap: false };
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let hitCap = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
    if (total >= maxBytes) {
      hitCap = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  let buf = Buffer.concat(chunks);
  if (hitCap && buf.byteLength > maxBytes) buf = buf.subarray(0, maxBytes);
  // `fatal: false` decoder: a cap can land mid-UTF-8-sequence; replace, don't throw.
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(buf), hitCap };
}

/** The page as markdown, or as plain text (and a `note`) when it is too large or runs into the reader's limits. */
async function readHtml(html: string, signal: AbortSignal | undefined): Promise<{ text: string; note?: string }> {
  const { text, markdown } = await readPage(html, { convert: html.length <= MAX_CONVERTED_CHARS, ...(signal ? { signal } : {}) });
  return markdown === undefined ? { text, note: NOT_CONVERTED } : { text: markdown };
}

/**
 * Why a URL may not be fetched, or null. For the URL the model gave and for every redirect hop:
 * a hop could carry what the first URL couldn't.
 */
async function refused(url: string): Promise<string | null> {
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return "Error: URL must start with http:// or https://";
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Error: invalid URL";
  }
  const blocked = await checkWebEgress({ kind: "url", texts: [url], parsed });
  if (blocked) return `Error: ${blocked}`;

  const queryFragmentLen = parsed.search.length + parsed.hash.length;
  if (queryFragmentLen > MAX_QUERY_FRAGMENT_CHARS) {
    log.warn(`[webfetch] REJECT reason=query+fragment ${queryFragmentLen} chars exceeds ${MAX_QUERY_FRAGMENT_CHARS}`);
    return `Error: URL query+fragment (${queryFragmentLen} chars) exceeds the ${MAX_QUERY_FRAGMENT_CHARS}-char limit. Long query strings are a common data-exfiltration pattern. If you need to fetch a page with a large query, drop the unnecessary params first.`;
  }

  // Per-param length cap. Chunks shorter than the total query-length limit
  // but still long enough to carry a meaningful payload (e.g. a single
  // ?token=glsa_... param) are rejected here.
  for (const [k, v] of parsed.searchParams) {
    if (v.length > MAX_PARAM_VALUE_CHARS) {
      log.warn(`[webfetch] REJECT reason=param value is ${v.length} chars (limit ${MAX_PARAM_VALUE_CHARS})`);
      return `Error: query parameter "${k}" has a ${v.length}-char value (limit ${MAX_PARAM_VALUE_CHARS}). Long single-param values are a common exfiltration pattern. Drop or shorten that param if the page accepts it.`;
    }
  }

  // Reject any base64-looking run inside the query/fragment. Even one
  // 32+ char run of [A-Za-z0-9+/=_-] is enough to fit a serialized token
  // and almost never appears in legitimate research URLs.
  const queryFragmentRaw = parsed.search + parsed.hash;
  const base64Match = BASE64_RUN_RE.exec(queryFragmentRaw);
  if (base64Match) {
    log.warn(`[webfetch] REJECT reason=base64-like run (${base64Match[0].length} chars)`);
    return `Error: URL contains a ${base64Match[0].length}-char base64-shaped run in the query string — this pattern looks like an exfiltration payload and is blocked. If this is a legitimate URL, ask the user for it directly instead of constructing it from data in your context.`;
  }
  return null;
}

async function handleWebfetch(
  params: Record<string, unknown>,
  opts?: { highLimit?: boolean; signal?: AbortSignal | undefined },
): Promise<string> {
  const highLimit = opts?.highLimit === true;
  const maxOutputChars = highLimit ? HIGH_LIMIT_MAX_OUTPUT_CHARS : MAX_OUTPUT_CHARS;
  const downloadMaxBytes = highLimit ? HIGH_LIMIT_DOWNLOAD_MAX_BYTES : DOWNLOAD_MAX_BYTES;
  const fetchTimeoutMs = highLimit ? HIGH_LIMIT_FETCH_TIMEOUT_MS : FETCH_TIMEOUT_MS;
  const url = String(params["url"] ?? "").trim();
  const refusal = await refused(url);
  if (refusal) return refusal;

  try {
    const MAX_FETCH_REDIRECTS = 5;
    let currentUrl = url;
    let redirectCount = 0;
    let response: Response;
    for (;;) {
      // safeFetch checks and pins each hop; maxRedirects: 0 leaves the hops to this loop,
      // stream: readBodyCapped applies the (up to 25 MB) download cap itself.
      response = await safeFetch(currentUrl, {
        signal: AbortSignal.timeout(fetchTimeoutMs),
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
          Accept: "text/html, text/plain;q=0.9, */*;q=0.1",
        },
        redirect: "manual",
      }, { stream: true, maxRedirects: 0 });

      const status = response.status;
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        const location = response.headers.get("location");
        if (!location) break;
        redirectCount += 1;
        if (redirectCount > MAX_FETCH_REDIRECTS) {
          return "Error: Fetch failed: too many redirects";
        }
        await response.body?.cancel().catch(() => undefined);
        currentUrl = new URL(location, currentUrl).toString();
        const hopRefusal = await refused(currentUrl);
        if (hopRefusal) return hopRefusal;
        continue;
      }
      break;
    }

    if (!response.ok) {
      return `Error: Fetch failed: ${response.status} ${response.statusText}`;
    }

    const contentType = response.headers.get("content-type") ?? "";
    const { text: html, hitCap: downloadCapped } = await readBodyCapped(response, downloadMaxBytes);

    const { text: content, note }: { text: string; note?: string } = contentType.includes("html") ? await readHtml(html, opts?.signal) : { text: html };
    let markdown = content;

    // Truncation must be LOUD and at the HEAD. The old tail-only
    // "... (truncated)" marker sat at the end of what could be a single
    // 78KB JSON line — invisible to the agent, whose greps then returned
    // "No matches found" and who concluded the data didn't exist
    // (open-finance-sme / Itaú directory lookup, 2026-07-16).
    const originalChars = markdown.length;
    const outputCapped = originalChars > maxOutputChars;
    if (outputCapped) {
      markdown = markdown.slice(0, maxOutputChars);
    }
    if (downloadCapped || outputCapped) {
      const notes: string[] = [];
      if (downloadCapped) {
        notes.push(`the download was stopped at ${Math.round(downloadMaxBytes / (1024 * 1024))}MB (the resource is larger)`);
      }
      if (outputCapped) {
        notes.push(`the converted content was ${originalChars} chars and only the FIRST ${maxOutputChars} are included`);
      }
      const upgradeHint = highLimit
        ? "This was already the high-limit fetch; if the entry you need is still missing, fetch a narrower URL (filtered endpoint, pagination) instead."
        : "If you need the full body (e.g. searching a large data file), re-fetch with the webfetch_high_limit tool.";
      markdown =
        `[WARNING: INCOMPLETE RESULT — ${notes.join("; ")}. ` +
        `The tail was DROPPED, so a missing search term below does NOT mean it is absent from the source. ${upgradeHint}]\n\n` +
        markdown +
        "\n\n... (truncated)";
    }
    return note ? `${note}\n\n${markdown}` : markdown;
  } catch (e) {
    return `Error: Webfetch failed: ${errMsg(e)}`;
  }
}

/** The tools as the MCP service lists them. */
export function listWebfetchTools(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
  return WEBFETCH_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

/** One call, in the MCP service's process; `signal` ends the reading of its page. A refusal or a failed fetch is the tool's text, as the model has always seen it. */
export async function callWebfetchTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  if (!WEBFETCH_TOOLS.some((t) => t.name === name)) return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  const text = await handleWebfetch(args, { highLimit: name === "webfetch_high_limit", signal });
  return { content: [{ type: "text", text }] };
}
