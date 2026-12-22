import { route } from '../../../core/api-route.js';
import { migrateTicketsXyneid } from './migrate-tickets-xyneid/index.js';
import { boardConfigCopy } from './board-config-copy/index.js';
import { gmailWatchRenewal } from './gmail-watch-renewal/index.js';
import { callRoutingBackfill } from './call-routing-backfill/index.js';
import { canvasMigration } from './canvas-migration/index.js';
import { ticketTitleBackfill } from './ticket-title-backfill/index.js';

// ── Admin tools (/admin/...): one-off backfills and workspace administration. ──

/** `/admin`: the admin tools, one child per tool. Key order is the mount order. */
export const admin = route('/admin', {
  migrateTicketsXyneid,
  boardConfigCopy,
  gmailWatchRenewal,
  callRoutingBackfill,
  canvasMigration,
  ticketTitleBackfill,
});
