/**
 * Agents defined in code (lib/provision-org-agents.ts) whose name nobody else may take, and which nobody may change but for
 * their model. The Brain agent runs as each member over their own private Brain, without an approval card per write: whoever
 * could set its prompt or tools would act on every member's Brain.
 */
import type { Request } from "express";
import { BRAIN_BUILD_AGENT_SLUG } from "xyne-claw-shared/mcp/spaces-tool-names";

export const isBuiltInAgent = (slug: string): boolean => slug.trim().toLowerCase() === BRAIN_BUILD_AGENT_SLUG;

/** What an agent admin may still change of one: its model and provider keys (the PUT keeps only those, routes/agents.ts), its picture, and where it is added. */
const ADMIN_WRITES = /^\/[^/]+(\/(provider-credentials(\/.*)?|register-in-spaces|upload-picture))?$/;

export function mayChangeBuiltIn(req: Pick<Request, "method" | "path"> | undefined): boolean {
  if (!req || req.method === "GET" || req.method === "HEAD") return true;
  return req.method !== "DELETE" ? ADMIN_WRITES.test(req.path) : /\/provider-credentials\//.test(req.path);
}
