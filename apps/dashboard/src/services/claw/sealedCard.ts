import { useCallback, useEffect, useState } from 'react';
import type { FlowDefinition } from '@xyne/shared';
import {
  hasSealedText,
  openSealedTexts,
  withoutSealedTexts,
} from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { visibleText } from '../../../../../packages/xyne-claw-shared/src/flow/job-approval';
import { AGENT_CARD_APPROVE, AGENT_EDITS_KEY } from './agentDraftPrompt';
import { approveClawDevice, ClawDeviceSigningError, signedInPasskeyUser } from './clawDevice';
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

export interface OpenedCard<T> {
  shown: T;
  /** Turns true once, when the texts are open or can't be. */
  ready: boolean;
  /** Every text is on the card, so it can be approved. */
  allShown: boolean;
  /** From a click: approves this browser when it has to and opens the texts. Null, or why they stay shut. */
  show: () => Promise<string | null>;
}

/**
 * `value` as a card shows it, its sealed texts opened here. What a click submits and signs stays the
 * sealed value.
 */
export function useOpenedCard<T>(origin: CardOrigin, value: T): OpenedCard<T> {
  const { agent, conversation } = origin;
  const sealed = hasSealedText(value);
  const key = sealed ? JSON.stringify([agent, conversation, value]) : '';
  const [opened, setOpened] = useState<{ key: string; json: string; all: boolean } | null>(null);
  const open = useCallback(async (): Promise<{ key: string; json: string; all: boolean }> => {
    const from = (JSON.parse(key) as [unknown, unknown, T])[2];
    const texts = await openCardTexts({ agent, conversation }, from, visibleText).catch(() => from);
    return { key, json: JSON.stringify(withoutSealedTexts(texts)), all: !hasSealedText(texts) };
  }, [key, agent, conversation]);
  useEffect(() => {
    if (!key) return;
    let current = true;
    void open().then(now => {
      // A click may have opened them meanwhile.
      if (current) setOpened(before => (before?.key === key && before.all ? before : now));
    });
    return (): void => {
      current = false;
    };
  }, [key, open]);
  const show = useCallback(async (): Promise<string | null> => {
    const refused = await approveClawDevice(signedInPasskeyUser());
    if (refused) return new ClawDeviceSigningError(refused).message;
    const now = await open();
    setOpened(now);
    return now.all ? null : "Couldn't open this card's text. Try again.";
  }, [open]);
  if (!sealed) return { shown: value, ready: true, allShown: true, show };
  if (opened?.key !== key) {
    return { shown: withoutSealedTexts(value, LOADING), ready: false, allShown: false, show };
  }
  return { shown: JSON.parse(opened.json) as T, ready: true, allShown: opened.all, show };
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
