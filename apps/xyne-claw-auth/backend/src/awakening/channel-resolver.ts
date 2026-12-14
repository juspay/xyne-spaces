/**
 * Turns an agent's channel RULES into the concrete set of Spaces channels a
 * wake will read, with a short-TTL cache in front.
 *
 * Resolved on every wake, never once at config time: channels get created,
 * renamed, archived, and the bot gets added to and removed from them. A
 * snapshot taken at save time rots silently, and a backbone must not depend
 * on one. The cache key includes a hash of the rules, so editing them
 * invalidates instantly with no explicit bust.
 *
 * Rule semantics live in channel-rules.ts; this module owns only the I/O.
 */

import { redisService } from "../redis.js";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { hashChannelRules, type AwakeningChannelRules } from "./config.js";
import { applyChannelRules, type ChannelRuleResult } from "./channel-rules.js";
import type { AgentSpacesIdentity, ResolvedChannel } from "./types.js";
import { createLogger } from "../logger.js";

const log = createLogger("awakening-channels");

const CACHE_TTL_MAX_MS = 15 * 60_000;
const MEMBERSHIP_PAGE = 1000;
/** The channels route's largest page. */
const CHANNEL_PAGE = 500;

interface CachedResolution extends ChannelRuleResult {
  resolvedAtMs: number;
}

function cacheKey(agentId: string, rules: AwakeningChannelRules): string {
  return `claw:awk:chan:${agentId}:${hashChannelRules(rules)}`;
}

/** The bot's live (unarchived) DEFAULT channel memberships, most recently active first, up to MEMBERSHIP_PAGE. */
async function fetchMemberships(identity: AgentSpacesIdentity): Promise<ResolvedChannel[]> {
  const auth = { agentToken: identity.agentToken, workspaceId: identity.workspaceId };

  const channels: Array<{ id: string; name: string; lastActivityAt: string }> = [];
  for (let offset = 0; offset < MEMBERSHIP_PAGE; offset += CHANNEL_PAGE) {
    const page = await listChannels(
      { memberUserId: identity.spacesAppUserId, archived: false, scopeType: ["DEFAULT"], limit: CHANNEL_PAGE, offset },
      auth,
    );
    channels.push(...page.channels);
    if (!page.hasMore) break;
  }

  return channels.map((c) => ({
    id: c.id,
    name: c.name ?? "",
    lastActivityAt: new Date(c.lastActivityAt).getTime() || 0,
  }));
}

/**
 * Resolve the watched channel set.
 *
 * Stale-ok on failure: if Spaces is unreachable we return the last cached
 * value even past its TTL, because a stale channel list is enormously better
 * than a skipped wake. Only a cold cache plus a failed fetch throws — and the
 * caller must then NOT advance the watermark.
 */
export async function resolveAwakeningChannels(
  agentId: string,
  rules: AwakeningChannelRules,
  identity: AgentSpacesIdentity,
  periodMs: number,
): Promise<ChannelRuleResult & { stale: boolean }> {
  const redis = redisService.getConnection();
  const key = cacheKey(agentId, rules);
  const freshnessMs = Math.min(periodMs, CACHE_TTL_MAX_MS);

  const cached = await redis.get(key).catch(() => null);
  let parsed: CachedResolution | null = null;
  if (cached) {
    try {
      parsed = JSON.parse(cached) as CachedResolution;
    } catch {
      parsed = null;
    }
  }
  if (parsed && Date.now() - parsed.resolvedAtMs < freshnessMs) {
    return { channels: parsed.channels, truncated: parsed.truncated, stale: false };
  }

  try {
    const resolved = applyChannelRules(await fetchMemberships(identity), rules);
    const payload: CachedResolution = { ...resolved, resolvedAtMs: Date.now() };
    // TTL is generous relative to the freshness check above so the value
    // survives as a stale fallback well past the point we stop trusting it.
    await redis.set(key, JSON.stringify(payload), "PX", freshnessMs * 4).catch(() => undefined);
    return { ...resolved, stale: false };
  } catch (err) {
    if (parsed) {
      log.warn(
        `[awakening] channel resolution failed for agent=${agentId}; serving stale set of ${parsed.channels.length}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { channels: parsed.channels, truncated: parsed.truncated, stale: true };
    }
    throw err;
  }
}
