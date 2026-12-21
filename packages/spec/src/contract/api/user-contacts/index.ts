import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// The caller's own Google / Microsoft contacts, for "Add from Google/Microsoft Workspace" in the
// invite dialog. Reading and starting the OAuth need a login; the providers' callbacks are public,
// bound to the server-issued state (checked by the controller), and always answer by sending the
// browser back to the app.

const contactsProvider = z.enum(['GOOGLE', 'MICROSOFT']);
const oauthCallbackQuery = z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() });

/** `/user-contacts`: the caller's own provider contacts and their OAuth. */
export const userContacts = route('/user-contacts', {
  /** The provider the caller can import contacts from (null when their login has none). */
  provider: {
    method: 'GET',
    path: '/provider',
    response: z.object({ success: z.literal(true), provider: contactsProvider.nullable() }),
  },
  /** The caller's provider contacts; empty and `connected: false` until they grant access. */
  list: {
    method: 'GET',
    path: '',
    response: z.object({
      success: z.literal(true),
      provider: contactsProvider.nullable(),
      connected: z.boolean(),
      // The name is sealed, as in the desk contacts list (GoogleService.listContacts).
      contacts: z.array(z.object({ name: unreadableString().nullable(), email: z.string() })),
    }),
  },
  /** Starts the incremental contacts authorization: the provider's consent URL. */
  oauthInit: {
    method: 'POST',
    path: '/oauth/init',
    /** `platform: 'electron'` or web; `returnPath` is kept only when it is a safe app path. */
    body: z.object({ platform: z.unknown().optional(), returnPath: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), provider: contactsProvider, authUrl: z.string() }),
  },
  /** Google's redirect back: stores the contacts grant, then back to the app. */
  oauthGoogleCallback: {
    method: 'GET',
    path: '/oauth/google/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
  /** Microsoft's redirect back: stores the contacts grant, then back to the app. */
  oauthMicrosoftCallback: {
    method: 'GET',
    path: '/oauth/microsoft/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
});
