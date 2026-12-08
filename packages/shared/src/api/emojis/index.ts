import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Custom emojis (/emojis): reads, the upload, the image stream and delete ──

const emoji = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  createdAt: z.string(),
  createdBy: z.string(),
  creator: z.object({ id: z.string(), name: z.string(), email: z.string(), picture: z.string().nullable() }).nullable(),
});

/** `/emojis`: custom emojis. Key order is the mount order. */
export const emojis = route('/emojis', {
  list: {
    method: 'GET',
    path: '',
    response: z.object({ success: z.literal(true), emojis: z.array(emoji) }),
  },
  /** Upload a custom emoji (multipart `file`, an image up to 256 KB, and `name`); answers 201. */
  create: {
    method: 'POST',
    path: '',
    // A multipart text field, checked by the handler.
    body: z.object({ name: z.unknown().optional() }).optional(),
    response: z.object({ success: z.literal(true), message: z.string(), emoji }),
  },
  /** The emoji's image (inline-safe headers); refusals are JSON `{ error }`. */
  stream: {
    method: 'GET',
    path: '/:emojiId/stream',
    params: z.object({ emojiId: z.string() }),
    response: z.never(),
    file: true,
  },
  get: {
    method: 'GET',
    path: '/:emojiId',
    params: z.object({ emojiId: z.string().min(1) }),
    response: z.object({ success: z.literal(true), emoji }),
  },
  delete: {
    method: 'DELETE',
    path: '/:emojiId',
    params: z.object({ emojiId: z.string().min(1) }),
    response: z.object({ success: z.literal(true), message: z.string() }),
  },
});
