import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Board config copy (/admin/board-config-copy). TICKET-MIGRATION admins. ──

/**
 * The controller re-checks each body with its own strict schema (400 `{ success: false, error:
 * 'Invalid request body', data, timestamp }`); these list the fields and their types.
 */
const prepareBody = z.object({
  sourceBoardId: z.string(),
  targetBoardId: z.string(),
  categories: z.object({ customFields: z.boolean(), roles: z.boolean(), stages: z.boolean() }),
  stageRemapOverrides: z.array(z.object({ oldStageId: z.string(), newStageId: z.string() })).optional(),
  /** false when left out. */
  dryRun: z.boolean().optional(),
});

const userOrRoleApprover = z.object({ approverId: z.string(), approverType: z.enum(['USER', 'ROLE']) });

const preparedStage = z.object({
  id: z.string(),
  name: z.string(),
  eta: z.number().optional(),
  sequenceNumber: z.number(),
  defaultTicketStatusV2: z.string(),
  requestApprovalOnEntry: z.boolean(),
  prStatuses: z.array(z.string()),
  approvers: z.array(userOrRoleApprover),
  formId: z.string().optional(),
});

const preparedTransition = z.object({
  id: z.string(),
  fromStageId: z.string().nullable(),
  toStageId: z.string(),
  formId: z.string().optional(),
  requiresApproval: z.boolean(),
  bypassApprovalForAutomation: z.boolean(),
  requestApprovalOnEntry: z.boolean(),
  visitSlaMode: z.string().optional(),
  fixedEtaHours: z.number().nullable().optional(),
  onReenter: z.string().optional(),
  approvers: z.array(z.object({ id: z.string(), approverId: z.string(), approverType: z.string() })),
});

/** The per-ticket work a prepared copy leaves; passed back verbatim to start-ticket-migration. */
const ticketMigrationPlan = z.object({
  targetBoardId: z.string(),
  workspaceId: z.string(),
  actorUserId: z.string(),
  ticketRemap: z.array(
    z.object({
      oldStageId: z.string(),
      oldStageName: z.string(),
      newStageId: z.string(),
      newStageName: z.string(),
      newStageEta: z.number().nullable(),
      newStageStatusV2: z.string(),
      futureStagesEtaHours: z.number(),
    }),
  ),
  fieldRepoints: z.array(z.object({ oldFieldId: z.string(), newFieldId: z.string() })),
  targetOldFormId: z.string().nullable(),
  clonedFormId: z.string().nullable(),
  snapshotPath: z.string(),
});

const prepared = z.object({
  snapshotPath: z.string(),
  customFieldsCopied: z.boolean(),
  rolesCopied: z.boolean(),
  newStageCount: z.number(),
  deletedOldStageCount: z.number(),
  ticketsToMigrate: z.number(),
  boardUpdate: z.object({
    boardId: z.string(),
    boardType: z.string(),
    /** The target board's complete metadata blob (free-form JSON). */
    metadata: z.record(z.string(), z.unknown()),
    stages: z.array(preparedStage).optional(),
    prStatusMappingIds: z.record(z.string(), z.string()).optional(),
  }),
  boardFormMapping: z
    .object({
      contextId: z.string(),
      contextType: z.string(),
      entityType: z.string(),
      formId: z.string(),
      mappingId: z.string(),
    })
    .nullable(),
  transitions: z.array(preparedTransition).nullable(),
  ticketMigration: ticketMigrationPlan.nullable(),
});

const boardRef = z.object({ id: z.string(), name: z.string(), boardType: z.string() });

/** `/admin/board-config-copy`: copy one board's configuration onto another. Key order is the mount order. */
export const boardConfigCopy = route('/board-config-copy', {
  /** The remap plan, plus `prepared` once the plan is fully resolved and `dryRun` is false. */
  prepare: {
    method: 'POST',
    path: '/prepare',
    body: prepareBody,
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({
        errors: z.array(z.string()),
        warnings: z.array(z.string()),
        sourceBoard: boardRef.optional(),
        targetBoard: boardRef.optional(),
        newStages: z
          .array(
            z.object({
              sourceStageId: z.string(),
              name: z.string(),
              defaultTicketStatusV2: z.string(),
              sequenceNumber: z.number(),
            }),
          )
          .optional(),
        oldStages: z
          .array(
            z.object({ id: z.string(), name: z.string(), defaultTicketStatusV2: z.string(), ticketCount: z.number() }),
          )
          .optional(),
        suggestedMapping: z.record(z.string(), z.string()).optional(),
        requiresExplicit: z.array(z.string()).optional(),
        prepared: prepared.optional(),
      }),
      timestamp: z.string(),
    }),
  },
  /** Enqueues the pending per-ticket migration; answers 202 with `jobId` (the target board id). */
  startTicketMigration: {
    method: 'POST',
    path: '/start-ticket-migration',
    /** `prepared.ticketMigration` from /prepare, sent back verbatim. */
    body: ticketMigrationPlan,
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({ jobId: z.string() }),
      timestamp: z.string(),
    }),
  },
});
