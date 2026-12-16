import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';
import {
  MAX_PANEL_TABS,
  closePanelTab,
  homeSections,
  homeState,
  movePanelTab,
  openArtifactTab,
  openBrowserTab,
  openHomeTab,
  openLinkTab,
  parsePanelTabs,
  pruneArtifactTabs,
  readPanelTabs,
  setBrowserTabUrl,
  writePanelTabs,
} from './SharedArtifactPanel.utils';

function artifact(
  id: string,
  kind: ConversationArtifact['kind'],
  overrides: Partial<ConversationArtifact> = {},
): ConversationArtifact {
  return {
    id,
    conversationId: 'c1',
    kind,
    refService: 'CLAW',
    refId: `ref-${id}`,
    title: id,
    status: 'ACTIVE',
    pinned: false,
    createdAt: '2026-12-16T10:00:00.000Z',
    updatedAt: '2026-12-16T10:00:00.000Z',
    openRef: { kind, service: 'CLAW', refId: `ref-${id}` },
    ...overrides,
  };
}

describe('opening tabs', () => {
  it('starts on a single home tab', () => {
    expect(homeState('h')).toEqual({ tabs: [{ id: 'h', kind: 'home' }], activeId: 'h' });
  });

  it('opens an artifact from home in the home tab itself', () => {
    const state = openArtifactTab(homeState('h'), 'a1', 't1', 'h');
    expect(state.tabs).toEqual([{ id: 't1', kind: 'artifact', artifactId: 'a1' }]);
    expect(state.activeId).toBe('t1');
  });

  it('adds a new tab when not opened from home', () => {
    const state = openArtifactTab(homeState('h'), 'a1', 't1');
    expect(state.tabs.map(tab => tab.id)).toEqual(['h', 't1']);
    expect(state.activeId).toBe('t1');
  });

  it('switches to an artifact that is already open instead of opening it twice', () => {
    const once = openArtifactTab(homeState('h'), 'a1', 't1');
    const back = { ...once, activeId: 'h' };
    const twice = openArtifactTab(back, 'a1', 't2');
    expect(twice.tabs).toHaveLength(2);
    expect(twice.activeId).toBe('t1');
  });

  it('opens a browser tab and records where it went', () => {
    const opened = openBrowserTab(homeState('h'), null, 'b1', 'h');
    expect(opened.tabs).toEqual([{ id: 'b1', kind: 'browser', url: null }]);
    const moved = setBrowserTabUrl(opened, 'b1', 'https://example.com/');
    expect(moved.tabs[0]).toEqual({ id: 'b1', kind: 'browser', url: 'https://example.com/' });
    expect(setBrowserTabUrl(moved, 'b1', 'https://example.com/')).toBe(moved);
  });

  it('never keeps more than the tab limit and keeps the active one', () => {
    let state = homeState('h');
    for (let i = 0; i < MAX_PANEL_TABS + 3; i += 1) {
      state = openArtifactTab(state, `a${i}`, `t${i}`);
    }
    expect(state.tabs).toHaveLength(MAX_PANEL_TABS);
    expect(state.activeId).toBe(`t${MAX_PANEL_TABS + 2}`);
    expect(state.tabs.some(tab => tab.id === 'h')).toBe(false);
  });

  it('opens another home tab', () => {
    const state = openHomeTab(homeState('h'), 'h2');
    expect(state.tabs.map(tab => tab.kind)).toEqual(['home', 'home']);
    expect(state.activeId).toBe('h2');
  });
});

describe('opening links', () => {
  it('appends a link as a new active browser tab, leaving Home in place', () => {
    const state = openLinkTab(homeState('h'), 'https://example.com/', 'b');
    expect(state.tabs).toEqual([
      { id: 'h', kind: 'home' },
      { id: 'b', kind: 'browser', url: 'https://example.com/' },
    ]);
    expect(state.activeId).toBe('b');
  });

  it('switches to a tab already showing the same address', () => {
    const opened = openLinkTab(homeState('h'), 'https://example.com/', 'b');
    const back = { ...opened, activeId: 'h' };
    const again = openLinkTab(back, 'https://example.com', 'c');
    expect(again.tabs).toHaveLength(2);
    expect(again.activeId).toBe('b');
  });

  it('opens a different address in its own tab', () => {
    const opened = openLinkTab(homeState('h'), 'https://example.com/', 'b');
    const other = openLinkTab(opened, 'https://example.org/', 'c');
    expect(other.tabs.map(tab => tab.id)).toEqual(['h', 'b', 'c']);
    expect(other.activeId).toBe('c');
  });
});

describe('closing and moving tabs', () => {
  const three = openArtifactTab(openArtifactTab(homeState('h'), 'a1', 't1'), 'a2', 't2');

  it('moves to the tab on the right, or the left at the end', () => {
    const middle = closePanelTab({ ...three, activeId: 't1' }, 't1', 'x');
    expect(middle.activeId).toBe('t2');
    const last = closePanelTab(three, 't2', 'x');
    expect(last.activeId).toBe('t1');
  });

  it('keeps the active tab when another one closes', () => {
    expect(closePanelTab(three, 'h', 'x').activeId).toBe('t2');
  });

  it('falls back to a fresh home tab when the last one closes', () => {
    expect(closePanelTab(homeState('h'), 'h', 'h2')).toEqual(homeState('h2'));
  });

  it('reorders by dropping a tab on another', () => {
    expect(movePanelTab(three, 't2', 'h').tabs.map(tab => tab.id)).toEqual(['t2', 'h', 't1']);
    expect(movePanelTab(three, 'missing', 'h')).toBe(three);
  });

  it('drops tabs whose artifact is gone', () => {
    const pruned = pruneArtifactTabs(three, new Set(['a1']), 'x');
    expect(pruned.tabs.map(tab => tab.id)).toEqual(['h', 't1']);
    expect(pruned.activeId).toBe('t1');
    expect(pruneArtifactTabs(three, new Set(['a1', 'a2']), 'x')).toBe(three);
  });
});

describe('saving tabs', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('restores what was saved for a conversation', () => {
    const state = openBrowserTab(homeState('h'), 'https://example.com/', 'b1');
    writePanelTabs('c1', state);
    expect(readPanelTabs('c1')).toEqual(state);
    expect(readPanelTabs('c2')).toBeNull();
  });

  it('ignores broken or foreign data', () => {
    expect(parsePanelTabs('not json')).toBeNull();
    expect(parsePanelTabs('{"tabs":[]}')).toBeNull();
    expect(
      parsePanelTabs(
        '{"tabs":[{"id":"x","kind":"weird"},{"id":"h","kind":"home"}],"activeId":"x"}',
      ),
    ).toEqual(homeState('h'));
  });
});

describe('home sections', () => {
  const rows = [
    artifact('doc', 'SPEC', { updatedAt: '2026-12-16T09:00:00.000Z' }),
    artifact('app', 'REACT_APP', { updatedAt: '2026-12-16T11:00:00.000Z' }),
    artifact('data.csv', 'FILE'),
    artifact('diff', 'DIFF'),
    artifact('page', 'PAGE'),
  ];

  it('groups artifacts, newest first, and leaves out empty groups', () => {
    const sections = homeSections(rows, '');
    expect(sections.map(section => section.id)).toEqual([
      'artifacts',
      'files',
      'changes',
      'sources',
    ]);
    expect(sections[0]?.artifacts.map(row => row.id)).toEqual(['app', 'doc']);
    expect(homeSections([artifact('only', 'SPEC')], '').map(section => section.id)).toEqual([
      'artifacts',
    ]);
  });

  it('filters by title', () => {
    const sections = homeSections(rows, 'CSV');
    expect(sections).toHaveLength(1);
    expect(sections[0]?.artifacts[0]?.id).toBe('data.csv');
  });

  it('hides the html file a design was saved as', () => {
    const design = artifact('design', 'DESIGN_HTML', { latestVersionRef: 'ref-page.html' });
    const copy = artifact('page.html', 'FILE');
    const ids = homeSections([design, copy], '').flatMap(section =>
      section.artifacts.map(row => row.id),
    );
    expect(ids).toEqual(['design']);
  });
});
