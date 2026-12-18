import { runComposeTemplate, runExtractors } from '@xyne/transform';
import { api, EXTRACTORS, isComposeTemplateName, type ExtractorName } from '@xyne/spec';
import type { ZodError } from 'zod';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { s2sKey } from './s2sKey';

// The transformer: the encryption service's EXTRACTOR_URL (XYNE-67075). It decrypts, then sends
// the plaintext here for @xyne/transform to extract facts (transform-request for client-encrypted
// writes, derive-facts for tx.read / readFacts) or compose a value, and encrypts what comes back.
// Served only by a backend started with TRANSFORMER_ONLY=true (transformer.ts), never by the API
// backend: `enabled` keeps them out of the routes file's mount. The private
// apps/encryption-extractor serves the same API from the same package.

const options = { checks: { s2sKey }, enabled: () => config.transformerOnly };

const knownExtractors = new Set<string>(EXTRACTORS);
const isExtractItem = (item: unknown): item is { text: string; extractors: ExtractorName[] } => {
  const { text, extractors } = (item ?? {}) as { text?: unknown; extractors?: unknown };
  return (
    typeof text === 'string' &&
    Array.isArray(extractors) &&
    extractors.every((name): name is ExtractorName => typeof name === 'string' && knownExtractors.has(name))
  );
};

/**
 * POST /internal/content/extract-batch: `{ items: [{ text, extractors }] }` → `{ results: [<facts
 * per item, in order>] }`: all of a request's values in one call. A bad item fails the whole
 * call, naming its `index`.
 */
export const internalContentExtractBatch = controller(api.internal.contentExtractBatch, options, async ({ body }) => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items)) {
    throw new ContractError(400, { error: 'Bad request', message: 'items must be an array' });
  }
  const index = items.findIndex(item => !isExtractItem(item));
  if (index !== -1) {
    throw new ContractError(400, {
      error: 'Bad request',
      message: `items[${index}]: text must be a string and extractors known extractor names`,
      index,
    });
  }
  const valid = items as { text: string; extractors: ExtractorName[] }[];
  return { results: valid.map(({ text, extractors }) => runExtractors(text, extractors)) };
});

/**
 * POST /internal/content/compose-batch: the
 * transformer the encryption service calls with decrypted inputs to build a value the backend
 * stores but cannot build itself (a forward's XML; see COMPOSE_TEMPLATES).
 * `{ items: [{ template, inputs }] }` → `{ results: [<built value per item, in order>] }`. A bad
 * item fails the whole call, naming its `index`; the message names the template or the input
 * path, never a value.
 */
export const internalContentComposeBatch = controller(api.internal.contentComposeBatch, options, async ({ body }) => {
  const { items } = (body ?? {}) as { items?: unknown };
  if (!Array.isArray(items)) {
    throw new ContractError(400, { error: 'Bad request', message: 'items must be an array' });
  }
  const results: string[] = [];
  for (const [index, item] of items.entries()) {
    const { template, inputs } = (item ?? {}) as { template?: unknown; inputs?: unknown };
    if (!isComposeTemplateName(template)) {
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: unknown compose template`, index });
    }
    let built: string;
    try {
      built = await runComposeTemplate(template, inputs);
    } catch (error) {
      // The input paths of a shape mismatch; otherwise the template refused inputs of the
      // right shape (a forward edit of content that is not a forward). Never the error's own
      // message: it could quote an input.
      // Checked by shape, not instanceof: @xyne/shared's zod may be another module instance.
      const issues = (error as Partial<ZodError> | null)?.name === 'ZodError' ? (error as ZodError).issues : undefined;
      const message = issues
        ? `inputs do not match template ${template} (${issues.map(issue => issue.path.join('.') || '(root)').join(', ')})`
        : `template ${template} cannot be built from these inputs`;
      throw new ContractError(400, { error: 'Bad request', message: `items[${index}]: ${message}`, index });
    }
    results.push(built);
  }
  return { results };
});
