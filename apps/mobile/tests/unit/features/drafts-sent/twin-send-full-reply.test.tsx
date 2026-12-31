/**
 * Twin "Send as is" sends the whole reply, so a reply the card or dock cut off is shown in full and
 * sent only after "Send".
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Text } from 'react-native';

import { ClampedText } from '@/src/features/drafts-sent/components/clamped-text';
import { confirmFullReply } from '@/src/features/drafts-sent/components/confirm-full-reply';

const layout = (height: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width: 300, height } },
});

const renderClamped = (onCutChange: (isCut: boolean) => void): ReturnType<typeof render> =>
  render(
    <ClampedText lines={3} className='' onCutChange={onCutChange}>
      A long reply
    </ClampedText>,
  );

describe('ClampedText', () => {
  it('reports cut when the full text is taller than what is shown', () => {
    const onCutChange = jest.fn<(isCut: boolean) => void>();
    renderClamped(onCutChange);
    const [shown, full] = screen.UNSAFE_getAllByType(Text);
    fireEvent(shown!, 'layout', layout(60));
    expect(onCutChange).not.toHaveBeenCalled();
    fireEvent(full!, 'layout', layout(140));
    expect(onCutChange.mock.calls.at(-1)).toEqual([true]);
  });

  it('reports not cut when it all fits', () => {
    const onCutChange = jest.fn<(isCut: boolean) => void>();
    renderClamped(onCutChange);
    const [shown, full] = screen.UNSAFE_getAllByType(Text);
    fireEvent(full!, 'layout', layout(40));
    fireEvent(shown!, 'layout', layout(40));
    expect(onCutChange.mock.calls.at(-1)).toEqual([false]);
  });

  it('hides the measuring copy from screen readers', () => {
    renderClamped(() => undefined);
    const full = screen.UNSAFE_getAllByType(Text)[1]!;
    expect(full.props['importantForAccessibility']).toBe('no-hide-descendants');
    expect(full.props['accessibilityElementsHidden']).toBe(true);
  });
});

describe('confirmFullReply', () => {
  type Button = { text: string; onPress?: () => void };
  const lastAlert = (spy: ReturnType<typeof jest.spyOn>) =>
    spy.mock.calls.at(-1) as unknown as [string, string, Button[], { onDismiss?: () => void }];

  it('shows the whole reply and sends only on Send', async () => {
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const answer = confirmFullReply('the whole reply');
    const [, message, buttons] = lastAlert(spy);
    expect(message).toBe('the whole reply');
    buttons.find(button => button.text === 'Send')!.onPress!();
    await expect(answer).resolves.toBe(true);
  });

  it('treats Cancel and dismissing as no', async () => {
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const cancelled = confirmFullReply('x');
    lastAlert(spy)[2].find(button => button.text === 'Cancel')!.onPress!();
    await expect(cancelled).resolves.toBe(false);
    const dismissed = confirmFullReply('x');
    lastAlert(spy)[3].onDismiss!();
    await expect(dismissed).resolves.toBe(false);
  });
});

describe('Twin send wiring', () => {
  const card = readFileSync('src/features/drafts-sent/components/drafts-sent-cards.tsx', 'utf8');
  const dock = readFileSync('src/features/drafts-sent/twin-assist-dock.tsx', 'utf8');

  it('the Drafts card asks before sending a reply it cut by length or lines', () => {
    expect(card).toMatch(
      /reply !== fullReply \|\| measured\?\.id !== twin\.id \|\| measured\.isCut/,
    );
    expect(card).toMatch(
      /if \(!isReaction && isReplyCut\) \{\s*void confirmFullReply\(fullReply\)/,
    );
    expect(card).toMatch(/<ClampedText\s+lines=\{TWIN_BODY_LINES\}/);
  });

  it('the composer dock asks before sending a reply it cut', () => {
    expect(dock).toMatch(/const isBodyCut = measured\?\.id !== view\.id \|\| measured\.isCut;/);
    expect(dock).toMatch(/void confirmFullReply\(twinDraftBodyPreview\(view\)\)/);
    expect(dock).toMatch(/onPress=\{event => stopAndRun\(event, send\)\}/);
  });
});
