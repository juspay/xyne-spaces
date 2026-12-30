import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FlowContext } from '../FlowContext';

vi.mock('./WidgetPreview', async () => {
  const { createContext } = await vi.importActual<typeof import('react')>('react');
  return { InsideWidgetPreviewContext: createContext(false), WidgetPreview: () => null };
});
vi.mock('../../../hooks/useCopyButton', () => ({
  useCopyButton: () => ({ copied: false, copy: () => {} }),
}));
vi.mock('./useDiffsTheme', () => ({ DIFFS_TYPOGRAPHY: '', useDiffsTheme: () => ({}) }));
vi.mock('@pierre/diffs/react', () => ({ File: () => null }));

import { PrApprovalNode } from './PrApprovalNode';
import { CodeNode } from './CodeNode';

const flow = {
  state: { values: {}, submitting: false },
  executeAction: vi.fn(),
} as unknown as React.ContextType<typeof FlowContext>;

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(<FlowContext.Provider value={flow}>{element}</FlowContext.Provider>);

describe('PR approval card buttons', () => {
  it('puts Deny first and Approve last, as the primary button', () => {
    const html = render(
      <PrApprovalNode
        node={{
          id: 'pr',
          type: 'pr_approval',
          props: { phase: 'pending', title: 'Merge #12', url: 'https://github.com/x/y/pull/12' },
        }}
      />,
    );
    const deny = html.indexOf('pr_approval_deny');
    const approve = html.indexOf('pr_approval_approve');
    expect(deny).toBeGreaterThan(-1);
    expect(approve).toBeGreaterThan(deny);
  });
});

describe('code card body height', () => {
  const code = (lines: number): string =>
    Array.from({ length: lines }, (_, index) => `line ${index}`).join('\n');

  it('caps a long file at the folded height until it is expanded', () => {
    const html = render(<CodeNode node={{ id: 'c', type: 'code', props: { code: code(40) } }} />);
    expect(html).toContain('max-height:256px');
    expect(html).toContain('Show all 40 lines');
  });

  it('lets a short file grow up to the expanded height', () => {
    const html = render(<CodeNode node={{ id: 'c', type: 'code', props: { code: code(5) } }} />);
    expect(html).toContain('max-height:560px');
    expect(html).not.toContain('Show all');
  });
});
