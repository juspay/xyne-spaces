jest.mock('@/bypassAcl/scopeParentServices', () => ({
  findWorkspaceOfRow: jest.fn(async () => 'ws-row'),
}));
jest.mock('@/bypassAcl/ysweetServices', () => ({ resolveYSweetDocWorkspaceId: jest.fn(async () => 'ws-doc') }));

import { findWorkspaceOfRow } from '@/bypassAcl/scopeParentServices';
import { resolveYSweetDocWorkspaceId } from '@/bypassAcl/ysweetServices';
import { formatParent, parseParent, workspaceOfParent } from './scopeParent';

describe('workspaceOfParent', () => {
  it('finds a call by its room name (Call.externalId)', async () => {
    await expect(workspaceOfParent({ kind: 'call', id: 'room-1' })).resolves.toBe('ws-row');
    expect(findWorkspaceOfRow).toHaveBeenCalledWith('Call', 'externalId', 'room-1');
  });

  it('finds a recording and a canvas by their row ids', async () => {
    await workspaceOfParent({ kind: 'recording', id: 'rec-1' });
    expect(findWorkspaceOfRow).toHaveBeenLastCalledWith('CallRecording', 'id', 'rec-1');
    await workspaceOfParent({ kind: 'canvas', id: 'cv-1' });
    expect(findWorkspaceOfRow).toHaveBeenLastCalledWith('Canvas', 'id', 'cv-1');
  });

  it("finds a y-sweet doc's workspace from the canvas it belongs to", async () => {
    await expect(workspaceOfParent({ kind: 'doc', id: 'doc-1' })).resolves.toBe('ws-doc');
    expect(resolveYSweetDocWorkspaceId).toHaveBeenCalledWith('doc-1');
  });

  it("finds a search document's call by its row id, and a collection file by its file id", async () => {
    await workspaceOfParent({ kind: 'callRow', id: 'clx-1' });
    expect(findWorkspaceOfRow).toHaveBeenLastCalledWith('Call', 'id', 'clx-1');
    await workspaceOfParent({ kind: 'collectionFile', id: 'f-1' });
    expect(findWorkspaceOfRow).toHaveBeenLastCalledWith('CollectionItem', 'fileId', 'f-1');
  });

  it('reads a workspace login from its access row', async () => {
    expect(parseParent('workspaceLogin:wsa-1')).toEqual({ kind: 'workspaceLogin', id: 'wsa-1' });
    await workspaceOfParent({ kind: 'workspaceLogin', id: 'wsa-1' });
    expect(findWorkspaceOfRow).toHaveBeenLastCalledWith('AuthSessionWorkspaceAccess', 'id', 'wsa-1');
  });

  it('knows no whole workspace or org as a parent', () => {
    expect(parseParent('workspace:ws1')).toBeNull();
    expect(parseParent('org:o1')).toBeNull();
  });

  it('parses a doc parent', () => {
    expect(parseParent('doc:doc-1')).toEqual({ kind: 'doc', id: 'doc-1' });
    expect(formatParent({ kind: 'doc', id: 'doc-1' })).toBe('doc:doc-1');
  });
});
