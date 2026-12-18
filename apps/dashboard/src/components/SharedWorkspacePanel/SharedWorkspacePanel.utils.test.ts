import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';
import type { PanelFile, PanelTab } from './SharedWorkspacePanel.types';
import {
  MAX_PANEL_TABS,
  channelFileItem,
  channelLinkItem,
  channelPanelFile,
  closePanelTab,
  fileArtifact,
  filterByTitle,
  homeEntries,
  homeItems,
  homeState,
  movePanelTab,
  openTargetId,
  openArtifactTab,
  openBrowserTab,
  openFileTab,
  openHomeTab,
  openLinkTab,
  parsePanelTabs,
  pruneArtifactTabs,
  readPanelTabs,
  setBrowserTabUrl,
  showHomeTab,
  tabToClose,
  withAppItems,
  writePanelTabs,
} from './SharedWorkspacePanel.utils';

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

const pdf: PanelFile = {
  attachmentId: 'att-1',
  fileName: 'q4.pdf',
  mimeType: 'application/pdf',
  size: 1200,
};

describe('opening files', () => {
  it('appends a file as a new active tab, leaving Home in place', () => {
    const state = openFileTab(homeState('h'), pdf, 'f');
    expect(state.tabs).toEqual([
      { id: 'h', kind: 'home' },
      { id: 'f', kind: 'file', file: pdf },
    ]);
    expect(state.activeId).toBe('f');
  });

  it('switches to the tab already showing the same file', () => {
    const opened = openFileTab(homeState('h'), pdf, 'f');
    const again = openFileTab({ ...opened, activeId: 'h' }, { ...pdf }, 'g');
    expect(again.tabs).toHaveLength(2);
    expect(again.activeId).toBe('f');
  });

  it('shows the file as a Spaces file item', () => {
    expect(fileArtifact(pdf, 'c1')).toMatchObject({
      id: 'file:att-1',
      conversationId: 'c1',
      kind: 'FILE',
      title: 'q4.pdf',
      mimeType: 'application/pdf',
      size: 1200,
      openRef: { kind: 'FILE', service: 'SPACES', refId: 'att-1' },
    });
  });

  it('keeps file tabs when artifact tabs are pruned', () => {
    const state = openFileTab(homeState('h'), pdf, 'f');
    expect(pruneArtifactTabs(state, new Set(), 'x')).toBe(state);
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

  it('restores file tabs and drops ones missing file details', () => {
    const state = openFileTab(homeState('h'), pdf, 'f');
    expect(parsePanelTabs(JSON.stringify(state))).toEqual(state);
    expect(
      parsePanelTabs(
        JSON.stringify({
          tabs: [
            { id: 'h', kind: 'home' },
            { id: 'f', kind: 'file', file: { attachmentId: 'x' } },
          ],
          activeId: 'f',
        }),
      ),
    ).toEqual(homeState('h'));
  });
});

describe('home items', () => {
  const rows = [
    artifact('doc', 'SPEC', { updatedAt: '2026-12-16T09:00:00.000Z' }),
    artifact('app', 'REACT_APP', { updatedAt: '2026-12-16T11:00:00.000Z' }),
    artifact('data.csv', 'FILE'),
    artifact('diff', 'DIFF'),
    artifact('page', 'PAGE'),
  ];

  it('puts what the agent made first, then files, changes and sources, newest first', () => {
    expect(homeItems(rows, '').map(row => row.id)).toEqual([
      'app',
      'doc',
      'data.csv',
      'diff',
      'page',
    ]);
  });

  it('filters by title', () => {
    expect(homeItems(rows, 'CSV').map(row => row.id)).toEqual(['data.csv']);
    expect(homeItems(rows, 'nothing like this')).toEqual([]);
  });

  it('hides the html file a design was saved as', () => {
    const design = artifact('design', 'DESIGN_HTML', { latestVersionRef: 'ref-page.html' });
    const copy = artifact('page.html', 'FILE');
    expect(homeItems([design, copy], '').map(row => row.id)).toEqual(['design']);
  });
});

describe('home entries', () => {
  it('groups items into entries in menu order, newest first, and keeps empty ones', () => {
    const entries = homeEntries([
      artifact('old.csv', 'FILE', { updatedAt: '2026-12-15T09:00:00.000Z' }),
      artifact('link', 'LINK'),
      artifact('design', 'DESIGN_HTML'),
      artifact('new.csv', 'UPLOAD', { updatedAt: '2026-12-16T09:00:00.000Z' }),
      artifact('diff', 'DIFF'),
    ]);
    expect(entries.map(entry => entry.id)).toEqual(['changes', 'previews', 'artifacts', 'links']);
    expect(entries.find(entry => entry.id === 'previews')?.items).toEqual([]);
    expect(entries.find(entry => entry.id === 'artifacts')?.items.map(row => row.id)).toEqual([
      'design',
      'new.csv',
      'old.csv',
    ]);
  });

  it('leaves out the html file a design was saved as', () => {
    const entries = homeEntries([
      artifact('design', 'DESIGN_HTML', { latestVersionRef: 'ref-page.html' }),
      artifact('page.html', 'FILE'),
    ]);
    expect(entries.flatMap(entry => entry.items.map(row => row.id))).toEqual(['design']);
  });

  it('keeps every entry, empty, when there is nothing', () => {
    expect(homeEntries([]).every(entry => entry.items.length === 0)).toBe(true);
    expect(homeEntries([])).toHaveLength(4);
  });

  it('filters an entry by title', () => {
    const rows = [artifact('Alpha report', 'FILE'), artifact('beta.csv', 'FILE')];
    expect(filterByTitle(rows, ' ALPHA ').map(row => row.id)).toEqual(['Alpha report']);
    expect(filterByTitle(rows, '')).toHaveLength(2);
  });
});

describe('app items', () => {
  const build = (
    id: string,
    appId: string,
    versionId: string,
    createdAt: string,
  ): ConversationArtifact =>
    artifact(id, 'FILE', {
      title: 'artifact.json',
      createdAt,
      updatedAt: createdAt,
      app: { appId, versionId, title: 'Hi' },
    });

  it('adds one app item per app, at its newest build', () => {
    const rows = [
      build('b1', 'app-1', 'v1', '2026-12-16T10:00:00.000Z'),
      build('b2', 'app-1', 'v2', '2026-12-16T11:00:00.000Z'),
      artifact('notes', 'FILE'),
    ];
    const apps = withAppItems(rows).filter(row => row.kind === 'REACT_APP');
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({
      id: 'app:app-1',
      title: 'Hi',
      latestVersionRef: 'v2',
      openRef: { kind: 'REACT_APP', service: 'CLAW', refId: 'app-1' },
    });
  });

  it('keeps the files themselves', () => {
    const rows = [build('b1', 'app-1', 'v1', '2026-12-16T10:00:00.000Z')];
    expect(withAppItems(rows).map(row => row.id)).toEqual(['b1', 'app:app-1']);
  });

  it('adds nothing when the app is already saved as a row', () => {
    const rows = [
      build('b1', 'app-1', 'v1', '2026-12-16T10:00:00.000Z'),
      artifact('saved', 'REACT_APP', {
        openRef: { kind: 'REACT_APP', service: 'CLAW', refId: 'app-1' },
      }),
    ];
    expect(withAppItems(rows)).toBe(rows);
  });

  it('names an untitled app App', () => {
    const rows = [
      artifact('b1', 'FILE', { app: { appId: 'app-1', versionId: null, title: null } }),
    ];
    expect(withAppItems(rows)[1]).toMatchObject({ title: 'App', latestVersionRef: null });
  });

  it('returns the same list when nothing is an app', () => {
    const rows = [artifact('notes', 'FILE'), artifact('d', 'DIFF')];
    expect(withAppItems(rows)).toBe(rows);
  });
});

describe('open target', () => {
  const appFile = artifact('file', 'FILE', {
    title: 'artifact.json',
    app: { appId: 'app-1', versionId: 'v1', title: 'Hi' },
  });

  it('opens the app instead of its file', () => {
    expect(openTargetId(withAppItems([appFile]), 'file')).toBe('app:app-1');
  });

  it('opens the saved app row when there is one', () => {
    const saved = artifact('saved', 'REACT_APP', {
      openRef: { kind: 'REACT_APP', service: 'CLAW', refId: 'app-1' },
    });
    expect(openTargetId(withAppItems([appFile, saved]), 'file')).toBe('saved');
  });

  it('opens anything else as asked', () => {
    const rows = withAppItems([appFile, artifact('notes', 'FILE'), artifact('d', 'DIFF')]);
    expect(openTargetId(rows, 'notes')).toBe('notes');
    expect(openTargetId(rows, 'd')).toBe('d');
    expect(openTargetId(rows, 'unknown')).toBe('unknown');
  });
});

describe('showHomeTab', () => {
  it('switches to an open Home tab', () => {
    const state = openArtifactTab(homeState('home'), 'a1', 'tab-a');
    expect(showHomeTab(state, 'new')).toEqual({ ...state, activeId: 'home' });
  });

  it('opens a Home tab when none is open', () => {
    const state = closePanelTab(openArtifactTab(homeState('home'), 'a1', 'tab-a'), 'home', 'x');
    const next = showHomeTab(state, 'new');
    expect(next.activeId).toBe('new');
    expect(next.tabs.some(tab => tab.id === 'new' && tab.kind === 'home')).toBe(true);
  });
});

describe('tabToClose', () => {
  const state = openBrowserTab(
    openArtifactTab(openHomeTab(homeState('home'), 'home-2'), 'a1', 'tab-csv'),
    'https://react.dev/learn',
    'tab-web',
  );
  const names = (tab: PanelTab): string[] => {
    if (tab.kind === 'home') return ['home', 'new tab'];
    if (tab.kind === 'browser') return ['browser', 'react.dev', tab.url ?? ''];
    return ['tasks.csv'];
  };

  it('picks the current tab when no name is given', () => {
    expect(tabToClose(state, '  ', names)).toBe(state.activeId);
  });

  it('prefers an exact name, then part of one, ignoring case', () => {
    expect(tabToClose(state, 'TASKS.CSV', names)).toBe('tab-csv');
    expect(tabToClose(state, 'react', names)).toBe('tab-web');
  });

  it('finds nothing for an unknown name', () => {
    expect(tabToClose(state, 'slides', names)).toBeNull();
  });
});

describe('channel panel items', () => {
  const at = Date.UTC(2026, 11, 18, 9, 0, 0);

  it('turns a channel file into an artifacts entry that opens as a file tab', () => {
    const item = channelFileItem({
      id: 'att1',
      originalFilename: 'report.pdf',
      mimetype: 'application/pdf',
      size: 1200,
      createdAt: at,
    });
    expect(homeEntries([item]).find(entry => entry.id === 'artifacts')?.items).toEqual([item]);
    expect(item.createdAt).toBe('2026-12-18T09:00:00.000Z');
    expect(channelPanelFile(item)).toEqual({
      attachmentId: 'att1',
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      size: 1200,
    });
  });

  it('turns a saved channel link into a links entry, titled by its url when blank', () => {
    const item = channelLinkItem({
      id: 'l1',
      url: 'https://example.com',
      title: ' ',
      createdAt: at,
    });
    expect(homeEntries([item]).find(entry => entry.id === 'links')?.items).toEqual([item]);
    expect(item.title).toBe('https://example.com');
    expect(channelPanelFile(item)).toBeNull();
  });

  it('does not treat a conversation file as a channel file', () => {
    const file = fileArtifact(
      { attachmentId: 'a', fileName: 'a.txt', mimeType: 'text/plain', size: 1 },
      'c1',
    );
    expect(channelPanelFile(file)).toBeNull();
  });
});
