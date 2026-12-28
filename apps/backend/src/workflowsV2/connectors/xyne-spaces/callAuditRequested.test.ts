import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { getUserIdentityData } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { callAuditQueue } from '@/queues/callAuditQueue';
import { startCallAudits } from '@/services/callAudit/callAuditService';
import { findCallDetails } from '@/services/callAudit/deskCalls';
import { listManagedDesks } from '@/utils/channelMembership';
import { AuditCallsStep } from './steps/audit-calls.step';
import { CallAuditRequestedTrigger } from './triggers/call-audit-requested.trigger';

jest.mock('@xyne/shared', () => ({
  CALL_AUDIT_RUN_LIMITS: { calls: 100 },
  ChannelType: { CALL: 'CALL' },
  WorkflowEventType: { CALL_AUDIT_REQUESTED: 'CALL_AUDIT_REQUESTED' },
}), { virtual: true });
jest.mock('@xyne/workflow-sdk', () => {
  const same = (schema: unknown) => schema;
  return {
    BaseActionStep: class {},
    GateCategory: {},
    EventTrigger: class {},
    TriggerCategory: { EVENT: 'event' },
    variableRef: same,
    withOptions: same,
  };
}, { virtual: true });
jest.mock('@/bypassAcl/userServices', () => ({ getUserIdentityData: jest.fn() }));
jest.mock('@/database/client', () => ({
  db: { workflowResourcePermission: { findMany: jest.fn() }, callAudit: { findMany: jest.fn() } },
}));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/queues/callAuditQueue', () => ({ callAuditQueue: { enqueue: jest.fn() } }));
jest.mock('@/services/callAudit/callAuditService', () => ({
  isFinished: (status: string) => status === 'done' || status === 'failed',
  startCallAudits: jest.fn(),
  usableMethod: jest.fn(),
}));
jest.mock('@/services/callAudit/methods', () => ({ AUDIT_METHODS: [{ id: 'method' }] }));
jest.mock('@/services/callAudit/deskCalls', () => ({ findCallDetails: jest.fn() }));
// The step also looks up uploaded recordings among its calls. There are none in these tests.
jest.mock('@/services/callAudit/recordings', () => ({
  findRecordingDetails: jest.fn(async () => new Map()),
  recordingIdOf: (ref: string) => (ref.startsWith('recording:') ? ref.slice('recording:'.length) : null),
  recordingRef: (id: string) => `recording:${id}`,
}));
jest.mock('@/utils/channelMembership', () => ({ listManagedDesks: jest.fn() }));
jest.mock('@/workflowsV2/rolePolicy', () => ({ WorkflowResourceRole: { Owner: 'owner' }, WorkflowResourceType: { Workflow: 'workflow' } }));
jest.mock('./context', () => ({ workspaceOf: () => 'workspace', workflowIdOf: () => 'workflow' }));

describe('When an audit is run', () => {
  const request = { callIds: ['call-1', 'call-2'], deskId: 'sales', ruleBookId: 'book', requestedBy: 'user' };
  const trigger = new CallAuditRequestedTrigger();

  it('takes the calls of its own desks only', () => {
    const event = { type: trigger.type, payload: request };
    expect(trigger.accepts(event, { deskIds: ['support', 'sales'] })).toBe(true);
    expect(trigger.accepts(event, { deskIds: ['support'] })).toBe(false);
  });

  it('has to name a desk', () => {
    expect(trigger.configSchema.safeParse({ deskIds: [] }).success).toBe(false);
  });
});

describe('Audit calls', () => {
  const paused = new Error('paused');
  const ctx = {
    runtime: { executionId: 'run', stepName: 'audit_calls' },
    pause: () => {
      throw paused;
    },
  } as unknown as StepExecutionContext;
  const startedAt = new Date('2026-12-28T10:00:00.000Z');
  const config = (callIds: string[]) => ({ callIds, ruleBookId: 'book', agentSide: 'right' as const, method: 'method' });
  const step = new AuditCallsStep();

  beforeEach(() => {
    (callAuditQueue.enqueue as jest.Mock).mockClear();
    (startCallAudits as jest.Mock).mockReset().mockResolvedValue(['audit-1', 'audit-2']);
    (findCallDetails as jest.Mock).mockResolvedValue(new Map([['call-1', { deskId: 'sales', agentName: 'Asha', startedAt }]]));
    (db.workflowResourcePermission.findMany as jest.Mock).mockResolvedValue([{ userId: 'left' }, { userId: 'support' }, { userId: 'owner' }]);
    (getUserIdentityData as jest.Mock).mockImplementation(async (id: string) => (id === 'left' ? null : { id }));
    (listManagedDesks as jest.Mock).mockImplementation(async (id: string) => [id === 'support' ? { id: 'support' } : { id: 'sales' }]);
  });

  it('puts every call in the queue as a job of its own, with the access of an active owner who manages the desk, and waits', async () => {
    await expect(step.execute(config(['call-1', 'call-2', 'call-1']), ctx)).rejects.toBe(paused);
    expect(startCallAudits).toHaveBeenCalledWith(
      { workspaceId: 'workspace', ruleBookId: 'book', method: 'method', agentSide: 'right', workflowExecutionId: 'run', workflowStepName: 'audit_calls' },
      [{ callId: 'call-1' }, { callId: 'call-2' }],
    );
    expect(callAuditQueue.enqueue).toHaveBeenCalledWith(['audit-1', 'audit-2'], { workspaceId: 'workspace', userId: 'owner' });
  });

  it('does not check calls of a desk that no owner of the workflow manages', async () => {
    (listManagedDesks as jest.Mock).mockResolvedValue([{ id: 'support', name: 'Support' }]);
    await expect(step.execute(config(['call-1']), ctx)).rejects.toThrow('owner does not manage the desk');
    expect(startCallAudits).not.toHaveBeenCalled();
  });

  it('takes 1 to 100 calls', async () => {
    await expect(step.execute(config([]), ctx)).rejects.toThrow('at least one call');
    await expect(step.execute(config(Array.from({ length: 101 }, (_, n) => `call-${n}`)), ctx)).rejects.toThrow('100 calls at most');
  });

  const moments = [{ startSeconds: 1, endSeconds: 4 }];
  const done = {
    id: 'audit-1',
    callId: 'call-1',
    status: 'done',
    error: null,
    results: [
      { ruleId: 'rule-1', ruleName: 'Greeting', result: 'broken', probability: 0.8, moments },
      { ruleId: 'rule-2', ruleName: 'Closing', result: 'unchecked', probability: null, moments: [] },
    ],
  };

  it('lists every call at the end, also one that failed', async () => {
    const failed = { id: 'audit-2', callId: 'call-2', status: 'failed', error: 'The call has no recording', results: [] };
    (db.callAudit.findMany as jest.Mock).mockResolvedValue([done, failed]);
    await expect(step.onResume({}, config([]), ctx)).resolves.toEqual({
      doneCount: 1,
      failedCount: 1,
      calls: [
        {
          callId: 'call-1',
          auditId: 'audit-1',
          agentName: 'Asha',
          startedAt: startedAt.toISOString(),
          fileName: null,
          status: 'done',
          error: null,
          brokenCount: 1,
          uncheckedCount: 1,
          brokenRules: [{ ruleId: 'rule-1', name: 'Greeting', probability: 0.8, moments }],
        },
        {
          callId: 'call-2',
          auditId: 'audit-2',
          agentName: 'Unknown agent',
          startedAt: null,
          fileName: null,
          status: 'failed',
          error: 'The call has no recording',
          brokenCount: 0,
          uncheckedCount: 0,
          brokenRules: [],
        },
      ],
    });
  });

  it('waits on while a call is still being checked', async () => {
    (db.callAudit.findMany as jest.Mock).mockResolvedValue([done, { ...done, id: 'audit-2', status: 'running' }]);
    await expect(step.onResume({}, config([]), ctx)).rejects.toBe(paused);
  });
});
