import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FlowContext } from '../FlowContext';

vi.mock('./WidgetPreview', async () => {
  const { createContext } = await vi.importActual<typeof import('react')>('react');
  return { WidgetPreview: () => null, InsideWidgetPreviewContext: createContext(false) };
});
vi.mock('../../../hooks/useAgentProgress', () => ({ useAgentProgress: () => ({ agents: [] }) }));
vi.mock('../../ui/MessageBubble/MarkdownMessageRenderer', () => ({
  MarkdownMessageRenderer: () => null,
}));
vi.mock('../../../utils/markdownComponents', () => ({ createMarkdownComponents: () => ({}) }));

const { PlanNode } = await import('./PlanNode');
const { ButtonNode } = await import('./ButtonNode');

const flow = {
  state: { values: {}, submitting: false, loadingComponentIds: [] },
  executeAction: vi.fn(),
  validateAllFields: vi.fn(() => true),
  isSubmitting: false,
  updateFieldValue: vi.fn(),
  conversationId: 'c1',
  messageId: 'm1',
} as unknown as React.ContextType<typeof FlowContext>;

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(<FlowContext.Provider value={flow}>{element}</FlowContext.Provider>);

const LONG_TITLE =
  'Migrate every billing service to the new ledger and retire the old reconciliation jobs';
const LONG_DESC = Array.from(
  { length: 12 },
  (_, i) => `Sentence ${i + 1} explains what changes and why.`,
).join(' ');

const plan = (phase: 'proposed', extra: Record<string, unknown> = {}) => ({
  id: 'plan',
  type: 'plan',
  props: {
    phase,
    title: LONG_TITLE,
    desc: LONG_DESC,
    todos: [{ id: 't1', text: 'Drop the old reconciliation tables', included: true }],
    ...extra,
  },
});

describe('approval cards before the decision', () => {
  it('shows the whole plan title and description, uncut', () => {
    const html = render(<PlanNode node={plan('proposed') as never} />);
    expect(html).toContain(LONG_TITLE);
    expect(html).toContain(LONG_DESC);
    expect(html).not.toContain('line-clamp-2');
    const titleSpan = html.slice(
      html.lastIndexOf('<span', html.indexOf(LONG_TITLE)),
      html.indexOf(LONG_TITLE),
    );
    expect(titleSpan).not.toContain('truncate');
    expect(titleSpan).toContain('wrap-break-word');
  });

  it('keeps a destructive button red', () => {
    const html = render(
      <ButtonNode
        node={
          {
            id: 'b',
            type: 'button',
            props: { label: 'Delete branch', variant: 'destructive', action: 'x' },
          } as never
        }
      />,
    );
    expect(html).toContain('text-destructive');
    expect(html).toContain('bg-destructive/10');
  });

  it('leaves other buttons neutral', () => {
    const html = render(
      <ButtonNode
        node={
          {
            id: 'b',
            type: 'button',
            props: { label: 'Later', variant: 'secondary', action: 'x' },
          } as never
        }
      />,
    );
    expect(html).not.toContain('text-destructive');
  });
});
