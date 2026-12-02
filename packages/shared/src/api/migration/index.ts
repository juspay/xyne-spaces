import { route } from '../../enc-contracts/api-route.js';
import { admin } from './admin/index.js';
import { cleanup } from './cleanup/index.js';
import { confluence } from './confluence/index.js';
import { jira } from './jira/index.js';
import { roleFrameworkBackfill } from './role-framework-backfill/index.js';
import { slackMigration } from './slack-migration/index.js';
import { userActivation } from './user-activation/index.js';
import { usersDataMigration } from './users-data-migration/index.js';
import { vespaWorkspaceBackfill } from './vespa-workspace-backfill/index.js';
import { whatsapp } from './whatsapp/index.js';

// ─── Migration tools (/migration/...): dashboard login, mounted only where migration routes are
// ─── on (the migration server, MIGRATION_ROUTES_ENABLED). Each area's own admin grant.
// Still on Express (migration/index.ts): the Slack migration bot's callbacks, which verify Slack's
// signature over the raw body, and the routes where the backend holds imported content as plain
// text (fetched from Jira, Confluence or Slack with the backend's credentials, or parsed from an
// uploaded WhatsApp archive), which stay as they were.

/** `/migration`. Key order is the mount order. */
export const migration = route('/migration', {
  admin,
  cleanup,
  confluence,
  jira,
  whatsapp,
  slackMigration,
  roleFrameworkBackfill,
  vespaWorkspaceBackfill,
  userActivation,
  usersDataMigration,
});
