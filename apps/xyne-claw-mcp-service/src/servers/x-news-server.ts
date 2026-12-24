#!/usr/bin/env node
/**
 * X (Twitter) news — stdio MCP server, READ-ONLY, via a third-party data API.
 *
 * Reads public X posts through xdataapi.io (https://xdataapi.io) — a
 * third-party service that reads X on its own infra and exposes a REST API.
 * This needs NO X account, NO X developer app, and is pay-per-use. Only the
 * xdataapi.io key is required.
 *
 * Spawned via `node --import tsx/esm <this-file>`; see src/mcp/adapters/x-news.ts.
 *
 * Tools:
 *   get_user_tweets  → GET /v1/users/{handle}/tweets   (scrape one handle)
 *   search_tweets    → GET /v1/tweets/search
 *
 * Env: XDATAAPI_KEY (required) — your xdataapi.io API key.
 *
 * NOTE: this is third-party scraping of X (ToS gray area) and reliability
 * depends on the vendor. It exists so an AI-news agent can read specific
 * curated AI accounts without an X account or the paid official API.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { safeFetch } from "xyne-claw-shared/mcp/safe-fetch";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

const API_KEY = process.env["XDATAAPI_KEY"];
const BASE = "https://api.xdataapi.io";
const REQUEST_TIMEOUT_MS = 30_000;

function logErr(msg: string): void {
  console.error(`[x-news] ${msg}`);
}

if (!API_KEY) {
  logErr("XDATAAPI_KEY must be set — exiting");
  process.exit(1);
}

interface RawTweet {
  id?: string;
  text?: string;
  url?: string;
  created_at?: string;
  likes?: number;
  retweets?: number;
  replies?: number;
  quotes?: number;
  views?: number;
  author?: { handle?: string; name?: string };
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
  if (!res.ok) {
    // Errors are {"error": {"code", "message"}}; the code is stable, the message is for people.
    const err = (json["error"] ?? {}) as { code?: string; message?: string };
    throw new Error(`xdataapi.io ${res.status}${err.code ? ` ${err.code}` : ""}: ${err.message ?? JSON.stringify(json).slice(0, 300)}`);
  }
  return json;
}

// A page always has its items in `data`.
function extractTweets(json: Record<string, unknown>): RawTweet[] {
  const data = json["data"];
  return Array.isArray(data) ? (data as RawTweet[]) : [];
}

function slim(t: RawTweet, fallbackHandle?: string) {
  return {
    id: t.id,
    text: t.text,
    url: t.url ?? (t.id ? `https://x.com/${t.author?.handle ?? fallbackHandle ?? "i"}/status/${t.id}` : undefined),
    author: t.author?.handle ?? fallbackHandle,
    createdAt: t.created_at,
    likes: t.likes ?? 0,
    retweets: t.retweets ?? 0,
    views: t.views ?? 0,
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
        query: {
          type: "string",
          description:
            "Search query (X search operators supported). Search is rate-limited: join keywords with OR in one query " +
            "rather than one call per keyword.",
        },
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
      const json = await apiGet(`/v1/users/${encodeURIComponent(username)}/tweets`, {
        count: String(count),
        replies: args?.["includeReplies"] === true ? "true" : undefined,
      });
      const tweets = extractTweets(json).slice(0, count).map((t) => slim(t, username));
      return { content: [{ type: "text", text: JSON.stringify({ username, count: tweets.length, tweets }) }] };
    }
    if (name === "search_tweets") {
      const query = (args?.["query"] as string | undefined)?.trim();
      if (!query) throw new Error("search_tweets: `query` is required");
      const count = clamp(args?.["count"], 20, 50);
      const json = await apiGet("/v1/tweets/search", { q: query, product: "Latest", count: String(count) });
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
