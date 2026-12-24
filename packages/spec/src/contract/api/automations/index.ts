import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableFile } from '../../../core/unreadable-file.js';
import { claw } from './claw/index.js';

// Automations (dashboard login). Every answer is `Cache-Control: no-store, max-age=0`. The bodies are
// checked by the controller with its own schemas (its 400s carry the zod issues, as before), so
// their fields are declared loosely here.

const field = z.unknown().optional();
const dateish = z.union([z.date(), z.string()]);

/**
 * A desk's auto-label rule, typed field by field (the controller re-checks it with
 * DeskLabelRulesPayloadSchema). `emailFilters` is the email-received trigger's config without `channelIds`.
 */
const deskLabelRulesBody = z.object({
  channelId: z.string(),
  labelName: z.string(),
  color: z.string().optional(),
  labelId: z.string().optional(),
  name: z.string().optional(),
  emailFilters: z.record(z.string(), z.unknown()).optional(),
  keepInInbox: z.boolean().optional(),
  applyToExisting: z.boolean().optional(),
});

/** The answer envelope of the automations API: `{ success, data, timestamp }`. */
const answer = <T extends z.ZodType>(data: T) => z.object({ success: z.boolean(), data, timestamp: z.string() });
const pagination = z.object({ limit: z.number(), nextCursor: z.string().nullable(), hasMore: z.boolean() });

const automationStatus = z.enum(['DRAFT', 'ACTIVE', 'DISABLED', 'PENDING_APPROVAL', 'REJECTED', 'REVOKED', 'AUTO_REVOKED', 'ARCHIVED']);
const runStatus = z.enum(['PENDING', 'SCHEDULED', 'RUNNING', 'EXTERNAL_WAIT', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED']);

/**
 * An automation (the backend's workflowToAutomation view). `config` is the automation config
 * (trigger and steps); the backend checks it on every write (validateConfig), so it is open here.
 */
const automationView = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: automationStatus,
  config: z.object({ trigger: z.unknown(), steps: z.array(z.unknown()) }),
  createdById: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
  automationSeriesId: z.string().nullable(),
  eventType: z.string(),
  priority: z.boolean().optional(),
});

/** A trigger type, as the editor lists them. */
const triggerMeta = z.object({
  type: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.enum(['manual', 'timer', 'event']),
  icon: z.string().optional(),
});
/** A step type, as the editor lists them. */
const stepMeta = z.object({
  type: z.string(),
  kind: z.enum(['action', 'control']),
  name: z.string(),
  description: z.string(),
  category: z.enum(['messaging', 'ticket', 'channel', 'external', 'ai', 'user', 'control', 'validator']),
  icon: z.string().optional(),
});

/** `/automations`. Key order is the mount order (as automations/routes/automation.routes.ts). */
export const automations = route('/automations', {
  /** Claw's reads (`/claw/...`, app login), before the `/:id` paths could capture them. */
  claw,
  schemaOperators: { method: 'GET', path: '/schema/operators', response: answer(z.array(z.object({ value: z.string(), label: z.string(), valueType: z.enum(['string', 'number', 'boolean', 'none', 'tag']) }))) },
  /**
   * Uploads a step's text templates (multipart: `stepId`, and up to 10 `files`, .txt / .md /
   * .html, 10MB each, 25MB in all). The files are streamed to storage before the fields are
   * read, so the handler checks `stepId` itself (a missing or non-text one is its 400
   * `{ success: false, error: 'stepId is required' }`) and removes the stored files on any
   * refusal. `originalFilename` is the name as uploaded (plaintext), not the stored row's.
   */
  uploadAttachment: {
    method: 'POST',
    path: '/attachments',
    body: z.object({ stepId: z.unknown().optional(), files: unreadableFile() }),
    response: answer(
      z.array(
        z.object({
          attachmentId: z.string(),
          originalFilename: z.string(),
          mimetype: z.enum(['text/plain', 'text/markdown', 'text/html']),
          size: z.number(),
          templatePaths: z.array(z.string()),
        }),
      ),
    ),
  },
  releaseAttachment: { method: 'DELETE', path: '/attachments/:attachmentId', params: z.object({ attachmentId: z.string().min(1) }), response: answer(z.object({ removed: z.boolean() })) },
  schemaTriggers: { method: 'GET', path: '/schema/triggers', response: answer(z.array(triggerMeta)) },
  schemaTrigger: { method: 'GET', path: '/schema/triggers/:type', params: z.object({ type: z.string().min(1) }), response: answer(triggerMeta.extend({
        /** JSON Schema documents (draft-7). */
        configSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.record(z.string(), z.unknown()),
        /** Only the webhook trigger: the URL to call. */
        webhookUrl: z.string().optional(),
      })) },
  schemaSteps: { method: 'GET', path: '/schema/steps', response: answer(z.array(stepMeta)) },
  schemaStep: { method: 'GET', path: '/schema/steps/:type', params: z.object({ type: z.string().min(1) }), response: answer(stepMeta.extend({
        /** JSON Schema documents (draft-7). */
        configSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.record(z.string(), z.unknown()),
      })) },
  validate: { method: 'POST', path: '/validate', body: z.object({ config: field }), response: answer(z.object({
        valid: z.boolean(),
        issues: z.array(z.object({ path: z.string(), code: z.enum(['shape', 'unknownReference', 'forwardReference', 'typeMismatch']), message: z.string() })),
      })) },
  createDeskLabelRules: { method: 'POST', path: '/desk-label-rules', body: deskLabelRulesBody, response: answer(z.object({
        automations: z.array(automationView),
        created: z.boolean(),
        backfill: z.enum(['enqueued', 'already-running', 'cooldown', 'inactive']).nullable(),
      })) },
  listDeskLabelRules: { method: 'GET', path: '/desk-label-rules', query: z.object({ channelId: z.string().optional(), limit: z.string().optional(), cursor: z.string().optional() }), response: answer(z.object({
        automations: z.array(automationView),
        counts: z.object({ total: z.number(), active: z.number() }),
        pagination,
      })) },
  startDeskLabelRuleBackfill: { method: 'POST', path: '/desk-label-rules/:id/backfill', params: z.object({ id: z.string().min(1) }), response: answer(z.object({ backfill: z.enum(['enqueued', 'already-running']) })) },
  deskLabelRuleBackfill: { method: 'GET', path: '/desk-label-rules/:id/backfill', params: z.object({ id: z.string().min(1) }), response: answer(z.object({
        /** The latest run; null once it aged out. */
        backfill: z
          .object({
            state: z.enum(['queued', 'running', 'completed', 'failed']),
            progress: z
              .object({
                total: z.number(),
                scanned: z.number(),
                matched: z.number(),
                labeled: z.number(),
                alreadyLabeled: z.number(),
                archived: z.number(),
                skipped: z.number(),
                stoppedEarly: z.boolean(),
              })
              .nullable(),
            failedReason: z.string().nullable(),
          })
          .nullable(),
      })) },
  setDeskLabelRuleStatus: { method: 'POST', path: '/desk-label-rules/:id', params: z.object({ id: z.string().min(1) }), body: z.object({ status: field }), response: answer(z.object({ automation: automationView })) },
  create: { method: 'POST', path: '', body: z.object({ name: field, description: field, config: field }), response: answer(z.object({ automation: automationView })) },
  list: { method: 'GET', path: '', query: z.object({ limit: z.string().optional(), cursor: z.string().optional() }), response: z.object({ success: z.boolean(), data: z.array(automationView), pagination, timestamp: z.string() }) },
  get: { method: 'GET', path: '/:id', params: z.object({ id: z.string().min(1) }), response: answer(automationView) },
  versions: { method: 'GET', path: '/:id/versions', params: z.object({ id: z.string().min(1) }), response: answer(z.array(automationView)) },
  update: { method: 'PUT', path: '/:id', params: z.object({ id: z.string().min(1) }), body: z.object({ name: field, description: field, config: field }), response: answer(z.object({ automation: automationView })) },
  submit: { method: 'POST', path: '/:id/submit', params: z.object({ id: z.string().min(1) }), response: answer(z.object({ automation: automationView })) },
  delete: { method: 'DELETE', path: '/:id', params: z.object({ id: z.string().min(1) }), response: answer(z.object({
        message: z.string(),
        /** Set when a personal desk rule was archived at once; otherwise an archive request went to the admins. */
        automation: automationView.optional(),
      })) },
  clawAgents: { method: 'GET', path: '/claw/agents', response: answer(z.array(
        z.object({
          id: z.string(),
          slug: z.string(),
          name: z.string(),
          description: z.string(),
          enabled: z.boolean(),
          isDefault: z.boolean(),
          color: z.string(),
          spacesAppId: z.string().nullable().optional(),
          spacesAppUserId: z.string().nullable().optional(),
        }),
      )) },
  runs: { method: 'GET', path: '/:automationId/runs', params: z.object({ automationId: z.string().min(1) }), query: z.object({ limit: z.string().optional(), cursor: z.string().optional(), status: z.string().optional(), from: z.string().optional(), to: z.string().optional() }), response: answer(z.object({
        runs: z.array(
          z.object({
            id: z.string(),
            automationId: z.string(),
            status: runStatus,
            /** Null when the caller may not see run data (only the author and AUTOMATIONS admins can). */
            error: z.string().nullable(),
            startedAt: dateish,
            completedAt: dateish.nullable(),
          }),
        ),
        nextCursor: z.string().nullable(),
      })) },
  run: { method: 'GET', path: '/runs/:executionId', params: z.object({ executionId: z.string().min(1) }), response: answer(z.object({
        /** Without run-data access: error null, triggerData and context empty. */
        run: z.object({
          id: z.string(),
          automationId: z.string(),
          status: runStatus,
          error: z.string().nullable(),
          triggerData: z.record(z.string(), z.unknown()),
          context: z.record(z.string(), z.unknown()),
          startedAt: dateish,
          completedAt: dateish.nullable(),
        }),
        state: z.object({ context: z.string().nullable(), currentStepIndex: z.number() }).nullable(),
        steps: z.array(
          z.object({
            id: z.string(),
            stepName: z.string().nullable(),
            status: z.string().nullable(),
            data: z.unknown(),
            createdAt: dateish,
            updatedAt: dateish,
          }),
        ),
      })) },
  webhook: { method: 'GET', path: '/:automationId/webhook', params: z.object({ automationId: z.string().min(1) }), response: answer(z.object({ url: z.string(), issued: z.boolean() })) },
  issueWebhook: { method: 'POST', path: '/:automationId/webhook', params: z.object({ automationId: z.string().min(1) }), body: z.object({ rotate: field }), response: answer(z.object({
        /** Shown once: null when a secret was already issued (rotate to get a new one). */
        url: z.string().nullable(),
        alreadyIssued: z.boolean(),
      })) },
});
