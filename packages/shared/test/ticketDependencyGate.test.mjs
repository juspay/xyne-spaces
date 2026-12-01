import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveDependencyState } from '../dist/tickets/dependencies/index.js';
import { buildDependencyContext } from '../dist/tickets/dependencies/context.js';
import {
  AUTOMATION_OVERRIDE_REASON,
  decideDependencyGate,
  dependencyGateErrorMessage,
  dependencyLatenessDays,
  dependencyOverrideSchema,
  evaluateDependencyGate,
  parseDependencyGateErrorMessage,
  resolveGateTargetStage,
} from '../dist/tickets/dependencies/gate.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30);

const stage = (id, boardId, sequenceNumber, status, name = id, eta = null) => ({
  id,
  boardId,
  name,
  sequenceNumber,
  defaultTicketStatusV2: status,
  eta,
});

const stages = [
  stage('d1', 'dev', 1, 'STARTED', 'Dev'),
  stage('d2', 'dev', 2, 'STARTED', 'QA'),
  stage('d3', 'dev', 3, 'STARTED', 'Release'),
  stage('d4', 'dev', 4, 'COMPLETED', 'Done'),
  stage('d5', 'dev', 5, 'CANCELLED', 'Dropped'),
  stage('p1', 'pay', 1, 'STARTED', 'In Dev'),
  stage('p2', 'pay', 2, 'STARTED', 'API ready'),
  stage('p3', 'pay', 3, 'COMPLETED', 'Shipped'),
];

const boards = [
  { id: 'dev', boardType: 'DEFAULT', metadata: {} },
  { id: 'pay', boardType: 'DEFAULT', metadata: {} },
];

const edge = (overrides = {}) => ({
  id: 'e1',
  kind: 'BLOCKS',
  blockerTicketId: 'blocker',
  dependentTicketId: 'dependent',
  strength: 'SOFT',
  gatedStageId: 'd3',
  satisfiedStageId: 'p2',
  satisfiedAt: null,
  reviewNeededAt: null,
  override: null,
  ...overrides,
});

const context = (tickets, extra = {}) =>
  buildDependencyContext({
    tickets,
    boards,
    stages,
    transitions: [],
    activeVisits: [],
    ...extra,
  });

const dependent = { id: 'dependent', boardId: 'dev', stageName: 'QA', statusV2: 'STARTED', eta: NOW };
const blocker = { id: 'blocker', boardId: 'pay', stageName: 'In Dev', statusV2: 'STARTED', eta: NOW };

test('context builder indexes next stages, global transitions and the newest active visit', () => {
  const built = buildDependencyContext({
    tickets: [dependent],
    boards,
    stages,
    transitions: [
      { boardId: 'dev', fromStageId: 'd2', toStageId: 'd3' },
      { boardId: 'dev', fromStageId: null, toStageId: 'd5' },
      { boardId: 'dev', fromStageId: 'd1', toStageId: 'd2' },
    ],
    activeVisits: [
      { ticketId: 'dependent', stageId: 'd2', stageEta: 222 },
      { ticketId: 'dependent', stageId: 'd2', stageEta: 111 },
    ],
  });
  assert.deepEqual([...built.nextStageIdsByTicket.get('dependent')].sort(), ['d3', 'd5']);
  assert.equal(built.ticketsById.get('dependent').activeStageEta, 222);
  assert.equal(built.stagesByBoard.get('dev').length, 5);
});

test('context builder tolerates tickets on stages that no longer exist', () => {
  const built = context([{ ...dependent, stageName: 'Deleted' }]);
  assert.equal(built.ticketsById.get('dependent').activeStageEta, null);
  assert.deepEqual(built.nextStageIdsByTicket.get('dependent'), []);
});

test('a stage name move resolves to that stage; same stage and unknown names resolve to nothing', () => {
  const ctx = context([dependent]);
  assert.equal(resolveGateTargetStage(dependent, ctx, { stageName: 'Release' }).id, 'd3');
  assert.equal(resolveGateTargetStage(dependent, ctx, { stageName: 'QA' }), null);
  assert.equal(resolveGateTargetStage(dependent, ctx, { stageName: 'Nope' }), null);
  assert.equal(resolveGateTargetStage(dependent, ctx, {}), null);
});

test('a status-only move to a terminal status targets the first stage with that status', () => {
  const ctx = context([dependent]);
  assert.equal(resolveGateTargetStage(dependent, ctx, { statusV2: 'COMPLETED' }).id, 'd4');
  assert.equal(resolveGateTargetStage(dependent, ctx, { statusV2: 'CANCELLED' }).id, 'd5');
  assert.equal(resolveGateTargetStage(dependent, ctx, { statusV2: 'PAUSED' }), null);
  assert.equal(
    resolveGateTargetStage({ ...dependent, statusV2: 'COMPLETED' }, ctx, { statusV2: 'COMPLETED' }),
    null,
  );
  // An explicit stage move wins over the status that accompanies it.
  assert.equal(
    resolveGateTargetStage(dependent, ctx, { stageName: 'Release', statusV2: 'COMPLETED' }).id,
    'd3',
  );
});

test('evaluation classifies locked targets by effective strength and ignores unlocked ones', () => {
  const ctx = context([dependent, blocker]);
  const soft = evaluateDependencyGate(dependent, { stageName: 'Release' }, [edge()], ctx);
  assert.equal(soft.soft.length, 1);
  assert.equal(soft.hard.length, 0);
  const hard = evaluateDependencyGate(
    dependent,
    { stageName: 'Release' },
    [edge({ strength: 'HARD' })],
    ctx,
  );
  assert.equal(hard.hard.length, 1);
  const free = evaluateDependencyGate(dependent, { stageName: 'Dev' }, [edge()], ctx);
  assert.equal(free.hard.length + free.soft.length, 0);
  const none = evaluateDependencyGate(dependent, {}, [edge()], ctx);
  assert.equal(none.target, null);
});

test('a soft gate that was overridden once stays passed at every later stage', () => {
  const ctx = context([dependent, blocker]);
  const passed = edge({ override: { at: NOW, by: 'u1', reason: 'agreed with the owner' } });
  for (const target of ['Release', 'Done']) {
    const result = evaluateDependencyGate(dependent, { stageName: target }, [passed], ctx);
    assert.equal(result.hard.length + result.soft.length, 0, target);
  }
  // The link itself is untouched, and it no longer holds the ticket up.
  const state = deriveDependencyState(dependent, [passed], ctx, NOW);
  assert.equal(state.blockedBy.length, 1);
  assert.notEqual(state.primary, 'Blocked');
  assert.notEqual(state.primary, 'Gated later');
  assert.equal(deriveDependencyState(dependent, [edge()], ctx, NOW).primary, 'Blocked');
});

test('an override never softens a hard gate', () => {
  const ctx = context([dependent, blocker]);
  const stamped = edge({ strength: 'HARD', override: { at: NOW, by: 'u1', reason: 'old' } });
  const result = evaluateDependencyGate(dependent, { stageName: 'Release' }, [stamped], ctx);
  assert.equal(result.hard.length, 1);
  assert.equal(deriveDependencyState(dependent, [stamped], ctx, NOW).primary, 'Blocked');
});

test('a terminal gate cannot be skipped by a status-only completion', () => {
  const ctx = context([dependent, blocker]);
  const result = evaluateDependencyGate(
    dependent,
    { statusV2: 'COMPLETED' },
    [edge({ gatedStageId: null })],
    ctx,
  );
  assert.equal(result.soft.length, 1);
});

test('board policy can raise a soft edge to hard', () => {
  const hardBoards = [
    { id: 'dev', boardType: 'DEFAULT', metadata: { dependencyPolicy: { defaultStrength: 'HARD' } } },
    boards[1],
  ];
  const ctx = buildDependencyContext({
    tickets: [dependent, blocker],
    boards: hardBoards,
    stages,
    transitions: [],
    activeVisits: [],
  });
  const result = evaluateDependencyGate(dependent, { stageName: 'Release' }, [edge()], ctx);
  assert.equal(result.hard.length, 1);
});

const policy = { defaultStrength: 'SOFT', hardGateStageIds: [], automationOnSoftGate: 'PROCEED' };

test('no gating edges always allows the move', () => {
  const decision = decideDependencyGate({
    hard: [],
    soft: [],
    policy,
    isAutomation: false,
  });
  assert.deepEqual(decision, { allowed: true, overridden: [], reason: null });
});

test('a soft gate needs a reason from a person', () => {
  const soft = [edge()];
  const refused = decideDependencyGate({ hard: [], soft, policy, isAutomation: false, });
  assert.equal(refused.allowed, false);
  assert.equal(refused.code, 'DEPENDENCY_GATE_SOFT');
  const allowed = decideDependencyGate({
    hard: [],
    soft,
    policy,
    isAutomation: false,
    override: { reason: 'Unblocked by PM' },
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.reason, 'Unblocked by PM');
  assert.equal(allowed.overridden.length, 1);
});

test('automations pass soft gates under PROCEED and stop under STOP', () => {
  const soft = [edge()];
  const proceed = decideDependencyGate({ hard: [], soft, policy, isAutomation: true, });
  assert.equal(proceed.allowed, true);
  assert.equal(proceed.reason, AUTOMATION_OVERRIDE_REASON);
  const stop = decideDependencyGate({
    hard: [],
    soft,
    policy: { ...policy, automationOnSoftGate: 'STOP' },
    isAutomation: true,
  });
  assert.equal(stop.allowed, false);
  assert.equal(stop.code, 'DEPENDENCY_GATE_SOFT');
});

test('a hard gate refuses everyone, admins and overrides included', () => {
  const hard = [edge({ strength: 'HARD' })];
  const soft = [edge({ id: 'e2' })];
  for (const isAutomation of [false, true]) {
    const refused = decideDependencyGate({
      hard,
      soft,
      policy,
      isAutomation,
      override: { reason: 'Approved by CTO' },
    });
    assert.equal(refused.allowed, false);
    assert.equal(refused.code, 'DEPENDENCY_GATE_HARD');
    assert.equal(refused.edges.length, 2);
    assert.equal('canOverrideAsAdmin' in refused, false);
  }
});

test('override reasons are trimmed, required and bounded', () => {
  assert.equal(dependencyOverrideSchema.parse({ reason: '  ok  ' }).reason, 'ok');
  assert.throws(() => dependencyOverrideSchema.parse({ reason: '   ' }));
  assert.throws(() => dependencyOverrideSchema.parse({ reason: 'x'.repeat(501) }));
  assert.throws(() => dependencyOverrideSchema.parse({ reason: 'ok', by: 'someone' }));
});

test('gate error messages survive a round trip through a mutator failure', () => {
  const one = dependencyGateErrorMessage('DEPENDENCY_GATE_HARD', 1);
  assert.deepEqual(parseDependencyGateErrorMessage(`Mutation failed: ${one}`), {
    code: 'DEPENDENCY_GATE_HARD',
    count: 1,
  });
  const many = dependencyGateErrorMessage('DEPENDENCY_GATE_SOFT', 3);
  assert.deepEqual(parseDependencyGateErrorMessage(many), { code: 'DEPENDENCY_GATE_SOFT', count: 3 });
  assert.equal(parseDependencyGateErrorMessage('Network error'), null);
  assert.equal(parseDependencyGateErrorMessage(undefined), null);
});

test('lateness is the worst blocker slip in whole days and ignores satisfied edges', () => {
  const late = { ...blocker, eta: NOW + 5 * DAY };
  const ctx = context([dependent, late]);
  assert.equal(
    dependencyLatenessDays(dependent, [edge({ satisfiedStageId: 'p3' })], ctx),
    5,
  );
  assert.equal(
    dependencyLatenessDays(dependent, [edge({ satisfiedStageId: 'p3', satisfiedAt: NOW })], ctx),
    0,
  );
  assert.equal(dependencyLatenessDays({ ...dependent, eta: null }, [edge()], ctx), 0);
  const early = { ...blocker, eta: NOW - DAY };
  assert.equal(
    dependencyLatenessDays(dependent, [edge({ satisfiedStageId: 'p3' })], context([dependent, early])),
    0,
  );
});

test('a linear board with no terminal stage guards its last stage', async () => {
  const { lockedStageIds } = await import('../dist/tickets/dependencies/index.js');
  const board = { id: 'b', boardType: 'DEFAULT', metadata: null };
  const stages = ['one', 'two', 'three'].map((name, index) => ({
    id: name, boardId: 'b', name, sequenceNumber: index + 1, defaultTicketStatusV2: 'STARTED',
  }));
  assert.deepEqual(lockedStageIds(board, stages, null), ['three']);
  const withCompleted = stages.map((s) => (s.id === 'two' ? { ...s, defaultTicketStatusV2: 'COMPLETED' } : s));
  assert.deepEqual(lockedStageIds(board, withCompleted, null), ['two']);
});
