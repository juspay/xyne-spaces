// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../../services/clients/fileFetchService', () => ({ fetchFile: vi.fn() }));
vi.mock('./code/CodeLines', () => ({ CodeLines: () => <pre /> }));
vi.mock('./code/codeFontSize', () => ({ CodeFontSizeControls: () => null }));
vi.mock('./html/pageFind', () => ({
  withPageFind: (html: string) => html,
  createPageFinder: () => ({ finder: null, dispose: () => undefined }),
}));
vi.mock('../../../utils/inlineAuthenticatedImages', () => ({
  inlineAuthenticatedImages: (html: string) => Promise.resolve({ html, changed: false }),
}));

const { default: HtmlPreview } = await import('./HtmlPreview');
const { PreviewFrame } = await import('../chrome');

const AGENT_PAGE = `<!doctype html><html><head>
<link rel="preconnect" href="https://tracker.example">
<link rel="dns-prefetch" href="https://tracker.example">
<meta http-equiv="refresh" content="0;url=https://tracker.example/go">
<script src="https://tracker.example/x.js"></script>
</head><body><img src="https://tracker.example/pixel.png"><p>Report</p></body></html>`;

let container: HTMLDivElement;
let toolbar: HTMLDivElement;
let root: Root;
let fetchSpy: ReturnType<typeof vi.fn>;

const file = (id: string, html: string): File =>
  new File([html], `${id}.html`, { type: 'text/html' });

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

async function render(id: string, html: string): Promise<void> {
  act(() => {
    root.render(
      <PreviewFrame.Provider
        value={{
          controls: toolbar,
          trailing: null,
          meta: null,
          download: () => undefined,
          setFinder: () => undefined,
          openFind: () => undefined,
        }}
      >
        <HtmlPreview
          file={{ id, name: `${id}.html`, mimetype: 'text/html', size: html.length }}
          content={file(id, html)}
        />
      </PreviewFrame.Provider>,
    );
  });
  await settle();
}

const frame = (): HTMLIFrameElement | null => container.querySelector('iframe');
const loadButton = (): HTMLButtonElement | undefined =>
  [...toolbar.querySelectorAll('button')].find(b => b.textContent === 'Load outside content');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fetchSpy = vi.fn(() => Promise.resolve(new Response('')));
  vi.stubGlobal('fetch', fetchSpy);
  container = document.createElement('div');
  toolbar = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('opens an agent page locked: no scripts, no popups, nothing from outside', async () => {
  await render('page-1', AGENT_PAGE);
  const shown = frame();
  expect(shown?.getAttribute('sandbox')).toBe('');
  const doc = new DOMParser().parseFromString(shown?.getAttribute('srcdoc') ?? '', 'text/html');
  const policy = doc.head.firstElementChild;
  expect(policy?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
  expect(policy?.getAttribute('content')).toContain("default-src 'none'");
  expect(policy?.getAttribute('content')).toContain('img-src data:');
  expect(doc.querySelector('link[rel="preconnect"], link[rel="dns-prefetch"]')).toBeNull();
  expect(doc.querySelector('meta[http-equiv="refresh"]')).toBeNull();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(loadButton()).toBeDefined();
});

it('loads outside content only after the click, for that version only', async () => {
  await render('page-2', AGENT_PAGE);
  act(() => loadButton()?.click());
  await settle();
  expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts allow-popups');
  expect(loadButton()).toBeUndefined();

  await render('page-2', AGENT_PAGE.replace('Report', 'Changed report'));
  expect(frame()?.getAttribute('sandbox')).toBe('');
  expect(loadButton()).toBeDefined();
});

it('keeps another file locked after one was loaded', async () => {
  await render('page-3', AGENT_PAGE);
  act(() => loadButton()?.click());
  await settle();
  await render('page-4', AGENT_PAGE);
  expect(frame()?.getAttribute('sandbox')).toBe('');
});
