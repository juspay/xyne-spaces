// @vitest-environment jsdom
import React, { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const inline = vi.hoisted(() => vi.fn());
vi.mock('../../utils/inlineAuthenticatedImages', () => ({ inlineAuthenticatedImages: inline }));

import { HtmlFrame } from './HtmlFrame';

let root: Root;
let container: HTMLElement;
/** Finishes the preparing of a page, by its html. */
let finish: Map<string, () => void>;

const settle = (work: () => void): Promise<void> =>
  act(async () => {
    work();
    await Promise.resolve();
  });
const show = (props: Partial<ComponentProps<typeof HtmlFrame>>): Promise<void> =>
  settle(() =>
    root.render(
      <HtmlFrame html='<p>one</p>' title='Page' fallback='Loading' inlineImages {...props} />,
    ),
  );
const ready = (html: string): Promise<void> => settle(() => finish.get(html)?.());
const frame = (): HTMLIFrameElement | null => container.querySelector('iframe');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  finish = new Map();
  inline
    .mockReset()
    .mockImplementation(
      (html: string) =>
        new Promise(resolve => finish.set(html, () => resolve({ html, changed: false }))),
    );
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

it.each([
  [{}, 'allow-scripts'],
  [{ popups: true }, 'allow-scripts allow-popups'],
  [{ scripts: false }, ''],
  [{ scripts: false, popups: true }, ''],
  // What the type refuses, let in by a spread, changes nothing.
  [{ sandbox: 'allow-scripts allow-same-origin', srcDoc: 'raw' }, 'allow-scripts'],
])('frames the page under its policy: %o', async (props, sandbox) => {
  await show(props);
  await ready('<p>one</p>');
  expect(frame()?.getAttribute('sandbox')).toBe(sandbox);
  expect(frame()?.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame()?.srcdoc).toContain('http-equiv="Content-Security-Policy"');
});

it('shows the fallback until the page is ready, and again when there is none', async () => {
  await show({});
  expect(container.textContent).toBe('Loading');
  await ready('<p>one</p>');
  expect(frame()?.srcdoc).toContain('one');
  await show({ html: null });
  expect(container.innerHTML).toBe('Loading');
});

it('keeps the page shown until the next is ready, and drops one that comes late', async () => {
  await show({});
  await ready('<p>one</p>');
  const shown = frame();
  await show({ html: '<p>two</p>' });
  await show({ html: '<p>three</p>' });
  await ready('<p>two</p>');
  expect(frame()).toBe(shown);
  expect(frame()?.srcdoc).toContain('one');
  await ready('<p>three</p>');
  await ready('<p>two</p>');
  expect(frame()).toBe(shown);
  expect(frame()?.srcdoc).toContain('three');
});

it('shows the page as it is when its images cannot be brought inline', async () => {
  inline.mockRejectedValue(new Error('offline'));
  await show({});
  expect(frame()?.srcdoc).toContain('one');
});

it('leaves the images where they are unless asked', async () => {
  await show({ inlineImages: false });
  expect(inline).not.toHaveBeenCalled();
  expect(frame()?.srcdoc).toContain('one');
});
