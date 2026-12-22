jest.mock('@xyne/shared', () => ({ InvitationResponse: { INVITED: 'INVITED' }, schema: { tables: {} } }));
jest.mock('../../queries', () => {
  const table = (name: string) => {
    const query: Record<string, unknown> = { name };
    query.where = () => query;
    query.related = () => query;
    query.one = () => query;
    return query;
  };
  return { zql: Object.fromEntries(['calls', 'channels', 'users', 'channel_participants', 'call_participants'].map((t) => [t, table(t)])) };
});

import type { InsertValue, Transaction, UpdateValue } from '@rocicorp/zero';
import type { Schema } from '@xyne/shared';
import type { QueryContext, TableSchema } from '../core/types';
import { CallParticipantsACL } from './call-participants-acl';

const context: QueryContext = { userID: 'host', workspaceId: 'ws-1', role: 'MEMBER', orgRole: 'MEMBER', memberId: 'm-1' };
const acl = new CallParticipantsACL(context);

/** A transaction whose reads answer from `rows`, by table. */
const db = (rows: Record<string, unknown>) =>
  ({ run: (query: { name: string }) => Promise.resolve(rows[query.name]) }) as unknown as Transaction<Schema>;

const channel = { id: 'ch-1', workspaceId: 'ws-1', isArchived: false };
const base = { calls: { id: 'c-1', createdByUserId: 'host', channel }, channels: channel };
const invite = { callId: 'c-1', userId: 'victim', isExternal: false } as InsertValue<TableSchema<'call_participants'>>;

describe('CallParticipantsACL: whom a call may ring', () => {
  it('invites a user of the workspace', async () => {
    await expect(acl.canInsert(invite, db({ ...base, users: { id: 'victim', workspaceId: 'ws-1' } }))).resolves.toBeUndefined();
  });

  it("refuses another workspace's user, and one that does not exist", async () => {
    await expect(acl.canInsert(invite, db({ ...base, users: { id: 'victim', workspaceId: 'ws-2' } }))).rejects.toThrow('not found in this workspace');
    await expect(acl.canInsert(invite, db(base))).rejects.toThrow('not found in this workspace');
  });

  it("invites another workspace's user who is in the call's shared channel", async () => {
    const rows = { ...base, users: { id: 'victim', workspaceId: 'ws-2' }, channel_participants: { userId: 'victim' } };
    await expect(acl.canInsert(invite, db(rows))).resolves.toBeUndefined();
  });

  it('applies the same rule to a re-invite, and not to a plain status change', async () => {
    const row = { id: 'p-1', callId: 'c-1', userId: 'victim', call: { channelId: 'ch-1', createdByUserId: 'host' } };
    const rows = { ...base, call_participants: row, users: { id: 'victim', workspaceId: 'ws-2' } };
    const update = (response: string) => ({ id: 'p-1', response }) as UpdateValue<TableSchema<'call_participants'>>;
    await expect(acl.canUpdate(update('INVITED'), db(rows))).rejects.toThrow('not found in this workspace');
    await expect(acl.canUpdate(update('DECLINED'), db(rows))).resolves.toBeUndefined();
  });
});
