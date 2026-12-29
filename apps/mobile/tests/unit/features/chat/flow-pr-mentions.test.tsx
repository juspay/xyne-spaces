import { expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { FlowJsonMessageBody as CurrentCard } from '@/src/features/chat/v2/components/conversation-composer/flow-json-message';
import { FlowJsonMessageBody as NewCard } from '@/src/features/chat/v3/rows/parts/FlowJsonMessageBody';

const mockDescription = '[@CEO](xyne://user/u1)';
const mockDrawn = jest.fn();

type Draw = (markdown: string, key: string) => ReactElement | null;
/** Draws the description as both pull request cards do: with the function the chat gives them. */
const mockCard = (props: { renderMarkdown: Draw; renderNestedMarkdown?: Draw }): unknown =>
  (props.renderNestedMarkdown ?? props.renderMarkdown)(mockDescription, 'pr-desc');
const mockMarkdown = ({ markdown }: { markdown: string }): null => {
  mockDrawn(markdown);
  return null;
};
const mockOptions = { userNames: new Map([['u1', 'Priya Shah']]) };

jest.mock('@xyne/shared', () => ({}));
jest.mock('uniwind', () => ({ useCSSVariable: () => '#111' }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/src/components/emoji-picker/emoji-picker.data', () => ({ ORDERED_EMOJIS: [] }));
jest.mock('@/src/hooks/useCustomEmojis', () => ({ useCustomEmojis: () => ({ data: [] }) }));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/conversation-composer-context',
  () => ({
    ConversationComposerContext: {},
    useConversationComposer: () => ({}),
  }),
);
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/conversation-composer-markdown-body',
  () => ({
    ConversationComposerMarkdownBody: (props: { markdown: string }) => mockMarkdown(props),
  }),
);
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-pr-message', () => ({
  FlowPrMessage: (props: never) => mockCard(props),
}));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/utils/useFlowMessageAction',
  () => ({ useFlowMessageAction: (activeFlow: unknown) => ({ activeFlow }) }),
);
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/utils/useFlowNormalizationOptions',
  () => ({ useFlowNormalizationOptions: () => mockOptions }),
);
jest.mock('@/src/features/chat/v3/rows/parts/FlowMarkdown', () => ({
  FlowMarkdown: (props: { markdown: string }) => mockMarkdown(props),
}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowPrCard', () => ({
  FlowPrCard: (props: never) => mockCard(props),
}));
jest.mock('@/src/features/chat/v3/rows/parts/useFlowMessageAction', () => ({
  useFlowMessageAction: (activeFlow: unknown) => ({ activeFlow }),
}));
jest.mock('@/src/features/chat/v3/rows/parts/useFlowNormalizationOptions', () => ({
  useFlowNormalizationOptions: () => mockOptions,
}));
jest.mock('@/src/features/chat/v3/rows/parts/flowJsonEmoji', () => ({
  getCachedCustomEmojis: () => new Map(),
  STANDARD_FLOW_EMOJIS: new Map(),
}));
jest.mock('@/src/features/chat/v3/theme/ChatRenderProvider', () => ({
  useChatRenderTokens: () => ({}),
}));
jest.mock('expo-web-browser', () => ({}));
jest.mock('@/src/config', () => ({}));
jest.mock('@/src/utils/activeWorkspace', () => ({}));
jest.mock('@/src/utils/toast', () => ({}));
jest.mock('@/src/components/ui/button', () => ({}));
jest.mock('@/src/components/chat/flow-ticket-card', () => ({}));
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-diff-message', () => ({}));
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-agent-message', () => ({}));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/flow-call-schedule-message',
  () => ({}),
);
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-chart-message', () => ({}));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/flow-mcp-suggest-message',
  () => ({}),
);
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/flow-user-question-message',
  () => ({}),
);
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/flow-approval-message',
  () => ({}),
);
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-plan-message', () => ({}));
jest.mock('@/src/features/chat/v2/components/conversation-composer/utils/htmlToMD', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowActionButtonRenderer', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowAgentCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowCallScheduleCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowChartCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowDiffCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowJsonControl', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowJsonSubmitButton', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowMcpSuggestCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowPlanCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowUserQuestionCard', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowJsonTable', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowImage', () => ({}));
jest.mock('@/src/features/chat/v3/rows/parts/FlowWriteApprovalRenderer', () => ({
  renderFlowWriteApproval: () => null,
}));

const flow = {
  components: [
    {
      type: 'pr',
      props: { title: 'Fix', status: 'created', desc: mockDescription },
    },
  ],
};

it.each([
  ['current', <CurrentCard key='v2' flow={flow} markdownStyle={{}} />],
  [
    'new',
    <NewCard
      key='v3'
      flow={flow}
      model={{ conversationId: 'c1', viewerId: 'u9' } as never}
      markdownStyle={{}}
      mine={false}
      onOpenUrl={jest.fn()}
    />,
  ],
])('shows the real name in a pull request description in the %s chat', (_chat, card) => {
  render(card);
  expect(mockDrawn.mock.calls).toEqual([['[@Priya Shah](xyne://user/u1)']]);
});
