import { defaultSchema } from 'rehype-sanitize';

/**
 * rehype-sanitize's schema without `<picture>`: its sources name images of their own, which `AnswerImage`
 * never sees. The `<img>` inside one stays.
 */
export const markdownSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter(tag => tag !== 'picture' && tag !== 'source'),
};
