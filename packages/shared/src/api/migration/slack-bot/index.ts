import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Slack migration bot (/migration/slack/...): Slack calls these, no login. Each checks
// Slack's signature over the form body exactly as sent (the controller reads the raw bytes).
// Answers are always 200 in Slack's own format; a refused signature is `{ error }`.

/** `/migration/slack`. Key order is the mount order. */
export const slackBot = route('/slack', {
  /**
   * A slash command (`/sync`, `/sync-jiraffe`, `/sync-participants`, `/sync-pinned-messages`,
   * `/sync-dm`): an ephemeral message to the caller, or nothing once its modal is open.
   */
  command: {
    method: 'POST',
    path: '/command',
    response: z.object({ response_type: z.literal('ephemeral'), text: z.string() }).optional(),
  },
  /** A modal submission: close the modal, or show errors on its fields. */
  interactive: {
    method: 'POST',
    path: '/interactive',
    response: z.object({
      response_action: z.enum(['clear', 'errors']),
      errors: z.record(z.string(), z.string()).optional(),
    }),
  },
});
