import { systemAppRequest } from '@/bypassAcl/systemAppServices';
import { runInRequestContext, type AppSubject } from '@/database/tenant/context';
import type { SystemAppName } from './systemApps';

/**
 * Run `fn` as a system app, about one subject (a call, a flow run, …).
 *
 * Not a bypass: it opens a request context for the app's user, so every query inside goes through
 * the table ACLs like an HTTP request does. The context carries the app (its scopes, `system`) and
 * the subject; the rules that grant a system scope reach only rows related to that subject
 * (database/acl/app-principal.ts). Rows `fn` writes should name the app's user (`appUserId`) as
 * sender / creator.
 *
 * `subject` must come from trusted job data (a queue payload, a row already loaded), never from a
 * request body. For work a person triggers, check that person's access to the subject first.
 *
 * Throws SystemAppUnavailableError (bypassAcl/systemAppServices.ts) when the app is not installed
 * in the workspace or its user cannot act there: nothing runs.
 */
export async function runAsApp<T>(
  opts: { app: SystemAppName; workspaceId: string; subject: AppSubject },
  fn: (app: { appUserId: string }) => Promise<T>,
): Promise<T> {
  const { req, appUserId } = await systemAppRequest(opts);
  return runInRequestContext(req, () => fn({ appUserId }));
}
