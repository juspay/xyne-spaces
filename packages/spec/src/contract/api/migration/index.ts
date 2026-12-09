import { route } from '../../../core/api-route.js';
import { admin } from './admin/index.js';
import { cleanup } from './cleanup/index.js';
import { confluence } from './confluence/index.js';
import { jira } from './jira/index.js';
import { slackBot } from './slack-bot/index.js';
import { slackMigration } from './slack-migration/index.js';
import { userActivation } from './user-activation/index.js';
import { usersDataMigration } from './users-data-migration/index.js';
import { vespaWorkspaceBackfill } from './vespa-workspace-backfill/index.js';
import { whatsapp } from './whatsapp/index.js';

// ─── Migration tools (/migration/...): dashboard login, mounted only where migration routes are
// ─── on (the migration server, MIGRATION_ROUTES_ENABLED). Each area's own admin grant.
// Imports never hold what people wrote in plaintext. Jira, Confluence and Slack are read through
// the migration gateway (MIGRATION_GATEWAY_ENABLED): the egress proxy calls the source and
// encrypts its text, and the encryption service parses it into facts and encrypted values. A
// WhatsApp export is opened in the browser and its files uploaded client-encrypted; the
// encryption service reads the stored chat a piece at a time. The Slack migration bot's callbacks
// (slackBot) are called by Slack, without a login. Stored text is never read: the unknown-group
// backfill finds and rewrites it through the encryption service (a fact and a compose template).

/** `/migration`. Key order is the mount order. */
export const migration = route('/migration', {
  admin,
  cleanup,
  confluence,
  jira,
  whatsapp,
  slackMigration,
  slackBot,
  vespaWorkspaceBackfill,
  userActivation,
  usersDataMigration,
});
