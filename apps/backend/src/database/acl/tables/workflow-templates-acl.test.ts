import { WorkflowTemplatesACL } from './workflow-templates-acl';

jest.mock('./channel-access-helper', () => ({
  isGuestContext: (ctx: { role: string }) => ctx.role === 'GUEST',
  denyGuestWhere: (field: string) => ({ [field]: '__guest_blocked__' }),
}));
const template = (workspaceId: string) =>
  ({ workspaceId }) as Parameters<WorkflowTemplatesACL['canCreate']>[0];

type Args = ConstructorParameters<typeof WorkflowTemplatesACL>;
const aclFor = (role: string): WorkflowTemplatesACL =>
  new WorkflowTemplatesACL({ userId: 'u', workspaceId: 'ws_a', role } as Args[0], {} as Args[1]);

describe('WorkflowTemplatesACL', () => {
  it('keeps a member to the templates of their workspace', async () => {
    const acl = aclFor('MEMBER');
    expect(await acl.getWhereClause()).toEqual({ workspaceId: 'ws_a' });
    expect(await acl.getMutateWhere()).toEqual({ workspaceId: 'ws_a' });
    expect(await acl.canCreate(template('ws_a'))).toBe(true);
    expect(await acl.canCreate(template('ws_b'))).toBe(false);
  });

  it('denies a guest everything', async () => {
    const acl = aclFor('GUEST');
    expect(await acl.getWhereClause()).toEqual({ id: '__guest_blocked__' });
    expect(await acl.getMutateWhere()).toEqual({ id: '__guest_blocked__' });
    expect(await acl.canCreate(template('ws_a'))).toBe(false);
  });
});
