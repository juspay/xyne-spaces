// @vitest-environment jsdom
/** The dialogs of an agent's texts: one this browser couldn't open stays read-only, and a template stays with its format. */
import React, { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const select = vi.hoisted(() => ({ change: (_next: string): void => undefined }));
vi.mock('@/components/ui/Button/index', () => ({
  Button: ({ children, onClick, disabled }: Record<string, never>) => (
    <button onClick={onClick} disabled={disabled} data-track-category='test' data-track-name='test'>
      {children}
    </button>
  ),
}));
vi.mock('@/components/ui/Select/index', () => {
  const Part = ({ children }: { children?: ReactNode }): ReactElement => <>{children}</>;
  return {
    Select: ({ onValueChange }: { onValueChange: (next: string) => void }) => {
      select.change = onValueChange;
      return null;
    },
    SelectContent: Part,
    SelectItem: Part,
    SelectTrigger: Part,
    SelectValue: Part,
  };
});
vi.mock('@/components/ClawDeviceApproval/ClawDeviceApproval', () => ({
  ClawSealedText: () => null,
}));
vi.mock(
  '@/services/claw/behaviourConfig',
  async () => await import('../../../../../../services/claw/behaviourConfig'),
);
vi.mock('../../../shared/primitives/V2Dialog', () => ({
  V2Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <>
      {children}
      {footer}
    </>
  ),
}));

import { readBehaviourDraft } from '../../../../../../services/claw/behaviourConfig';
import { BehaviourTextDialog } from './BehaviourTextDialog';
import { StructuredOutputDialog } from './StructuredOutputDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const marker = `⟦text:t_${'a'.repeat(24)}⟧`;
let root: Root;
const show = (dialog: ReactElement): void => act(() => root.render(dialog));
const box = (): HTMLTextAreaElement => document.querySelector('textarea')!;
const template = (): HTMLTextAreaElement =>
  document.querySelector<HTMLTextAreaElement>('#behaviour-output-template')!;
const saveButton = (): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Save')!;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(() => act(() => root.unmount()));

describe('BehaviourTextDialog', () => {
  const dialog = (value: string): ReactElement => (
    <BehaviourTextDialog
      open
      onOpenChange={vi.fn()}
      title=''
      description=''
      label=''
      placeholder=''
      testId='t'
      value={value}
      saving={false}
      onSave={vi.fn()}
    />
  );

  it('shows a text and lets it be edited', () => {
    show(dialog('Plan first.'));
    expect([box().value, box().readOnly, saveButton().disabled]).toEqual([
      'Plan first.',
      false,
      false,
    ]);
  });

  it("keeps a text that couldn't be opened read-only", () => {
    show(dialog(marker));
    expect([box().value, box().readOnly, saveButton().disabled]).toEqual(['', true, true]);
  });
});

describe('StructuredOutputDialog', () => {
  const dialog = (outputFormat: object, onSave = vi.fn()): ReactElement => {
    const behaviour = readBehaviourDraft({ outputFormat });
    return (
      <StructuredOutputDialog
        open
        onOpenChange={vi.fn()}
        behaviour={behaviour}
        saving={false}
        onSave={onSave}
      />
    );
  };

  it('never takes a template along to the other format, and brings the stored one back', () => {
    show(dialog({ type: 'markdown', template: '# Title' }));
    expect(template().value).toBe('# Title');
    act(() => select.change('json'));
    expect(template().value).toBe('');
    act(() => select.change('markdown'));
    expect(template().value).toBe('# Title');
  });

  it("sends a template that couldn't be opened back as its marker", () => {
    const onSave = vi.fn();
    show(dialog({ type: 'markdown', template: marker }, onSave));
    expect([template().value, template().readOnly]).toEqual(['', true]);
    act(() => saveButton().click());
    expect(onSave.mock.lastCall![0]).toMatchObject({ outputTemplate: marker });
  });
});
