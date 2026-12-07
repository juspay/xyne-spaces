import { z } from 'zod';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';

/**
 * A search hit as the search core answers it (TransformedSearchResult), open past the fields that
 * can hold a sealed column: message content (`context`), ticket description (`context`), an
 * attachment's name (`title`, `searchContext.fileName`), a canvas or call title (`title`,
 * `searchContext.title`), a call's or RCA's summary (`subtitle`, `context`). Plain text in those
 * fields (a channel name, a user's name) is sent the same way.
 */
const hitText = unreadableString();

export const searchHitSchema = z.looseObject({
  title: hitText.optional(),
  subtitle: hitText.optional(),
  context: hitText.optional(),
  searchContext: z
    .looseObject({
      fileName: hitText.optional(),
      title: hitText.nullable().optional(),
    })
    .optional(),
});

/**
 * The search's answer: flat hits (`data.results`), grouped hits (`data.groups[].results`) or apps
 * (`results`); its other shapes (chunks, ids, tags) pass through as they are.
 */
export const searchAnswerSchema = z.looseObject({
  results: z.array(z.looseObject({})).optional(),
  data: z
    .looseObject({
      results: z.array(searchHitSchema).optional(),
      groups: z.array(z.looseObject({ results: z.array(searchHitSchema).optional() })).optional(),
    })
    .optional(),
});
