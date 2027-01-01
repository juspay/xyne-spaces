import { Router, type Response } from "express";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { guard } from "../acl/guard.js";
import { member } from "../acl/policies/org.js";

import { createLogger } from "../logger.js";
const log = createLogger("research-agent");

const router = Router();

type ResearchAgentOption = { id: string; name: string };

function getName(row: Record<string, unknown>): string | undefined {
  const name = row["name"] ?? row["repo_name"] ?? row["repository_name"] ?? row["display_name"] ?? row["title"];
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

function normalizeOptions(raw: unknown): ResearchAgentOption[] {
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { data?: unknown[] })?.data)
      ? (raw as { data: unknown[] }).data
      : Array.isArray((raw as { items?: unknown[] })?.items)
        ? (raw as { items: unknown[] }).items
        : [];

  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const record = row as Record<string, unknown>;
    const id = record["id"];
    if (typeof id !== "string" && typeof id !== "number") return [];
    const idText = String(id).trim();
    if (!idText) return [];
    return [{ id: idText, name: getName(record) ?? idText }];
  });
}

async function proxyOptions(path: string, res: Response): Promise<void> {
  if (!CONFIG.researchAgentApiKey) {
    res.status(404).json({ success: false, error: "The Research Agent is not configured" });
    return;
  }
  try {
    const headers = { "Accept": "application/json", "Authorization": `Bearer ${CONFIG.researchAgentApiKey}` };

    const response = await internalFetch(`${CONFIG.researchAgentBaseUrl}${path}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      log.warn(`[research-agent] ${path} answered ${response.status}`);
      res.status(response.status).json({ success: false, error: `Research Agent returned ${response.status}` });
      return;
    }

    const data = await response.json();
    res.json({ success: true, data: normalizeOptions(data) });
  } catch (err) {
    log.error("[research-agent] option fetch failed:", err);
    res.status(500).json({ success: false, error: "Failed to fetch Research Agent options" });
  }
}

// The Research Agent is one deployment-wide service with no org of its own: its option lists are
// for people in an org, never for a service caller or a person with no org.
router.get("/products", guard({ who: ["user"], check: member }), (_req, res) => { void proxyOptions("/api/crud/products", res); });
router.get("/repositories", guard({ who: ["user"], check: member }), (_req, res) => { void proxyOptions("/api/crud/repositories", res); });

export { router as researchAgentRouter };
