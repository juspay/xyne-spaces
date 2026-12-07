// Contract parts: @xyne/spec (contract/types). Re-exported here so existing imports keep working; the rest is client code.
export * from '@xyne/spec/contract/types';
export * from './appliedTags.js';
export * from './vocabularies.js';

/**
 * Normalizes free-typed text into the canonical tag format: lowercased, with
 * runs of whitespace/non-alphanumeric characters collapsed into single hyphens
 * and leading/trailing hyphens trimmed. Returns '' if nothing usable remains.
 */
export const normalizeTagName = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const TAG_SCRIPT_TIMEOUT_MAX_MS = 5 * 60 * 1000;
