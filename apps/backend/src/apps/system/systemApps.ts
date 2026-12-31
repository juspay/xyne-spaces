/**
 * System apps: Xyne's own background actors (call summaries, automations), modelled as apps so
 * they act as their own user under the table ACLs instead of bypassing them.
 *
 * Seeded directly (not created from the dashboard):
 *   apps                       name = key below, scope = 'SYSTEM', createdBy = the bot user,
 *                              signingSecret = a placeholder that decrypt() rejects (no tokens)
 *   installed_apps             one per workspace, userId = the existing bot user
 *   installed_app_permissions  the app's scopes, APPROVED
 *
 * They hold system scopes (database/acl/app-principal.ts), which grant access only to the run's
 * subject. Code reaches them through runAsApp (apps/system/runAsApp.ts).
 */

/** apps.scope of a system app. External apps are 'ORG' or 'GLOBAL'. */
export const SYSTEM_APP_SCOPE = 'SYSTEM';

export const SYSTEM_APPS = {
  'xyne-automatic': { botEmail: 'xyne-automatic@bot.xyne.ai' },
  automations: { botEmail: 'automations@bot.xyne.ai' },
} as const;

export type SystemAppName = keyof typeof SYSTEM_APPS;

export function isSystemApp(app: { scope: string } | null | undefined): boolean {
  return app?.scope === SYSTEM_APP_SCOPE;
}

/** Names a dashboard-created app may not take (case-insensitive, after slugging). */
export function isReservedAppName(name: string): boolean {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return Object.prototype.hasOwnProperty.call(SYSTEM_APPS, slug);
}
