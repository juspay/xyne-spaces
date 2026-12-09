import { route } from '../../../core/api-route.js';
import { recordingPointerBackfill } from './recording-pointer-backfill/index.js';
import { formEntityValueBackfill } from './form-entity-value-backfill/index.js';
import { sdlcRepoCredentialBackfill } from './sdlc-repo-credential-backfill/index.js';
import { migrateTicketsXyneid } from './migrate-tickets-xyneid/index.js';
import { boardConfigCopy } from './board-config-copy/index.js';
import { gmailWatchRenewal } from './gmail-watch-renewal/index.js';
import { ysweetDocKeyBackfill } from './ysweet-doc-key-backfill/index.js';
import { callRoutingBackfill } from './call-routing-backfill/index.js';
import { emailReadFlagBackfill } from './email-read-flag-backfill/index.js';

// ── Admin tools (/admin/...): one-off backfills and workspace administration. ──

/** `/admin`: the admin tools, one child per tool. Key order is the mount order. */
export const admin = route('/admin', {
  recordingPointerBackfill,
  formEntityValueBackfill,
  sdlcRepoCredentialBackfill,
  migrateTicketsXyneid,
  boardConfigCopy,
  gmailWatchRenewal,
  ysweetDocKeyBackfill,
  callRoutingBackfill,
  emailReadFlagBackfill,
});
