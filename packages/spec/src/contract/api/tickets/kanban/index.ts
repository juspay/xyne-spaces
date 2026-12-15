import { route } from '../../../../core/api-route.js';
import { claw } from '../claw/index.js';

// ── The dashboard's Kanban board counts (/tickets/kanban/...) ──
// The same bodies and answers as Claw's twins (/tickets/claw/kanban/...). Group names are user
// names, statuses, priorities and form-field values: plaintext, except a STRING field's text
// (`displayText`, encrypted).

/** `/tickets/kanban`. Key order is the mount order. */
export const kanban = route('/kanban', {
  /** Ticket counts per column for the active view, filters and grouping; a desk view names its channel. */
  counts: {
    method: 'POST',
    path: '/counts',
    body: claw.kanbanCounts.body,
    response: claw.kanbanCounts.response,
  },
  /** The same counts over the tickets one SDLC track holds (a track spans boards). */
  trackCounts: {
    method: 'POST',
    path: '/track-counts',
    body: claw.kanbanTrackCounts.body,
    response: claw.kanbanTrackCounts.response,
  },
});
