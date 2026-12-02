import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// Google Drive import OAuth (the knowledge base's Drive import). Starting needs a login; the
// callback is public and bound to the single-use, server-issued `state` (checked by the
// controller), and always answers by sending the browser back to the app.

/** `/drive`: the Drive import's OAuth. */
export const drive = route('/drive', {
  /** Starts the Drive authorization: Google's consent URL for the caller. */
  googleInit: {
    method: 'POST',
    path: '/oauth/google/init',
    /** `platform: 'electron'` or web; `returnPath` is kept only when it is a path on the app. */
    body: z.object({ platform: z.unknown().optional(), returnPath: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), authUrl: z.string() }),
  },
  /** Google's redirect back: stores the Drive credentials, then sends the browser to the app (success or error in the query). */
  googleCallback: {
    method: 'GET',
    path: '/oauth/google/callback',
    query: z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() }),
    redirect: true,
    response: z.never(),
  },
});
