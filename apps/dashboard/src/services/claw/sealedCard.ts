import { useEffect, useState } from 'react';
import type { FlowDefinition } from '@xyne/shared';
import {
  hasSealedText,
  openSealedTexts,
  withoutSealedTexts,
} from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { visibleText } from '../../../../../packages/xyne-claw-shared/src/flow/job-approval';
import { AGENT_CARD_APPROVE, AGENT_EDITS_KEY } from './agentDraftPrompt';
import { openClawRunText } from './clawRequest';

/** Where a card's sealed texts (`sealed:r_…`) were written: the agent's slug and the conversation. */
export interface CardOrigin {
  agent?: string | undefined;
  conversation?: string | undefined;
}

const LOADING = 'Loading…';

/** `value` with the texts this browser can open; the rest stay sealed. */
export const openCardTexts = <T>(
  { agent, conversation }: CardOrigin,
  value: T,
  show?: (text: string) => string,
): Promise<T> =>
  agent && conversation
    ? openSealedTexts(value, markers => openClawRunText(agent, conversation, markers, true), show)
    : Promise.resolve(value);

/**
 * `value` as a card shows it, its sealed texts opened here. What a click submits and signs stays the
 * sealed value. `ready` turns true once, when they are open or can't be.
 */
export function useOpenedCard<T>(origin: CardOrigin, value: T): { shown: T; ready: boolean } {
  const { agent, conversation } = origin;
  const sealed = hasSealedText(value);
  const key = sealed ? JSON.stringify([agent, conversation, value]) : '';
  const [opened, setOpened] = useState<{ key: string; json: string } | null>(null);
  useEffect(() => {
    if (!key) return;
    let current = true;
    const from = (JSON.parse(key) as [unknown, unknown, T])[2];
    void openCardTexts({ agent, conversation }, from, visibleText)
      .catch(() => from)
      .then(texts => {
        if (current) setOpened({ key, json: JSON.stringify(withoutSealedTexts(texts)) });
      });
    return (): void => {
      current = false;
    };
  }, [key, agent, conversation]);
  const json = opened && opened.key === key ? opened.json : null;
  if (!sealed) return { shown: value, ready: true };
  if (json === null) return { shown: withoutSealedTexts(value, LOADING), ready: false };
  return { shown: JSON.parse(json) as T, ready: true };
}

const slugOrId = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

export const cardOrigin = (flow: Pick<FlowDefinition, 'data'>): CardOrigin => ({
  agent: slugOrId(flow.data?.['agentSlug']),
  conversation:
    slugOrId(flow.data?.['runConversationId']) ?? slugOrId(flow.data?.['conversationId']),
});

/**
 * Approving a drafted agent whose card holds a sealed description sends it opened, as an edit:
 * the agent is created with the words the person read.
 */
export async function withOpenedDescription(
  flow: FlowDefinition,
  actionId: string,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (actionId !== AGENT_CARD_APPROVE) return values;
  const props = flow.components.find(component => component.type === 'agent')?.props as
    | { agent?: { description?: string } }
    | undefined;
  const drafted = props?.agent?.description;
  if (!hasSealedText(drafted)) return values;
  const { description: typed, ...edits } = (values[AGENT_EDITS_KEY] ?? {}) as {
    description?: string;
  };
  const shown = [undefined, withoutSealedTexts(drafted), withoutSealedTexts(drafted, LOADING)];
  const description = shown.includes(typed)
    ? await openCardTexts(cardOrigin(flow), drafted)
    : typed;
  return {
    ...values,
    [AGENT_EDITS_KEY]: { ...edits, ...(hasSealedText(description) ? {} : { description }) },
  };
}
