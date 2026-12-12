import { z } from 'zod';

/** A comma-separated query value: 1 to `max` distinct entries (it rides in the URL). */
export const commaList = <T extends z.ZodType<string, string> = z.ZodString>(
  max: number,
  item: T = z.string().max(64) as unknown as T,
) =>
  z
    .string()
    .transform((value) => [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))])
    .pipe(z.array(item).min(1).max(max));

export const queryFlag = z.enum(['true', 'false']).transform((value) => value === 'true');

export const dateish = z.union([z.date(), z.string()]);

/** A list's page: `limit` (1 to `max`, default `fallback`) from `offset` (at most `maxOffset` when given). */
export const clawPage = (max = 500, fallback = 100, maxOffset?: number) => {
  const offset = z.coerce.number().int().min(0);
  return {
    limit: z.coerce.number().int().min(1).max(max).default(fallback),
    offset: (maxOffset ? offset.max(maxOffset) : offset).default(0),
  };
};
