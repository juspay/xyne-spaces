import { isInstallWebhookHostAllowed } from './appUrlResolver';
import { repositories } from '@/database/repositories';
import { AuthProvider, isHttpsWebhookUrl, UserType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { encrypt, decrypt } from '@/services/encryptionService';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { isValidUrl } from '@/utils/urlUtils';
import { db } from '@/database/client';
import { findOrCreateAppBotOrgMember } from '@/bypassAcl/workspace/utils';
import { claimAppSigningSecret } from '@/bypassAcl/appServices';
import { syncInstalledCommandsTx } from '@/bypassAcl/transactions/appUtils';
import { isSpacesAppClawAgent } from '@/services/clawAgentService';

/**
 * Install an external app
 *
 * @param appId - The ID of the external app to install
 * @param workspaceId - The workspace ID to install the app in
 * @returns The created installed app entry
 */
/**
 * Sync a workspace's installed command snapshot with the app's current commands.
 * Upserts each template command (matched by sourceCommandId) and removes installed commands
 * whose template source no longer exists. Used on both install and Update.
 */
async function syncInstalledCommands(installedAppId: string, appId: string, workspaceId: string): Promise<void> {
  // One transaction so the install never ends up with a half-synced command snapshot if the
  // process dies mid-loop (partial create/update/delete).
  await syncInstalledCommandsTx(appId, installedAppId, workspaceId);
}

/**
 * The webhook URL an install is about to be written with. A URL saved before the https-only rule
 * (the database now enforces it on every write) would fail that check, so refuse it here with a
 * message that says whose URL it is and how to fix it, instead of a database error.
 */
function assertInstallWebhookIsHttps(url: string | null | undefined, appId: string, source: 'install' | 'app'): void {
  if (url == null || url === '' || isHttpsWebhookUrl(url)) return;
  throw new Error(
    source === 'install'
      ? `Invalid webhook URL: this install's webhook (${url}) does not use https. Edit the webhook URL of the installed app to an https URL, then update again.`
      : `Invalid webhook URL: the app's webhook (${url}) does not use https. The app creator must change it to an https URL before the app can be installed or updated (app ${appId}).`,
  );
}

/**
 * Install (or Update) an app into a workspace. Each install is a version-frozen snapshot of the
 * app's commands + permissions; calling again for the same workspace performs an Update.
 */
export async function installApp(appId: string, workspaceId: string) {
  try {
    const app = await repositories.apps.findById(appId);
    if (!app) {
      throw new Error(`[INSTALL-APP] App with ID ${appId} not found`);
    }

    // App-level signing secret (lazy-generate for legacy/migrated apps that lack one). One secret
    // per app — the per-install JWT and outbound webhook HMAC are all signed with it. The write is
    // atomic (COALESCE) so concurrent first-installs can't generate competing secrets: only the
    // first writer sets it and every caller reads back the persisted (winning) value.
    let signingSecretEnc = app.signingSecret;
    if (!signingSecretEnc) {
      const fresh = await encrypt(crypto.randomBytes(32).toString('hex'));
      await claimAppSigningSecret(appId, fresh);
      // Read back whichever secret is stored now (ours, or a concurrent install's).
      const stored = await repositories.apps.findById(appId);
      signingSecretEnc = stored?.signingSecret ?? fresh;
    }
    const signingSecret = decrypt(signingSecretEnc);

    // 1. Update path — already installed IN THIS WORKSPACE (scoped via the app user's workspace,
    // since installs have no workspaceId column). Re-mint token, re-sync commands + permissions, bump version.
    const existingInstallation = await repositories.installedApps.findFirst({
      where: { appId, user: { workspaceId } },
    });
    if (existingInstallation) {
      // The install's own URL wins; the app's is the fallback. Check the one that will be written.
      const updatedWebhookUrl = existingInstallation.webhookUrl ?? app.webhookUrl ?? null;
      assertInstallWebhookIsHttps(updatedWebhookUrl, appId, existingInstallation.webhookUrl != null ? 'install' : 'app');
      const jwtToken = jwt.sign({ appId, userId: existingInstallation.userId }, signingSecret, { noTimestamp: true });
      await repositories.appPermissions.syncFromAppApproved(appId, existingInstallation.id);
      await syncInstalledCommands(existingInstallation.id, appId, workspaceId);
      await repositories.installedApps.update(existingInstallation.id, {
        version: app.version,
        webhookUrl: updatedWebhookUrl,
        updatedAt: new Date(),
      });
      logger.info(`[INSTALL-APP] App ${appId} updated in workspace ${workspaceId}`);
      return { jwtToken };
    }

    // Nothing has been written yet: refuse an app whose own webhook is not https before the bot user exists.
    assertInstallWebhookIsHttps(app.webhookUrl, appId, 'app');

    // 2. New install — dedicated per-workspace app user. Email is suffixed with the workspace id
    // because OrgMember.email is globally unique, so the same app installs across workspaces/orgs.
    const botName = app.name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    const email = `${botName}-${workspaceId}@app.xyne.ai`;

    const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { orgId: true } });
    if (!workspace) {
      throw new Error(`[INSTALL-APP] Workspace ${workspaceId} not found`);
    }

    // Reuse an existing orgMember/app-user if present (idempotent — survives prior manual cleanup).
    // Resolves the app's own bot membership, not the installer's.
    const orgMember = await findOrCreateAppBotOrgMember(email, workspace.orgId);
    let appUser = await repositories.users.findByEmail(email, workspaceId);
    if (!appUser) {
      // AGENT vs APP is set once at creation; a failed lookup throws so the install can be retried.
      const userType = (await isSpacesAppClawAgent(appId)) ? UserType.AGENT : UserType.APP;
      appUser = await repositories.users.create({
        name: app.name,
        email,
        providerUserId: `xyne-app-${appId}`,
        authProvider: AuthProvider.API_KEY,
        userType,
        status: 'ACTIVE',
        workspace: { connect: { id: workspaceId } },
        orgMember: { connect: { memberId: orgMember.memberId } },
      });
    }

    // Per-install JWT, signed with the app-level secret.
    const jwtToken = jwt.sign({ appId, userId: appUser.id }, signingSecret, { noTimestamp: true });

    const now = new Date();
    const installedApp = await repositories.installedApps.create({
      appId,
      userId: appUser.id,
      workspaceId,
      webhookUrl: app.webhookUrl ?? null,
      version: app.version,
      createdAt: now,
      updatedAt: now,
    });

    await repositories.appPermissions.copyFromApp(appId, installedApp.id);
    await syncInstalledCommands(installedApp.id, appId, workspaceId);
    logger.info(`[INSTALL-APP] Installed app ${appId} (entry ${installedApp.id}) in workspace ${workspaceId}`);

    return { jwtToken };
  } catch (error) {
    logger.error(`[INSTALL-APP] Error installing app ${appId}:`, error);
    throw error;
  }
}

/**
 * Configure webhook URL for an installed app
 * 
 * @param appId - The ID of the app
 * @param webhookUrl - The webhook URL to configure
 * @returns The updated installed app entry
 */
export async function configureWebhook(appId: string, webhookUrl: string, workspaceId: string, userId?: string) {
  try {
    if (!isValidUrl(webhookUrl)) {
      throw new Error('Invalid webhook URL format');
    }
    if (!isHttpsWebhookUrl(webhookUrl)) {
      throw new Error('Invalid webhook URL: it must start with https://');
    }

    const installedApp = await repositories.installedApps.findFirst({
      where: { appId, user: { workspaceId } }
    });

    if (!installedApp) {
      throw new Error(`[CONFIGURE-WEBHOOK] Installed app with appId ${appId} not found in workspace ${workspaceId}`);
    }
    if (!(await isInstallWebhookHostAllowed(webhookUrl, installedApp.appId))) {
      // The creator may set the app's own webhook (apps.update), so a creator whose app has
      // none yet (e.g. a claw agent app) sets it here instead of failing the install. No
      // version bump: this install already gets the same URL, so it has nothing to update.
      const app = await repositories.apps.findById(appId);
      if (!userId || app?.createdBy !== userId || app.webhookUrl) {
        throw new Error('[CONFIGURE-WEBHOOK] This webhook host is reserved for the app it belongs to');
      }
      await repositories.apps.update(appId, { webhookUrl });
    }

    const updatedInstalledApp = await repositories.installedApps.update(
      installedApp.id,
      { webhookUrl: webhookUrl }
    );

    return {
      message: 'Webhook URL configured successfully',
      webhookUrl: updatedInstalledApp.webhookUrl,
    };
  } catch (error) {
    logger.error(`[CONFIGURE-WEBHOOK] Error configuring webhook for app ${appId}:`, error);
    throw error;
  }
}

/**
 * Regenerate JWT token for an installed app
 *
 * @param appId - The ID of the app
 * @returns The new JWT token
 */
export async function regenerateJwt(appId: string, workspaceId: string) {
  try {
    const app = await repositories.apps.findById(appId);
    if (!app?.signingSecret) {
      throw new Error(`[REGENERATE-JWT] App ${appId} not found or has no signing secret`);
    }

    const installedApp = await repositories.installedApps.findFirst({
      where: { appId, user: { workspaceId } }
    });

    if (!installedApp) {
      throw new Error(`[REGENERATE-JWT] Installed app with appId ${appId} not found in workspace ${workspaceId}`);
    }

    // Decrypt the app-level signing secret
    const signingSecret = decrypt(app.signingSecret);

    // Generate new JWT token
    const jwtToken = jwt.sign(
      { appId, userId: installedApp.userId },
      signingSecret,
      { noTimestamp: true }
    );

    logger.info(`[REGENERATE-JWT] Regenerated JWT for app ${appId}`);

    return {
      jwtToken: jwtToken,
    };
  } catch (error) {
    logger.error(`[REGENERATE-JWT] Error regenerating JWT for app ${appId}:`, error);
    throw error;
  }
}

/**
 * Get decrypted signing secret for an installed app
 * Only app creator or ADMIN can access this.
 *
 * @param appId - The ID of the app
 * @param userId - The ID of the user requesting the secret
 * @param isAdmin - Whether the user is an admin
 * @returns The decrypted signing secret
 */
export async function getSigningSecret(appId: string, userId: string, isAdmin: boolean) {
  try {
    // Get the app to check ownership
    const app = await repositories.apps.findById(appId);
    if (!app) {
      throw new Error(`[GET-SIGNING-SECRET] App with ID ${appId} not found`);
    }

    // Check if user is admin or app creator
    if (!isAdmin && app.createdBy !== userId) {
      throw new Error(`[GET-SIGNING-SECRET] Unauthorized: Only admin or app creator can access signing secret`);
    }

    if (!app.signingSecret) {
      throw new Error(`[GET-SIGNING-SECRET] App ${appId} has no signing secret`);
    }

    // Decrypt the app-level signing secret
    const signingSecret = decrypt(app.signingSecret);

    logger.info(`[GET-SIGNING-SECRET] Retrieved signing secret for app ${appId} by user ${userId}`);

    return {
      signingSecret: signingSecret,
    };
  } catch (error) {
    logger.error(`[GET-SIGNING-SECRET] Error retrieving signing secret for app ${appId}:`, error);
    throw error;
  }
}
