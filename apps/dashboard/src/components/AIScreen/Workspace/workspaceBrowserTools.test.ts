import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPageAction, pageActionRequests } from './pageActionGrants';
import { executePageTool } from './workspaceBrowserTools';

vi.mock('../../../config', () => ({ API_BASE_URL: 'https://xyne.example' }));
vi.mock('../../InAppBrowser/BrowserWebview', () => ({ wakePage: () => Promise.resolve() }));

type Page = NonNullable<Parameters<typeof executePageTool>[3]>;

/** A page whose address says `url` while its scripts run on `origin`. */
function page(url: string, origin = new URL(url).origin) {
  const ran: string[] = [];
  const view = {
    getURL: () => url,
    getTitle: () => 'Page',
    focus: vi.fn(),
    sendInputEvent: vi.fn(() => Promise.resolve()),
    executeJavaScript: vi.fn((script: string) => {
      ran.push(script);
      return Promise.resolve(
        script.startsWith(`location.origin === "${origin}" ?`) ? { found: true } : 'moved',
      );
    }),
  };
  return { view: view as unknown as Page, sent: view.sendInputEvent, ran };
}

/** Answers the question for `site` once it is asked. */
async function answer(site: string, allow: boolean): Promise<void> {
  await vi.waitFor(() => expect(pageActionRequests().some(r => r.site === site)).toBe(true));
  answerPageAction(pageActionRequests().find(r => r.site === site)!.key, allow);
}

describe('page tools that act', () => {
  afterEach(() => pageActionRequests().forEach(({ key }) => answerPageAction(key, false)));

  it('act once the person allowed the run to, on that site', async () => {
    const { view, ran } = page('https://one.example/a');
    const call = executePageTool('page-click', { ref: 'e1' }, 'run-1', view);
    await answer('https://one.example', true);
    expect((await call).ok).toBe(true);
    expect(ran).toHaveLength(1);
  });

  it('do nothing when the person declines', async () => {
    const { view, ran } = page('https://two.example/a');
    const call = executePageTool('page-press', { key: 'Enter' }, 'run-1', view);
    await answer('https://two.example', false);
    expect((await call).ok).toBe(false);
    expect(ran).toEqual([]);
  });

  it('do nothing for a call that names no run', async () => {
    const { view, ran } = page('https://three.example/a');
    expect((await executePageTool('page-click', { ref: 'e1' }, '', view)).ok).toBe(false);
    expect(ran).toEqual([]);
  });

  it('press no key once the page is on another site', async () => {
    const { view, sent } = page('https://four.example/a', 'https://five.example');
    const call = executePageTool('page-press', { key: 'Enter' }, 'run-1', view);
    await answer('https://four.example', true);
    expect((await call).content).toMatch(/another site/);
    expect(sent).not.toHaveBeenCalled();
  });
});
