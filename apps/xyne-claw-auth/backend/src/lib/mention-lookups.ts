/**
 * Spaces-backed implementations of the MentionLookups used by
 * resolveUnboundMentions. Shared by every result-posting path that wants
 * deterministic tagging (webhook results, scheduled-job results) so the
 * lookup behavior can't drift between them.
 *
 * All lookups use take/limit=2 so a multi-match comes back as length 2 and
 * the resolver treats it as ambiguous (no rewrite, no false pings).
 */

import type { MentionLookups } from "xyne-claw-shared/mcp/mention-transform";
import {
  getSpacesGroupByAlias,
  getSpacesUsersByName,
  getSpacesUserByEmail,
  getSpacesUsersByHandle,
} from "./spaces-db.js";
import type { DirectoryAuth } from "./spaces-agent-client.js";
import type { ResultName } from "./data-plane.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

const log = createLogger("mention-lookups");

/**
 * Directory-backed mention lookups for the posting agent in its workspace (lib/spaces-db.ts →
 * Spaces' signed directory routes, read as that agent's bot). Names resolve only when EXACTLY
 * one active human matches.
 */
export function buildSpacesMentionLookups(auth: DirectoryAuth): MentionLookups {
  log.info(`[mention-lookups] agent=${auth.clawAgentId} workspaceId=${auth.workspaceId}`);
  return {
    byName: (name) => getSpacesUsersByName(name, auth),
    byEmail: (email) => getSpacesUserByEmail(email, auth),
    byHandle: (handle) => getSpacesUsersByHandle(handle, auth),
    byGroupAlias: (alias) => getSpacesGroupByAlias(alias, auth),
  };
}

/** The ids of `names` that are exactly one person or group of the agent's workspace. A name whose lookup fails stays text. */
export async function idsOfNames(names: ResultName[], auth: DirectoryAuth): Promise<Array<ResultName & { id: string }>> {
  const { byName, byEmail, byHandle, byGroupAlias } = buildSpacesMentionLookups(auth);
  const by = { name: byName, email: byEmail, handle: byHandle!, group: byGroupAlias! };
  const found = await Promise.all(names.map(async (n) => {
    const matches = await by[n.kind](n.name).catch((err: unknown) => (log.warn(`[mention-lookups] a ${n.kind} lookup failed: ${errMsg(err)}`), []));
    return matches.length === 1 && matches[0]?.id ? [{ ...n, id: matches[0].id }] : [];
  }));
  return found.flat();
}
