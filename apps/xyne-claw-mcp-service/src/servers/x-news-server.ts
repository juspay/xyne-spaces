#!/usr/bin/env node
/**
 * X (Twitter) news - stdio MCP server, READ-ONLY, via a third-party data API.
 *
 * Reads public X posts through Xanguard (https://api.xanguard.tech) by default,
 * replacing TwitterAPI.io which permanently discontinued service on 19/12/2026
 * (HTTP 410 Gone). Override with X_API_BASE_URL for any compatible provider.
 *
 * Spawned via `node --import tsx/esm <this-file>`; see src/mcp/adapters/x-news.ts.
 *
 * Tools:
 *   get_user_tweets  -> GET /twitter/user/last_tweets
 *   search_tweets    -> POST /v1/search (on api.xanguard.tech) or GET /twitter/tweet/advanced_search
 *
 * Env:
 *   XANGUARD_API_KEY (or legacy TWITTERAPI_IO_KEY) - API key sent via X-API-Key.
 *   X_API_BASE_URL (optional) - override base URL (default: https://api.xanguard.tech).
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { safeFetch } from "xyne-claw-shared/mcp/safe-fetch";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { hideValues } from "../hide-values.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

const API_KEY = process.env["XANGUARD_API_KEY"] || process.env["TWITTERAPI_IO_KEY"];
const hide = hideValues({ key: API_KEY });
const DEFAULT_BASE = "https://api.xanguard.tech";
const BASE = (process.env["X_API_BASE_URL"]?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
const REQUEST_TIMEOUT_MS = 30_000;

function logErr(msg: string): void {
  console.error(`[x-news] ${msg}`);
}

if (!API_KEY) {
  logErr("XANGUARD_API_KEY (or TWITTERAPI_IO_KEY) must be set - exiting");
  process.exit(1);
}

interface RawTweet {
  id?: string;
  text?: string;
  url?: string;
  createdAt?: string;
  likeCount?: number;
  retweetCount?: number;
  replyCount?: number;
  quoteCount?: number;
  viewCount?: number;
  author?: { userName?: string; name?: string };
}

async function apiGet(path: string, params: Record<string, string | undefined>): Promise<Record<string, unknown>> {
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  const url = `${BASE}${path}${qs ? `?${qs}` : ""}`;
  const res = await safeFetch(url, {
    headers: { "X-API-Key": API_KEY!, Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`X data API ${res.status}: ${hide(JSON.stringify(json)).slice(0, 300)}`);
  return json;
}

async function apiPost(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = `${BASE}${path}`;
  const res = await safeFetch(url, {
    method: "POST",
    headers: {
      "X-API-Key": API_KEY!,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`X data API ${res.status}: ${hide(JSON.stringify(json)).slice(0, 300)}`);
  return json;
}

// The API has shipped both top-level `tweets` and nested `data.tweets`; handle both.
function extractTweets(json: Record<string, unknown>): RawTweet[] {
  if (Array.isArray(json["tweets"])) return json["tweets"] as RawTweet[];
  const data = json["data"];
  if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>)["tweets"])) {
    return (data as Record<string, unknown>)["tweets"] as RawTweet[];
  }
  if (Array.isArray(data)) return data as RawTweet[];
  return [];
}

function slim(t: RawTweet, fallbackHandle?: string) {
  return {
    id: t.id,
    text: t.text,
    url: t.url ?? (t.id ? `https://x.com/${t.author?.userName ?? fallbackHandle ?? "i"}/status/${t.id}` : undefined),
    author: t.author?.userName ?? fallbackHandle,
    createdAt: t.createdAt,
    likes: t.likeCount ?? 0,
    retweets: t.retweetCount ?? 0,
    views: t.viewCount ?? 0,
  };
}

function clamp(v: unknown, def: number, max: number): number {
  return typeof v === "number" && v > 0 ? Math.min(max, Math.floor(v)) : def;
}

const TOOLS: Tool[] = [
  {
    name: "get_user_tweets",
    description:
      "Get a specific X/Twitter account's recent posts by handle (read-only). Use for curated AI-news accounts. " +
      "Returns text, url, time and engagement counts.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "X handle without the @ (e.g. 'karpathy')." },
        count: { type: "number", description: "Max tweets to return, 1–50 (default 20)." },
        includeReplies: { type: "boolean", description: "Include replies (default false)." },
      },
      required: ["username"],
    },
  },
  {
    name: "search_tweets",
    description: "Search recent public X/Twitter posts matching a query (read-only).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query (X search operators supported)." },
        count: { type: "number", description: "Max results, 1–50 (default 20)." },
      },
      required: ["query"],
    },
  },
];

const server = new Server({ name: "x-news", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
  const { name, arguments: args } = request.params;
  try {
    if (name === "get_user_tweets") {
      const username = (args?.["username"] as string | undefined)?.trim().replace(/^@/, "");
      if (!username) throw new Error("get_user_tweets: `username` is required");
      const count = clamp(args?.["count"], 20, 50);
      const json = await apiGet("/twitter/user/last_tweets", {
        userName: username,
        includeReplies: args?.["includeReplies"] === true ? "true" : "false",
      });
      const tweets = extractTweets(json).slice(0, count).map((t) => slim(t, username));
      return { content: [{ type: "text", text: JSON.stringify({ username, count: tweets.length, tweets }) }] };
    }
    if (name === "search_tweets") {
      const query = (args?.["query"] as string | undefined)?.trim();
      if (!query) throw new Error("search_tweets: `query` is required");
      const count = clamp(args?.["count"], 20, 50);
      const isXanguard = new URL(BASE).hostname === "api.xanguard.tech";
      const json = isXanguard
        ? await apiPost("/v1/search", { query })
        : await apiGet("/twitter/tweet/advanced_search", { query, queryType: "Latest" });
      const tweets = extractTweets(json).slice(0, count).map((t) => slim(t));
      return { content: [{ type: "text", text: JSON.stringify({ query, count: tweets.length, tweets }) }] };
    }
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  } catch (e) {
    return { content: [{ type: "text", text: errMsg(e) }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

process.on("SIGINT", async () => {
  await server.close();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  await server.close();
  process.exit(0);
});
