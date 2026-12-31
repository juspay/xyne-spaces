import { describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/conversation-composer-context',
  () => ({ useConversationComposer: () => ({ suppressBubblePress: () => {} }) }),
);
jest.mock('@/src/features/chat/v2/components/conversation-composer/flow-card', () => ({
  FlowCardBody: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/src/components/ui/app-bottom-sheet', () => ({ AppBottomSheet: () => null }));
jest.mock('@gorhom/bottom-sheet', () => ({}));
jest.mock('uniwind', () => ({ useCSSVariable: () => '#111' }));

import { FlowChartMessage } from '@/src/features/chat/v2/components/conversation-composer/flow-chart-message';
import { FlowDiffMessage } from '@/src/features/chat/v2/components/conversation-composer/flow-diff-message';

const nodeCount = (): number => JSON.stringify(screen.toJSON()).split('"type"').length - 1;

const renderChart = (points: number): void => {
  render(
    <FlowChartMessage
      component={{
        type: 'chart',
        props: {
          type: 'bar',
          points: Array.from({ length: points }, (_, index) => ({ label: `p${index}`, value: 1 })),
        },
      }}
    />,
  );
  const layout = { nativeEvent: { layout: { width: 300, height: 220 } } };
  screen.UNSAFE_root.findAll(
    node => typeof node.type === 'string' && !!node.props['onLayout'],
  ).forEach(node => fireEvent(node, 'layout', layout));
};

const renderDiff = (lines: number): void => {
  const patch = Array.from({ length: lines }, (_, index) => `+line ${index}`).join('\n');
  render(<FlowDiffMessage component={{ type: 'diff', props: { path: 'a.ts', patch } }} />);
};

describe('huge cards', () => {
  it('draws a chart up to its limit and says what is missing', () => {
    renderChart(200);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    const largest = nodeCount();

    renderChart(5000);
    expect(screen.getByText('Showing the first 200 of 5000 points')).toBeTruthy();
    expect(nodeCount()).toBeLessThan(largest + 5);
  });

  it('draws a diff up to its limit and says what is missing', () => {
    renderDiff(500);
    expect(screen.getByText('+line 499')).toBeTruthy();
    expect(screen.queryByText(/Showing the first/)).toBeNull();

    renderDiff(5000);
    expect(screen.getByText('Showing the first 500 of 5000 lines')).toBeTruthy();
    expect(screen.queryByText('+line 500')).toBeNull();
  });
});
