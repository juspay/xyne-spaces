jest.mock('@/bypassAcl/scopeParentServices', () => ({
  findWorkspaceOfRow: jest.fn(async () => 'ws-row'),
  findOrgOfWorkspace: jest.fn(async () => 'o1'),
}));
jest.mock('@/bypassAcl/ysweetServices', () => ({ resolveYSweetDocWorkspaceId: jest.fn(async () => 'ws-doc') }));

import { findOrgOfWorkspace, findWorkspaceOfRow } from '@/bypassAcl/scopeParentServices';
import { resolveYSweetDocWorkspaceId } from '@/bypassAcl/ysweetServices';
import { formatParent, orgOfWorkspace, parseParent, workspaceOfParent } from './scopeParent';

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

  it('answers a workspace by its id and an org with null', async () => {
    await expect(workspaceOfParent({ kind: 'workspace', id: 'ws1' })).resolves.toBe('ws1');
    await expect(workspaceOfParent({ kind: 'org', id: 'o1' })).resolves.toBeNull();
  });

  it("reads a workspace's org", async () => {
    await expect(orgOfWorkspace('ws1')).resolves.toBe('o1');
    expect(findOrgOfWorkspace).toHaveBeenCalledWith('ws1');
  });

  it('parses a doc parent', () => {
    expect(parseParent('doc:doc-1')).toEqual({ kind: 'doc', id: 'doc-1' });
    expect(formatParent({ kind: 'doc', id: 'doc-1' })).toBe('doc:doc-1');
  });
});
