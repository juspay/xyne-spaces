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
const type = (el: HTMLTextAreaElement, text: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const saveButton = (): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Save')!;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(() => act(() => root.unmount()));

describe('BehaviourTextDialog', () => {
  const onSave = vi.fn();
  const dialog = (value: string, open = true, saving = false): ReactElement => (
    <BehaviourTextDialog
      open={open}
      onOpenChange={vi.fn()}
      title=''
      description=''
      label=''
      placeholder=''
      testId='t'
      value={value}
      saving={saving}
      onSave={onSave}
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

  it('keeps what was typed when the save is refused, and is filled again when it opens', () => {
    show(dialog('Plan first.'));
    type(box(), 'Plan twice.');
    // The page shows the new text while it saves, and the stored one again after.
    show(dialog('Plan twice.'));
    show(dialog('Plan first.'));
    expect(box().value).toBe('Plan twice.');
    act(() => saveButton().click());
    expect(onSave).toHaveBeenLastCalledWith('Plan twice.');
    show(dialog('Plan first.', false));
    show(dialog('Plan first.'));
    expect(box().value).toBe('Plan first.');
  });

  it('takes no typing while it saves', () => {
    show(dialog('Plan first.', true, true));
    expect(box().readOnly).toBe(true);
  });

  it('saves nothing over a text that changed since it opened', () => {
    onSave.mockClear();
    show(dialog('Plan first.'));
    type(box(), 'Plan twice.');
    show(dialog('Plan last.'));
    act(() => saveButton().click());
    expect(onSave).not.toHaveBeenCalled();
    expect(box().value).toBe('Plan twice.');
  });
});

describe('StructuredOutputDialog', () => {
  const dialog = (outputFormat: object, onSave = vi.fn(), rest = {}): ReactElement => {
    const behaviour = readBehaviourDraft({ outputFormat, ...rest });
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

  it('keeps what was typed in each format, and after a refused save', () => {
    const stored = { type: 'markdown', template: '# Title' };
    const onSave = vi.fn();
    show(dialog(stored));
    type(template(), '# Other');
    act(() => select.change('json'));
    type(template(), '{{title}}');
    act(() => select.change('markdown'));
    expect(template().value).toBe('# Other');
    act(() => select.change('json'));
    expect(template().value).toBe('{{title}}');
    act(() => select.change('markdown'));
    show(dialog({ type: 'markdown', template: '# Other' }));
    show(dialog(stored, onSave));
    expect(template().value).toBe('# Other');
    show(dialog(stored, onSave, { planMode: true }));
    act(() => saveButton().click());
    expect(onSave).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('These settings changed since you opened them');
  });

  it('takes no typing while it saves', () => {
    const behaviour = readBehaviourDraft({ outputFormat: { type: 'json', schema: {} } });
    show(
      <StructuredOutputDialog
        open
        saving
        behaviour={behaviour}
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    const fields = [...document.querySelectorAll<HTMLTextAreaElement>('textarea, input')];
    expect(fields.map(f => f.readOnly)).toEqual([true, true, true]);
  });

  it("sends a template that couldn't be opened back as its marker", () => {
    const onSave = vi.fn();
    show(dialog({ type: 'markdown', template: marker }, onSave));
    expect([template().value, template().readOnly]).toEqual(['', true]);
    act(() => saveButton().click());
    expect(onSave.mock.lastCall![0]).toMatchObject({ outputTemplate: marker });
  });
});
