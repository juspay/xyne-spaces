/**
 * claw-auth's `/internal/sandbox-profiles` (Spaces service assertion). Spaces checks who may ask; claw-auth switches a
 * profile off only for a Claw org admin it names, in that admin's own org, and scopes every row to its workspace.
 * Nothing else is written here: a change of a profile is a request an admin of the Claw org approves, and turning one
 * on or resetting it takes a passkey (claw-auth's admin routes, called from the Environments page).
 */
import type { SandboxProfileConfig } from '@xyne/shared';
import { config } from '@/config/env';
import { serviceAuthHeaders } from '@/claw/serviceAuth';
import { workspaceQuery } from '@/claw/workspaceFacts';
import { AppError } from '@/middleware/errorHandler';

export interface ClawSandboxProfile {
  key: string;
  config: SandboxProfileConfig;
  enabled: boolean;
  builtIn: boolean;
  overridden: boolean;
  resetTurnsOn: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const base = config.xyneClaw.authUrl.replace(/\/+$/, '');
  const url = `${base}/claw/api/v1/internal/sandbox-profiles${path}`;
  const res = await fetch(url, {
    method,
    headers: { ...serviceAuthHeaders('xyne-claw-auth', method, url), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text().catch(() => '');
  let json: { success?: boolean; data?: T; error?: string } | undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok || json?.success !== true) {
    // Validation, missing and duplicate-key errors are the user's to fix; pass them through.
    if ([400, 404, 409].includes(res.status)) {
      throw new AppError(
        json?.error ?? `Sandbox profile request failed (${res.status})`,
        res.status
      );
    }
    throw new Error(
      `[ClawSandboxProfiles] ${method} ${path}: HTTP ${res.status} — ${(json?.error ?? text).slice(0, 300)}`
    );
  }
  return json.data as T;
}

export const listClawSandboxProfiles = async (workspaceId: string): Promise<ClawSandboxProfile[]> =>
  call('GET', `?${await workspaceQuery(workspaceId)}`);

export const listClawSandboxTemplates = async (workspaceId: string): Promise<string[]> =>
  call('GET', `/templates?${await workspaceQuery(workspaceId)}`);

/**
 * Whether the Spaces user is an org admin of the Claw org they act in for `workspaceId`: claw-auth finds them by the
 * same workspace as when it checks the person a switch names (its orgAdminActor), so both answers are about one person.
 */
export async function isClawAdminUser(userId: string, workspaceId: string): Promise<boolean> {
  return (
    await call<{ isAdmin: boolean }>(
      'GET',
      `/claw-admin?${new URLSearchParams({ userId, workspaceId }).toString()}`
    )
  ).isAdmin;
}

export async function turnOffClawSandboxProfile(
  key: string,
  body: { workspaceId: string; actorUserId: string }
): Promise<void> {
  await call('POST', `/${encodeURIComponent(key)}/enabled`, { enabled: false, ...body });
}
