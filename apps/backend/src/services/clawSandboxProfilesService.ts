/**
 * claw-auth's `/internal/sandbox-profiles` (Spaces service assertion), every row scoped to its workspace. The one write
 * is a profile's switch, on or off, with the admin's passkey for exactly it, which their browser made and Spaces passes
 * on unchanged: claw-auth hands it to its data plane, which checks it. A change of a profile is a request an admin of
 * the Claw org approves, and a reset takes a passkey too (claw-auth's admin routes, called from the Environments page).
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
  workspaceId: string | null;
  createdByUserId: string | null;
}

/** The header the admin's passkey for one admin action on one target comes in, from their browser to claw-auth. */
export const CLAW_ADMIN_PASSKEY_HEADER = 'x-claw-admin-passkey';

/** The answers that are the user's to fix, passed through with claw-auth's words: validation, missing, duplicate key. */
const USER_ERRORS: readonly number[] = [400, 404, 409];

async function call<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  userErrors: readonly number[] = USER_ERRORS
): Promise<T> {
  const base = config.xyneClaw.authUrl.replace(/\/+$/, '');
  const url = `${base}/claw/api/v1/internal/sandbox-profiles${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      ...headers,
      ...serviceAuthHeaders('xyne-claw-auth', method, url),
      'content-type': 'application/json',
    },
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
    if (userErrors.includes(res.status)) {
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

/**
 * A profile switched on or off for `actorUserId`, with their passkey for exactly that (`passkey`: the header's value as
 * their browser sent it, unchanged). claw-auth checks they are an org admin, and a member of the profile's workspace;
 * its data plane checks the passkey.
 */
export async function setClawSandboxProfileEnabled(
  key: string,
  body: { enabled: boolean; workspaceId: string; actorUserId: string },
  passkey: string
): Promise<void> {
  // a refused passkey (403) is theirs to give again: passed through with claw-auth's words too
  await call('POST', `/${encodeURIComponent(key)}/enabled`, body, { [CLAW_ADMIN_PASSKEY_HEADER]: passkey }, [
    ...USER_ERRORS,
    403,
  ]);
}
