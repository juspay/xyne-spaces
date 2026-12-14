import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { CONFIG } from "./config.js";
import { enqueue, isQueued, listJobs, pauseReason, resume, setWorkers, subscribe, workerCount } from "./jobs.js";
import { readFolders, resolveFolder, type Folder } from "./folders.js";
import { analyze, readProposals, setProposalStatus } from "./reconcile.js";
import { pageFolderIds, parsePage, readPageFile, scanWiki, syncPage } from "./pages.js";
import { addSource, isSupported, listSources, readMeta, readRaw, sourceTime } from "./sources.js";
import { HttpError, assertUserId, ensureBrain, readState, updateState } from "./store.js";
import { backlinks, getPage, searchPages, searchSources } from "./vespa.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const MAX_UPLOAD = 25 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(json);
}

async function readBody(req: IncomingMessage, limit = MAX_UPLOAD): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, `File is larger than ${limit / 1024 / 1024} MB`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body is not valid JSON");
  }
}

/** The UI is single-user per browser: it sends the brain owner in a header. */
function userFrom(req: IncomingMessage, url: URL): string {
  const fromHeader = req.headers["x-brain-user"];
  const id = (Array.isArray(fromHeader) ? fromHeader[0] : fromHeader) || url.searchParams.get("user") || CONFIG.defaultUserId;
  return assertUserId(id);
}

function checkS2S(req: IncomingMessage): void {
  if (!CONFIG.s2sKey) throw new HttpError(503, "Internal API is disabled (BRAIN_S2S_KEY not set)");
  const auth = req.headers.authorization ?? "";
  const given = Buffer.from(auth.replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(CONFIG.s2sKey);
  if (given.length !== want.length || !timingSafeEqual(given, want)) throw new HttpError(401, "Invalid service key");
}

/** Optional ?folder= (docId or path) → folder docId. */
function folderParam(userId: string, url: URL): string | undefined {
  const ref = (url.searchParams.get("folder") ?? "").trim();
  return ref ? resolveFolder(userId, ref) : undefined;
}

function folderList(userId: string): Folder[] {
  return Object.values(readFolders(userId)).sort((a, b) => a.path.localeCompare(b.path));
}

function serveStatic(res: ServerResponse, file: string, type: string): void {
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(readFileSync(join(PUBLIC_DIR, file)));
}

function pageSummary(userId: string, folderId?: string) {
  const scan = scanWiki(userId);
  const folders = readFolders(userId);
  const pages = [...scan.pages.values()].map((p) => ({
    folderIds: pageFolderIds(userId, p, folders),
    docId: p.docId,
    title: p.title,
    type: p.type,
    kind: p.kind,
    date: p.date,
    state: p.state,
    oneLiner: p.oneLiner,
    status: p.status,
    aliases: p.aliases,
    sources: p.sources.map((s) => s.sourceId),
    linksOut: [...new Set(Object.values(p.links))],
    errors: scan.errors.get(p.path) ?? [],
  })).filter((p) => !folderId || p.folderIds.includes(folderId));
  const invalidFiles = [...scan.errors].filter(([rel]) => ![...scan.pages.values()].some((p) => p.path === rel));
  return { pages, invalidFiles: invalidFiles.map(([path, errors]) => ({ path, errors })) };
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (method === "GET" && (path === "/" || path === "/index.html")) return serveStatic(res, "index.html", "text/html; charset=utf-8");

  // ---- Internal API for xyne-claw (service key + explicit owner) ----
  if (path.startsWith("/internal/v1/")) {
    checkS2S(req);
    const ownerId = assertUserId(url.searchParams.get("ownerId") ?? "");
    if (method === "GET" && path === "/internal/v1/search") {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (!q) throw new HttpError(400, "q is required");
      const limit = Math.min(Number(url.searchParams.get("limit")) || 6, 20);
      const folderId = folderParam(ownerId, url);
      // Optional: a sentence for the vector half of the search; q is then the keyword half.
      const meaning = (url.searchParams.get("meaning") ?? "").trim() || undefined;
      const [pages, sources] = await Promise.all([
        searchPages(ownerId, q, limit, folderId, meaning),
        url.searchParams.get("includeSources") === "false" ? Promise.resolve([]) : searchSources(ownerId, q, 3, 2, folderId, meaning),
      ]);
      return send(res, 200, { pages, sources, folderId: folderId ?? null });
    }
    if (method === "GET" && path === "/internal/v1/folders") {
      return send(res, 200, { folders: folderList(ownerId) });
    }
    // A raw source (thread, document) by id: the text behind footnotes and search passages,
    // including sources not compiled into pages yet. Numbered lines, at most 400 per call.
    const sm = /^\/internal\/v1\/sources\/(s_[0-9a-f]{12})$/.exec(path);
    if (method === "GET" && sm) {
      const meta = readMeta(ownerId, sm[1]!);
      if (!meta) throw new HttpError(404, `No source ${sm[1]}`);
      const all = readRaw(ownerId, sm[1]!).split("\n");
      const from = Math.max(1, Number(url.searchParams.get("from")) || 1);
      const to = Math.min(all.length, Number(url.searchParams.get("to")) || from + 399, from + 399);
      const state = readState(ownerId).sources[sm[1]!]?.status ?? "pending";
      return send(res, 200, {
        source: { sourceId: meta.sourceId, title: meta.title, origin: meta.origin, url: meta.url, createdAt: sourceTime(meta), compiled: state === "compiled" },
        from,
        to,
        total: all.length,
        lines: all.slice(from - 1, to).map((l, i) => `L${from + i}: ${l}`),
      });
    }
    const m = /^\/internal\/v1\/pages\/([a-z0-9-]+)$/.exec(path);
    if (method === "GET" && m) {
      const page = await getPage(ownerId, m[1]!);
      if (!page) throw new HttpError(404, `No page ${m[1]}`);
      const linkedFrom = await backlinks(ownerId, page.docId);
      return send(res, 200, { page, linkedFrom });
    }
    throw new HttpError(404, "Not found");
  }

  if (!path.startsWith("/api/")) throw new HttpError(404, "Not found");
  const userId = userFrom(req, url);
  ensureBrain(userId);

  if (method === "GET" && path === "/api/config") {
    return send(res, 200, { userId, defaultUserId: CONFIG.defaultUserId, root: ensureBrain(userId).root, wordLimit: CONFIG.pageWordLimit });
  }

  if (method === "PUT" && path === "/api/sources") {
    const origin = (url.searchParams.get("path") ?? "").trim();
    if (!origin) throw new HttpError(400, "path query parameter is required");
    if (!isSupported(origin)) throw new HttpError(415, `Unsupported file type: ${origin}`);
    const result = await addSource(userId, origin, await readBody(req));
    if (result.foldersChanged) {
      // The source now sits in another folder too; pages built from it inherit that folder.
      const scan = scanWiki(userId);
      for (const page of scan.pages.values()) {
        if (scan.errors.get(page.path)?.length) continue;
        if (page.sources.some((s) => s.sourceId === result.sourceId)) await syncPage(userId, page);
      }
    }
    return send(res, result.duplicate ? 200 : 201, result);
  }

  if (method === "GET" && path === "/api/sources") {
    return send(res, 200, { sources: listSources(userId).map((s) => ({ ...s, queued: isQueued(userId, s.sourceId) })) });
  }

  const rawMatch = /^\/api\/sources\/(s_[0-9a-f]{12})$/.exec(path);
  if (method === "GET" && rawMatch) {
    const meta = readMeta(userId, rawMatch[1]!);
    if (!meta) throw new HttpError(404, "No such source");
    return send(res, 200, { meta, text: readRaw(userId, rawMatch[1]!) });
  }

  if (method === "POST" && path === "/api/build") {
    const body = await readJson(req);
    const state = readState(userId);
    const requested = Array.isArray(body.sourceIds) ? body.sourceIds.map(String) : null;
    const ids = (requested ?? listSources(userId).filter((s) => s.state.status !== "compiled").map((s) => s.sourceId))
      .filter((id) => readMeta(userId, id) && !isQueued(userId, id))
      // Oldest first, so later sources can build on pages from earlier ones.
      .sort((a, b) => sourceTime(readMeta(userId, a)!).localeCompare(sourceTime(readMeta(userId, b)!)));
    for (const id of ids) {
      if (state.sources[id]?.status === "compiling") continue;
      enqueue(userId, "compile", id);
    }
    if (pauseReason()) resume();
    return send(res, 202, { queued: ids.length });
  }

  if (method === "POST" && path === "/api/import/spaces") {
    const body = await readJson(req);
    const channelId = String(body.channelId ?? "").trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(channelId)) throw new HttpError(400, "channelId is required");
    // 0 (or "all") imports every thread in the channel.
    const limit = body.limit === 0 || body.limit === "all" ? 0 : Math.min(Math.max(Number(body.limit) || 20, 1), 20_000);
    const job = enqueue(userId, "import-spaces", undefined, { channelId, limit });
    return send(res, 202, { job });
  }

  if (method === "GET" && path === "/api/proposals") {
    if (url.searchParams.get("refresh") === "1") analyze(userId);
    return send(res, 200, { proposals: readProposals(userId).reverse() });
  }

  const proposalMatch = /^\/api\/proposals\/(p_[0-9a-f]{8})$/.exec(path);
  if (method === "POST" && proposalMatch) {
    const action = String((await readJson(req)).action ?? "");
    if (action !== "approve" && action !== "reject") throw new HttpError(400, "action must be approve or reject");
    const p = readProposals(userId).find((x) => x.id === proposalMatch[1]);
    if (!p) throw new HttpError(404, "No such proposal");
    if (p.status !== "pending" && p.status !== "failed") throw new HttpError(409, `Proposal is already ${p.status}`);
    setProposalStatus(userId, p.id, action === "approve" ? "approved" : "rejected");
    const job = action === "approve" ? enqueue(userId, "apply-proposal", undefined, { proposalId: p.id }) : null;
    return send(res, 200, { proposal: readProposals(userId).find((x) => x.id === p.id), job });
  }

  if (method === "POST" && path === "/api/workers") {
    const { workers } = await readJson(req);
    return send(res, 200, { workers: setWorkers(Number(workers)) });
  }

  if (method === "POST" && path === "/api/reindex") {
    const job = enqueue(userId, "reindex");
    return send(res, 202, { job });
  }

  if (method === "GET" && path === "/api/jobs") return send(res, 200, { jobs: listJobs(userId), paused: pauseReason(), workers: workerCount() });

  if (method === "GET" && path === "/api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": connected\n\n");
    const unsubscribe = subscribe(userId, (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
    return;
  }

  if (method === "GET" && path === "/api/folders") return send(res, 200, { folders: folderList(userId) });

  if (method === "GET" && path === "/api/pages") return send(res, 200, pageSummary(userId, folderParam(userId, url)));

  const pageMatch = /^\/api\/pages\/([a-z0-9-]+)$/.exec(path);
  if (method === "GET" && pageMatch) {
    const file = readPageFile(userId, pageMatch[1]!);
    if (!file) throw new HttpError(404, `No page ${pageMatch[1]}`);
    const { page, errors } = parsePage(file.path, file.text);
    const scan = scanWiki(userId);
    const linkedFrom = [...scan.pages.values()]
      .filter((p) => Object.values(p.links).includes(pageMatch[1]!))
      .map((p) => ({ docId: p.docId, title: p.title }));
    const titles = Object.fromEntries([...scan.pages.values()].map((p) => [p.docId, p.title]));
    return send(res, 200, { path: file.path, text: file.text, page, errors: [...errors, ...(scan.errors.get(file.path) ?? [])], linkedFrom, titles });
  }

  if (method === "GET" && path === "/api/search") {
    const q = (url.searchParams.get("q") ?? "").trim();
    if (!q) throw new HttpError(400, "q is required");
    const folderId = folderParam(userId, url);
    const [pages, sources] = await Promise.all([searchPages(userId, q, 10, folderId), searchSources(userId, q, 5, 2, folderId)]);
    return send(res, 200, { pages, sources, folderId: folderId ?? null });
  }

  throw new HttpError(404, "Not found");
}

/** A crash or restart mid-build leaves sources marked "compiling"; make them buildable again. */
function recoverInterrupted(): void {
  if (!existsSync(CONFIG.root)) return;
  for (const userId of readdirSync(CONFIG.root)) {
    try {
      assertUserId(userId);
      const state = readState(userId);
      if (!Object.values(state.sources).some((s) => s.status === "compiling")) continue;
      updateState(userId, (s) => {
        for (const src of Object.values(s.sources)) {
          if (src.status === "compiling") Object.assign(src, { status: "failed", error: "interrupted by a server restart" });
        }
      });
    } catch {
      // not a brain folder
    }
  }
}

recoverInterrupted();
createServer((req, res) => {
  route(req, res).catch((e: unknown) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: (e as Error).message });
    else res.end();
  });
}).listen(CONFIG.port, CONFIG.host, () => {
  console.log(`Second brain UI on http://${CONFIG.host}:${CONFIG.port} (brains in ${CONFIG.root})`);
});
