import { describe, expect, it } from 'vitest';
import type { NotionPageItem } from '../../api/notionMigrationApi';
import {
  descendantsOf,
  destinationLabel,
  initialDestinations,
  isMoving,
  ownPages,
  placementsFor,
  visibleRows,
} from './NotionOrganisePage.utils';

const page = (over: Partial<NotionPageItem> & { key: string }): NotionPageItem => ({
  title: over.key,
  kind: 'page',
  parentKey: null,
  depth: 0,
  canPlace: true,
  ...over,
});

// SDLC (mine) › Incident (mine) › Hotfix (mine); Payments (Ravi's, already in #payments); Notes (mine, in #sdlc › Runbooks)
const sdlc = page({ key: 'sdlc', title: 'SDLC Runbooks' });
const incident = page({ key: 'inc', title: 'Incident response', parentKey: 'sdlc', depth: 1 });
const hotfix = page({ key: 'hot', title: 'Hotfix steps', parentKey: 'inc', depth: 2 });
const payments = page({
  key: 'pay',
  title: 'Payments Design Docs',
  canPlace: false,
  owner: 'Ravi',
  current: { channelId: 'payments', channelName: 'payments', folderId: null, placedBy: 'Ravi' },
});
const notes = page({
  key: 'notes',
  title: 'Notes',
  current: { channelId: 'sdlc-ch', channelName: 'sdlc', folderId: 'f1', folderName: 'Runbooks' },
});
const pages = [sdlc, incident, hotfix, payments, notes];
const channels = [{ id: 'sdlc-ch', name: 'sdlc', members: 4 }];

describe('tree', () => {
  it('finds every page under a page', () => {
    expect(descendantsOf(pages, 'sdlc')).toEqual(['inc', 'hot']);
  });

  it('shows sub-pages only under an expanded top-level page, or when they match a search', () => {
    expect(visibleRows(pages, new Set(), '').map(p => p.key)).toEqual(['sdlc', 'pay', 'notes']);
    expect(visibleRows(pages, new Set(['sdlc']), '').map(p => p.key)).toEqual([
      'sdlc',
      'inc',
      'hot',
      'pay',
      'notes',
    ]);
    expect(visibleRows(pages, new Set(), 'hotfix').map(p => p.key)).toEqual(['sdlc', 'hot']);
  });
});

describe('destinations', () => {
  it('starts pages already in Spaces where they are, new ones in Canvases', () => {
    const d = initialDestinations(pages);
    expect(d.sdlc).toEqual({ channelId: null, folderId: null });
    expect(d.notes).toEqual({ channelId: 'sdlc-ch', folderId: 'f1', folderName: 'Runbooks' });
  });

  it('labels Canvases, a channel, a folder and a new folder', () => {
    expect(destinationLabel(sdlc, { channelId: null, folderId: null }, channels)).toBe('Canvases');
    expect(destinationLabel(sdlc, { channelId: 'sdlc-ch', folderId: null }, channels)).toBe(
      '#sdlc',
    );
    expect(destinationLabel(notes, initialDestinations([notes]).notes!, channels)).toBe(
      '#sdlc  ›  Runbooks',
    );
    expect(
      destinationLabel(sdlc, { channelId: 'sdlc-ch', folderId: null, newFolder: 'Ops' }, channels),
    ).toBe('#sdlc  ›  Ops');
    // A channel the user isn't in keeps the name it was imported with.
    expect(destinationLabel(payments, initialDestinations([payments]).pay!, channels)).toBe(
      '#payments',
    );
  });

  it('keeps only the user’s own pages, re-attached to their nearest own ancestor', () => {
    // Ravi's page holds my "Refund notes", which holds my "Refund FAQ".
    const refund = page({ key: 'ref', parentKey: 'pay', depth: 1 });
    const faq = page({ key: 'faq', parentKey: 'ref', depth: 2 });
    const own = ownPages([...pages, refund, faq]);
    expect(own.map(p => p.key)).toEqual(['sdlc', 'inc', 'hot', 'notes', 'ref', 'faq']);
    expect(own.find(p => p.key === 'ref')).toMatchObject({ parentKey: null, depth: 0 });
    expect(own.find(p => p.key === 'faq')).toMatchObject({ parentKey: 'ref', depth: 1 });
    expect(own.find(p => p.key === 'hot')).toMatchObject({ parentKey: 'inc', depth: 2 });
  });
});

describe('placementsFor (what Import sends)', () => {
  it('sends new pages and moved pages only — never untouched or other people’s', () => {
    const d = initialDestinations(pages);
    d.sdlc = { channelId: 'sdlc-ch', folderId: null, newFolder: 'Runbooks 2' };
    d.inc = { channelId: 'sdlc-ch', folderId: 'f1', folderName: 'Runbooks' };
    expect(placementsFor(pages, d)).toEqual({
      sdlc: { channelId: 'sdlc-ch', newFolder: 'Runbooks 2' },
      inc: { channelId: 'sdlc-ch', folderId: 'f1' },
      hot: { channelId: null }, // new, left in Canvases
    });
  });

  it('sends an existing page only when its channel or folder changes', () => {
    const d = initialDestinations([notes]);
    expect(isMoving(notes, d.notes!)).toBe(false);
    expect(placementsFor([notes], d)).toEqual({});
    d.notes = { channelId: 'sdlc-ch', folderId: null };
    expect(isMoving(notes, d.notes)).toBe(true);
    expect(placementsFor([notes], d)).toEqual({ notes: { channelId: 'sdlc-ch', folderId: null } });
  });
});
