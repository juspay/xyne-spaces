import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// `/webhooks`: the providers' push notifications. No login: each notification is checked against
// the stored subscription (Microsoft's clientState). The answers are plain text, as the providers
// expect.

/** `/calendar/webhooks`. */
export const calendarWebhooks = route('/webhooks', {
  /**
   * Google Calendar: a change notification, described by the `x-goog-*` headers (checked against
   * the stored subscription). Plain-text answers: 200 `OK`, or a 4xx / 500 refusal.
   */
  googleCalendar: {
    method: 'POST',
    path: '/google-calendar',
    body: z.unknown(),
    response: z.never(),
    stream: true,
  },
  /**
   * Microsoft Graph: the subscription validation (`?validationToken=…`, echoed as text/plain), or
   * change and lifecycle notifications (`{ value: [...] }`), always acknowledged with 202 `Accepted`.
   */
  microsoftCalendar: {
    method: 'POST',
    path: '/microsoft-calendar',
    query: z.object({ validationToken: z.unknown().optional() }),
    // Read as the handler always did (any JSON; anything else is acknowledged and ignored).
    body: z.unknown(),
    response: z.never(),
    file: true,
  },
});
