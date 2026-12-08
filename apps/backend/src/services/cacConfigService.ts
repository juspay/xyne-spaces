import type { IncomingHttpHeaders } from 'node:http';
import type { Request } from 'express';
import { config } from '@/config/env';
import { superpositionClient, type SuperpositionContext } from '@/services/superpositionClient';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/** Superposition context for a request: email, workspaceId, and environment for pre-prod. */
export function cacContextFromRequest(req: Request): SuperpositionContext {
  return cacContextOf(req.user, req.headers);
}

/** The same context from the logged-in user and the request headers (typed routes). */
export function cacContextOf(user: AuthenticatedUser | undefined, headers: Readonly<IncomingHttpHeaders>): SuperpositionContext {
  const email = user?.email?.trim();
  const workspaceId = user?.workspaceId;
  const routeEnv = headers['x-route-env'];
  const isPlayground = (Array.isArray(routeEnv) ? routeEnv[0] : routeEnv)?.trim().toLowerCase() === 'playground';
  return {
    ...(email ? { email } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(isPlayground ? { environment: 'playground' } : {}),
  };
}

/** This stack's default for `key` (SUPERPOSITION_DEFAULTS), for when Superposition has none. */
const fallbackFor = (key: string): unknown | null => config.superposition.defaults[key] ?? null;

export class CacConfigService {
  public static async fetch(key: string, context?: SuperpositionContext): Promise<unknown | null> {
    try {
      const allConfigs = await superpositionClient.resolveAllConfigDetails(context);
      const entry = allConfigs[key];
      if (entry === undefined || entry === null) return fallbackFor(key);

      const rawValue =
        typeof entry === 'object' && entry !== null && 'value' in entry
          ? (entry.value as unknown)
          : entry;

      if (rawValue === undefined || rawValue === null) return fallbackFor(key);
      if (typeof rawValue === 'string') {
        // JSON.parse expects a JSON-formatted string. A URL like "https://app.example.org" is not valid JSON:
        try {
          return JSON.parse(rawValue) as unknown;
        } catch {
          return rawValue;
        }
      }
      return rawValue;
    } catch (error) {
      logger.error(`[CacConfigService] Error fetching ${key} from CAC:`, error);
      return fallbackFor(key);
    }
  }
}
