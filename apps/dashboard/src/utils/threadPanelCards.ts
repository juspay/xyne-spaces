import type { ReactNode } from 'react';

export type PanelCardKind = 'code' | 'diff' | 'table' | 'chart' | 'diagram' | 'canvas';

export interface PanelCardRef {
  key: string;
  kind: PanelCardKind;
  title: string;
}

export interface PanelCard extends PanelCardRef {
  render: () => ReactNode;
}

type PanelCardOpener = (conversationId: string, card: PanelCardRef) => boolean;

const MAX_KEPT_CARDS = 50;
const CANVAS_KEY_PREFIX = 'canvas:';
const CANVAS_ID = /^[A-Za-z0-9-]{8,64}$/;

const cards = new Map<string, PanelCard>();
const openers: PanelCardOpener[] = [];

const keepCard = (card: PanelCard): void => {
  cards.delete(card.key);
  cards.set(card.key, card);
  if (cards.size <= MAX_KEPT_CARDS) return;
  const oldest = cards.keys().next().value;
  if (oldest !== undefined) cards.delete(oldest);
};

export const diagramCardKey = (messageId: string, source: string): string => {
  let hash = 5381;
  for (let index = 0; index < source.length; index++) {
    hash = ((hash << 5) + hash + source.charCodeAt(index)) | 0;
  }
  return `${messageId}:diagram:${(hash >>> 0).toString(36)}`;
};

export const getPanelCard = (key: string): PanelCard | undefined => cards.get(key);

export const registerPanelCardOpener = (opener: PanelCardOpener): (() => void) => {
  openers.push(opener);
  return (): void => {
    const index = openers.lastIndexOf(opener);
    if (index !== -1) openers.splice(index, 1);
  };
};

const offerToThreadPanel = (conversationId: string, ref: PanelCardRef): boolean =>
  [...openers].reverse().some(opener => opener(conversationId, ref));

export const openCardInThreadPanel = (conversationId: string, card: PanelCard): boolean => {
  const accepted = offerToThreadPanel(conversationId, {
    key: card.key,
    kind: card.kind,
    title: card.title,
  });
  if (accepted) keepCard(card);
  return accepted;
};

export const canvasIdOfCard = (card: PanelCardRef): string | null => {
  if (card.kind !== 'canvas' || !card.key.startsWith(CANVAS_KEY_PREFIX)) return null;
  const canvasId = card.key.slice(CANVAS_KEY_PREFIX.length);
  return CANVAS_ID.test(canvasId) ? canvasId : null;
};

export const openCanvasInThreadPanel = (
  conversationId: string,
  canvasId: string,
  title: string | undefined,
): boolean =>
  CANVAS_ID.test(canvasId) &&
  offerToThreadPanel(conversationId, {
    key: `${CANVAS_KEY_PREFIX}${canvasId}`,
    kind: 'canvas',
    title: title?.trim() || 'Canvas',
  });
