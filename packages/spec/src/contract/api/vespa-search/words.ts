import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

/** Text searched for, `min` to `max` characters when readable; sealed, its ciphertext (up to 3 bytes a character, in base64). */
export const searchWords = (max: number, min = 0) =>
  unreadableString(
    z
      .string()
      .trim()
      .min(min)
      .max(max * 6 + 100)
      .refine((value) => value.startsWith('ENC:') || value.length <= max, `at most ${max} characters`),
  );
