import { ZodError } from 'zod';
import { WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { ContractError, controller, type Reply } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import {
  CallAdminError,
  callAdminAccessService,
  type CallAdminAction,
  type CallAdminRelation,
} from '@/services/callAdminAccessService';
import { callAdminService, type CallAdminActor } from '@/services/callAdminService';
import {
  CallAdminChangeOwnerSchema,
  CallAdminListCallsQuerySchema,
  CallAdminListSeriesQuerySchema,
} from '@/validators/callValidator';
import type { DbCall } from '@/database/db';

/** `audit` is appended to the action's log line, for details the action/actor pair can't show. */
type CallActionResult<B extends Record<string, unknown>> = { status?: number; body?: B; audit?: string } | void;

/** One structured line per admin mutation — the audit trail until the audit tab lands. */
function logAdminAction(
  targetId: string,
  action: string,
  actor: CallAdminActor,
  relation: CallAdminRelation,
  audit?: string,
): void {
  logger.info(
    `[${targetId}] call_admin_action | action=${action}, actor=${actor.userId}, scope=${actor.scope}, relation=${relation}${audit ? `, ${audit}` : ''}`,
  );
}

/**
 * The other half of that trail. A panel every workspace member can reach needs the
 * refused attempts too, not just the ones that went through — a 403/404 says someone
 * reached for a call that isn't theirs, which is the part worth being able to look up.
 * Only those count: a 409 (wrong state) or 400 (bad input) is not a refusal.
 */
function logAdminDenial(
  targetId: string,
  action: string,
  actor: CallAdminActor | null,
  error: CallAdminError,
): void {
  if (error.status !== 403 && error.status !== 404) return;
  logger.warn(
    `[${targetId}] call_admin_action_denied | action=${action}, actor=${actor?.userId ?? 'unknown'}, scope=${actor?.scope ?? 'unknown'}, status=${error.status}, reason=${error.message}`,
  );
}

// The panel acts on calls the caller may not be on (SCRIBE:ADMIN sees the whole workspace), so the
// whole area runs workspace-scoped: `workspaceScoped: true` on its group in api/routes.ts, as the
// Express router's workspace-scope middleware did (see typedRouteWorkspaceScope in bypassAcl/requestAuthServices.ts).

/**
 * /api/calls/admin — the calls admin panel. Workspace-scoped, so the per-user call ACL
 * does not apply here: every handler resolves the caller's relation to the call and
 * asserts it against callAdminAccessService instead.
 */
export class CallAdminController {
  private async resolveActor(user: AuthenticatedUser | undefined): Promise<CallAdminActor> {
    if (!user?.id || !user.workspaceId) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }
    // Guests are limited to the channels they can currently access (CallsACL), which this
    // panel's relation checks don't model, so they don't get the panel at all.
    if (user.role === WorkspaceRole.GUEST) {
      throw new ContractError(403, { success: false, error: 'Guests cannot use the calls admin panel' });
    }
    const scope = await callAdminAccessService.getScope(user.id);
    return { userId: user.id, workspaceId: user.workspaceId, scope };
  }

  /** The refusal for a failed request (the caller throws it). */
  private handleError(error: unknown, failureMessage: string, targetId?: string): ContractError {
    if (error instanceof ContractError) return error;
    if (error instanceof ZodError) {
      return new ContractError(400, { success: false, error: error.issues[0]?.message ?? 'Invalid request' });
    }
    if (error instanceof CallAdminError) {
      return new ContractError(error.status, { success: false, error: error.message, ...error.details });
    }
    logger.error(`[${targetId ?? 'call_admin'}] call_admin_request_failed`, {
      error,
      stack: error instanceof Error ? error.stack : undefined,
    });
    return new ContractError(500, { success: false, error: failureMessage });
  }

  /**
   * Shared shape of every per-call action: resolve the call in the caller's workspace,
   * check the relation may run `action` and the call's state allows it, run it, log it.
   */
  private async callAction<B extends Record<string, unknown> = Record<never, never>>(
    user: AuthenticatedUser | undefined,
    callId: string,
    reply: Reply,
    action: CallAdminAction,
    failureMessage: string,
    run: (call: DbCall, actor: CallAdminActor) => Promise<CallActionResult<B>>,
  ): Promise<{ success: true } & B> {
    // Hoisted so a refusal can still name who was asking.
    let actor: CallAdminActor | null = null;
    try {
      actor = await this.resolveActor(user);

      const { call, relation } = await callAdminService.resolveCall(actor, callId);
      callAdminAccessService.assertCan(action, relation);
      callAdminAccessService.assertApplicable(action, call);

      const result = await run(call, actor);
      logAdminAction(call.externalId, action, actor, relation, result?.audit);
      reply.status(result?.status ?? 200);
      return { success: true as const, ...(result?.body as B) };
    } catch (error) {
      if (error instanceof CallAdminError) logAdminDenial(callId, action, actor, error);
      throw this.handleError(error, failureMessage, callId);
    }
  }

  /** GET /api/calls/admin/calls */
  listCalls = controller(api.calls.admin.listCalls, async (input) => {
    try {
      const actor = await this.resolveActor(input.user);

      const query = CallAdminListCallsQuerySchema.parse(input.query);
      if (query.scope === 'all' && actor.scope !== 'ORG') {
        throw new ContractError(403, { success: false, error: 'Scribe admin access is required to see every call' });
      }

      const { rows, nextCursor } = await callAdminService.listCalls(actor, {
        mineOnly: query.scope === 'mine',
        statuses: query.status,
        callTypes: query.type,
        search: query.search,
        summaryStatuses: query.summaryStatus,
        hasTranscript: query.hasTranscript,
        limit: query.limit,
        cursor: query.cursor,
      });
      return { success: true as const, rows, nextCursor };
    } catch (error) {
      throw this.handleError(error, 'Failed to list calls');
    }
  });

  /** GET /api/calls/admin/series */
  listSeries = controller(api.calls.admin.listSeries, async (input) => {
    try {
      const actor = await this.resolveActor(input.user);

      const query = CallAdminListSeriesQuerySchema.parse(input.query);
      if (query.scope === 'all' && actor.scope !== 'ORG') {
        throw new ContractError(403, { success: false, error: 'Scribe admin access is required to see every series' });
      }

      const { rows, nextCursor } = await callAdminService.listSeries(actor, {
        mineOnly: query.scope === 'mine',
        statuses: query.status,
        search: query.search,
        limit: query.limit,
        cursor: query.cursor,
      });
      return { success: true as const, rows, nextCursor };
    } catch (error) {
      throw this.handleError(error, 'Failed to list recurring series');
    }
  });

  /** POST /api/calls/admin/series/:seriesId/cancel — soft cancel of the series and its future instances. */
  cancelSeries = controller(api.calls.admin.cancelSeries, async (input) => {
    const { seriesId } = input.params;
    let actor: CallAdminActor | null = null;
    try {
      actor = await this.resolveActor(input.user);

      const { series, relation } = await callAdminService.resolveSeries(actor, seriesId);
      callAdminAccessService.assertCan('cancel', relation);
      callAdminAccessService.assertSeriesCancellable(series);

      const { cancelledCalls } = await callAdminService.cancelSeries(series);
      logAdminAction(series.id, 'cancelSeries', actor, relation);
      return { success: true as const, cancelledCalls };
    } catch (error) {
      if (error instanceof CallAdminError) logAdminDenial(seriesId, 'cancelSeries', actor, error);
      throw this.handleError(error, 'Failed to cancel series', seriesId);
    }
  });

  /** POST /api/calls/admin/calls/:callId/cancel — a single SCHEDULED call or instance. */
  cancelCall = controller(api.calls.admin.cancelCall, (input, reply) =>
    this.callAction(input.user, input.params.callId, reply, 'cancel', 'Failed to cancel call', async (call) => {
      await callAdminService.cancelCall(call);
    }),
  );

  /** POST /api/calls/admin/calls/:callId/force-end — 409 while the LiveKit room still exists. */
  forceEnd = controller(api.calls.admin.forceEnd, (input, reply) =>
    this.callAction(input.user, input.params.callId, reply, 'forceEnd', 'Failed to end call', async (call) => {
      await callAdminService.forceEnd(call);
    }),
  );

  /** POST /api/calls/admin/calls/:callId/unlink-transcript — storage files are kept. */
  unlinkTranscript = controller(api.calls.admin.unlinkTranscript, (input, reply) =>
    this.callAction(
      input.user,
      input.params.callId,
      reply,
      'unlinkTranscript',
      'Failed to unlink transcript',
      async (call, actor) => {
        await callAdminService.unlinkTranscript(call, actor.userId);
      },
    ),
  );

  /** POST /api/calls/admin/calls/:callId/reprocess-transcript — 202, runs in the background. */
  reprocessTranscript = controller(api.calls.admin.reprocessTranscript, (input, reply) =>
    this.callAction(
      input.user,
      input.params.callId,
      reply,
      'reprocessTranscript',
      'Failed to reprocess transcript',
      async (call) => {
        await callAdminService.reprocessTranscript(call);
        return { status: 202 };
      },
    ),
  );

  /**
   * POST /api/calls/admin/calls/:callId/regenerate-summary — 202 once marked pending.
   * Disabled (LLM): not mounted (`enabled: () => false`), as the Express route was commented out.
   */
  regenerateSummary = controller(
    api.calls.admin.regenerateSummary,
    { enabled: () => false },
    (input, reply) =>
      this.callAction(
        input.user,
        input.params.callId,
        reply,
        'regenerateSummary',
        'Failed to start summary regeneration',
        async (call) => {
          await callAdminService.regenerateSummary(call);
          return { status: 202, body: { status: 'pending' as const } };
        },
      ),
  );

  /**
   * POST /api/calls/admin/calls/:callId/owner
   *
   * `applyToSeries` writes rows beyond the call the wrapper just checked — the series
   * organizer and every future instance, which may belong to other people — so the
   * caller's relation to the SERIES is asserted before any of that is touched.
   */
  changeOwner = controller(api.calls.admin.changeOwner, (input, reply) =>
    this.callAction(input.user, input.params.callId, reply, 'changeOwner', 'Failed to change owner', async (call, actor) => {
      const body = CallAdminChangeOwnerSchema.parse(input.body);

      let seriesOrganizerId: string | null = null;
      if (body.applyToSeries) {
        if (!call.recurringSeriesId) {
          throw new CallAdminError('This call is not part of a recurring series', 400);
        }
        const { series, relation: seriesRelation } = await callAdminService.resolveSeries(
          actor,
          call.recurringSeriesId,
        );
        callAdminAccessService.assertCanChangeSeriesOwner(seriesRelation);
        seriesOrganizerId = series.organizerId;
      }

      // Ownership grants read access to the transcript, so an admin must not be able to
      // take a call for themselves. Re-asserting something you already own stays allowed.
      const alreadyOwner =
        call.createdByUserId === actor.userId && (!body.applyToSeries || seriesOrganizerId === actor.userId);
      if (body.newOwnerUserId === actor.userId && !alreadyOwner) {
        throw new CallAdminError('You cannot transfer ownership to yourself', 403);
      }

      const result = await callAdminService.transferOwnership(
        call,
        body.newOwnerUserId,
        body.applyToSeries,
        actor.userId,
      );
      return {
        body: { ...result },
        audit: `previousOwner=${call.createdByUserId}, newOwner=${body.newOwnerUserId}, applyToSeries=${body.applyToSeries}, transferredCalls=${result.transferredCallIds.length}`,
      };
    }),
  );
}

export const callAdminController = new CallAdminController();
