import { continueWorkflowAfterCallAudit } from './workflowOperations';

const mockRuntime = { deliver: jest.fn(), resume: jest.fn() };
const mockPersistence = { getExecution: jest.fn(), getStep: jest.fn() };
const mockUnfinished = jest.fn();

jest.mock('@/workflowsV2/runtime', () => ({
  get workflowRuntime() {
    return mockRuntime;
  },
  get persistence() {
    return mockPersistence;
  },
}));
jest.mock('@/workflowsV2/agents/claw-provider', () => ({}));
jest.mock('@xyne/workflow-sdk', () => ({ GateCategory: {} }), { virtual: true });
jest.mock('@/database/client', () => ({
  db: {
    callAudit: {
      findUniqueOrThrow: async () => ({ workflowExecutionId: 'run-1', workflowStepName: 'loop:body#0/audit_call' }),
      count: (query: unknown) => mockUnfinished(query),
    },
  },
}));
jest.mock('./base', () => ({ asService: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn() } }));

beforeEach(() => {
  mockUnfinished.mockReset().mockResolvedValue(0);
  mockRuntime.deliver.mockReset().mockResolvedValue({ kind: 'applied' });
  mockRuntime.resume.mockReset();
  mockPersistence.getExecution.mockReset().mockResolvedValue({ status: 'EXTERNAL_WAIT' });
  mockPersistence.getStep.mockReset().mockResolvedValue({ status: 'EXTERNAL_WAIT' });
});

describe('continueWorkflowAfterCallAudit', () => {
  it('answers the waiting step without a person, whose role would be checked', async () => {
    await continueWorkflowAfterCallAudit('audit-1');
    expect(mockRuntime.deliver).toHaveBeenCalledWith(
      { executionId: 'run-1', stepId: 'audit_call', nodePath: 'loop:body#0/audit_call' },
      { payload: { auditId: 'audit-1' }, deliveryId: 'audit-1' },
    );
    expect(mockRuntime.resume).not.toHaveBeenCalled();
  });

  it('waits for the other calls of the step', async () => {
    mockUnfinished.mockResolvedValue(1);
    await continueWorkflowAfterCallAudit('audit-1');
    expect(mockUnfinished).toHaveBeenCalledWith({
      where: { workflowExecutionId: 'run-1', workflowStepName: 'loop:body#0/audit_call', status: { in: ['pending', 'running'] } },
    });
    expect(mockRuntime.deliver).not.toHaveBeenCalled();
  });

  it('fails while the step does not wait yet, so the job tries again', async () => {
    mockPersistence.getStep.mockResolvedValue({ status: 'RUNNING' });
    await expect(continueWorkflowAfterCallAudit('audit-1')).rejects.toThrow('not waiting');
    expect(mockRuntime.deliver).not.toHaveBeenCalled();
  });

  it('fails when the run does not take the answer', async () => {
    mockRuntime.deliver.mockResolvedValue({ kind: 'unknown' });
    await expect(continueWorkflowAfterCallAudit('audit-1')).rejects.toThrow('did not take');
  });

  it.each([
    ['the run has ended', () => mockPersistence.getExecution.mockResolvedValue({ status: 'CANCELLED' })],
    ['the step is done', () => mockPersistence.getStep.mockResolvedValue({ status: 'COMPLETED' })],
  ])('does nothing when %s', async (_name, arrange) => {
    arrange();
    await continueWorkflowAfterCallAudit('audit-1');
    expect(mockRuntime.deliver).not.toHaveBeenCalled();
  });
});
