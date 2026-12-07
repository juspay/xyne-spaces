import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';
import { createSdlcTrackSchema, listSdlcEntityLinksSchema } from '../../sdlc.js';

// ─── SDLC Claw tools (/sdlc/claw/...): the routes that answer sealed text. ─────────────────
// The rest of /sdlc/claw stays on its Express router (routes/sdlcClaw.ts), mounted after this.
// A track's description is stored sealed, and a link's `otherName` can be a sealed title (a
// canvas, a call): those fields are `unreadableString()` and the framework opens them.

const ok = z.literal(true);

/** A track as the hub service answers it; its other fields pass through. */
const track = z.looseObject({ description: unreadableString().nullable().optional() });

export const sdlcClaw = route('/claw', {
  /** The links of one entity, both directions, with the other end's name. */
  listEntityLinks: {
    method: 'POST',
    path: '/entity-links/list',
    body: listSdlcEntityLinksSchema,
    response: z.object({
      success: ok,
      links: z.array(z.looseObject({ otherName: unreadableString().nullable() })),
    }),
  },
  /** A hub's tracks, with their folders. */
  listTracks: {
    method: 'POST',
    path: '/tracks/list',
    body: z.looseObject({ channelId: z.unknown().optional() }),
    response: z.object({ success: ok, tracks: z.array(track) }),
  },
  /** Creates a track in a hub: answers 201. */
  createTrack: {
    method: 'POST',
    path: '/tracks',
    body: createSdlcTrackSchema,
    response: z.object({ success: ok, track }),
  },
});
