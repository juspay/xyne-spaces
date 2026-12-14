// Stdio MCP server given to the compile agent so it can look up existing pages and
// source passages in Vespa. Scoped to one user via BRAIN_USER_ID.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { scanWiki } from "./pages.js";
import { notePerson } from "./people.js";
import { readMeta, updateMeta } from "./sources.js";
import { assertUserId } from "./store.js";
import { findPagesByName, searchPages, searchSources, type PageHit } from "./vespa.js";

const userId = assertUserId(process.env.BRAIN_USER_ID ?? "");

const tools = [
  {
    name: "find_page",
    description:
      "Find existing wiki pages whose title or alias exactly matches a name (case-insensitive). Use before creating a page, and to get the docId for a link.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Name of the person, thing or idea." } },
      required: ["name"],
    },
  },
  {
    name: "search_pages",
    description: "Hybrid keyword + semantic search over existing wiki pages. Returns docId, title, type and one-liner.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", description: "Max results (default 8)." },
      },
      required: ["query"],
    },
  },
  {
    name: "set_source_summary",
    description:
      "Record the precise title and 2-3 sentence summary of the source you just ingested, plus the exact identifiers in it (ticket keys, error codes, config keys). Call it once per ingest. These are searched by keyword, so name the specific systems, people, errors and outcomes.",
    inputSchema: {
      type: "object",
      properties: {
        sourceId: { type: "string", description: "e.g. s_0123456789ab" },
        title: { type: "string", description: "Specific title, e.g. 'Vespa query 504s after gte-base embedder deploy'. Never 'Thread in #channel'." },
        summary: { type: "string", description: "2-3 sentences: what happened, why, outcome; keep exact names, numbers and ids." },
        identifiers: { type: "array", items: { type: "string" }, description: "Exact strings, copied verbatim." },
      },
      required: ["sourceId", "title", "summary"],
    },
  },
  {
    name: "check_pages",
    description:
      "Run the wiki validator on pages you wrote or changed and get back every problem (frontmatter, footnotes, links, length, events, partOf). Fast; use it instead of writing your own checks. Call it once when you are done, fix what it reports, and call it again until it reports no problems.",
    inputSchema: {
      type: "object",
      properties: {
        docIds: { type: "array", items: { type: "string" }, description: "docIds to check. Omit to check every page." },
      },
    },
  },
  {
    name: "note_person",
    description:
      "Record what a source says a person does, owns or is responsible for (e.g. 'runs Xyne Spaces releases', 're-triggered Jenkins build 1547'). Do not write person pages; the people job writes them from these notes.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Person's name as it appears in the source." },
        text: { type: "string", description: "One sentence about their work, with exact names and ids." },
        sourceId: { type: "string" },
        span: { type: "string", description: "Line span in the raw file, e.g. L12-14." },
        date: { type: "string", description: "YYYY-MM-DD when it was true." },
      },
      required: ["name", "text", "sourceId", "span", "date"],
    },
  },
  {
    name: "search_sources",
    description: "Search passages in the raw sources. Returns sourceId, line span and passage text.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", description: "Max sources (default 5)." },
      },
      required: ["query"],
    },
  },
];

const formatPages = (hits: PageHit[]) =>
  hits.length
    ? hits.map((h) => `- ${h.docId} (${h.pageType}${h.status === "validated" ? ", validated" : ""}): ${h.title} — ${h.oneLiner}`).join("\n")
    : "No matching pages.";

const server = new Server({ name: "brain", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;
  try {
    switch (req.params.name) {
      case "find_page":
        return { content: [{ type: "text", text: formatPages(await findPagesByName(userId, String(args.name ?? ""))) }] };
      case "search_pages":
        return {
          content: [{ type: "text", text: formatPages(await searchPages(userId, String(args.query ?? ""), Number(args.limit) || 8)) }],
        };
      case "set_source_summary": {
        const sourceId = String(args.sourceId ?? "");
        if (!/^s_[0-9a-f]{12}$/.test(sourceId) || !readMeta(userId, sourceId)) {
          return { content: [{ type: "text", text: `No source ${sourceId}` }], isError: true };
        }
        const title = String(args.title ?? "").trim();
        const summary = String(args.summary ?? "").trim();
        if (title.length < 8 || summary.split(/\s+/).length < 10) {
          return { content: [{ type: "text", text: "Title needs 8+ characters and summary 10+ words." }], isError: true };
        }
        const identifiers = Array.isArray(args.identifiers) ? args.identifiers.map(String).filter(Boolean).slice(0, 50) : undefined;
        await updateMeta(userId, sourceId, { title, summary, identifiers });
        return { content: [{ type: "text", text: `Saved title and summary for ${sourceId}.` }] };
      }
      case "check_pages": {
        const { pages, errors } = scanWiki(userId);
        const want = Array.isArray(args.docIds) && args.docIds.length ? new Set(args.docIds.map(String)) : null;
        const paths = want ? new Set([...pages.values()].filter((p) => want.has(p.docId)).map((p) => p.path)) : null;
        const missing = want ? [...want].filter((id) => !pages.has(id)) : [];
        const problems = [...errors].filter(([path]) => !paths || paths.has(path) || [...(want ?? [])].some((id) => path.endsWith(`/${id}.md`)));
        const lines = [
          ...missing.filter((id) => !problems.some(([p]) => p.endsWith(`/${id}.md`))).map((id) => `${id}: no such page`),
          ...problems.map(([path, errs]) => `${path}\n${errs.map((e) => `  - ${e}`).join("\n")}`),
        ];
        return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "No problems." }] };
      }
      case "note_person": {
        const span = String(args.span ?? "");
        const date = String(args.date ?? "");
        if (!/^L\d+(-\d+)?$/.test(span) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return { content: [{ type: "text", text: "span must look like L12-14 and date like 2026-12-07." }], isError: true };
        }
        const n = notePerson(userId, { name: String(args.name ?? ""), text: String(args.text ?? "").trim(), sourceId: String(args.sourceId ?? ""), span, date });
        return { content: [{ type: "text", text: `Noted for ${n.name}${n.personId ? ` (${n.personId})` : ""}.` }] };
      }
      case "search_sources": {
        const hits = await searchSources(userId, String(args.query ?? ""), Number(args.limit) || 5);
        const text = hits.length
          ? hits
              .map((h) => [`## ${h.sourceId} — ${h.title}`, ...h.chunks.map((c) => `[${c.span}]\n${c.text}`)].join("\n\n"))
              .join("\n\n")
          : "No matching passages.";
        return { content: [{ type: "text", text }] };
      }
      default:
        return { content: [{ type: "text", text: `Unknown tool ${req.params.name}` }], isError: true };
    }
  } catch (e) {
    return { content: [{ type: "text", text: `Search failed: ${(e as Error).message}` }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
