import type { ReactNode } from 'react';
import { openCardInThreadPanel, type PanelCardKind } from '../../../utils/threadPanelCards';

interface FlowLocation {
  conversationId?: string | null | undefined;
  messageId?: string | null | undefined;
}

interface ExpandableCard {
  nodeId: string;
  kind: PanelCardKind;
  title: string;
  render: () => ReactNode;
}

export function expandIntoPanel(
  flow: FlowLocation | undefined,
  card: ExpandableCard,
  openDialog: () => void,
): void {
  const conversationId = flow?.conversationId;
  const messageId = flow?.messageId;
  const opened =
    !!conversationId &&
    !!messageId &&
    openCardInThreadPanel(conversationId, {
      key: `${messageId}:${card.nodeId}`,
      kind: card.kind,
      title: card.title,
      render: card.render,
    });
  if (!opened) openDialog();
}
