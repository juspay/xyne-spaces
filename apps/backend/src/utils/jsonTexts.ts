import { jsonTextTemplate, type UnreadableString } from '@xyne/spec';
import { composeBatch } from '@/services/encryption/unreadableBuilder';

/** The texts under `keys` of a sealed JSON object of texts, each sealed on its own, in order. */
export const splitJsonTexts = async (
  json: UnreadableString,
  keys: readonly string[],
  workspaceId: string,
  options: { any?: boolean } = {},
): Promise<UnreadableString[]> => {
  if (keys.length === 0) return [];
  const composed = await composeBatch(
    keys.map(key => ({ template: jsonTextTemplate, inputs: { json, key, ...options } })),
    { workspaceId },
  );
  return composed.map(result => {
    if (result.unchanged) throw new Error('jsonText: compose returned no value');
    return result.value;
  });
};
