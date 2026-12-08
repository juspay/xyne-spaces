import type { DbDynamicDashboard } from '@/database/db';
import { Request, Response } from 'express';
import { X509Certificate } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { AccessType, api, DashboardAiCreateRequestSchema, DashboardRole, DashboardVisibility, QueryVisualizationType as SharedVisualizationType } from '@xyne/shared';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { ContractError, controller } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { AgentsConfig } from '@/agents/config';
import { runClawAgentStream, cancelClawAgentRun, type ClawRunRequest } from '@/services/clawAgentService';
import { buildDashboardContext } from '@/services/dynamicDashboard/promptRender';
import {
  DataSourceService,
  DataSourceConnectionError,
  type CreateDataSourceInput,
  type SourceType,
} from '@/services/dynamicDashboard/dataSource/DataSourceService';
import { SsrfBlockedError } from '@/utils/ssrfGuard';
import {
  executeQueryPlan,
  QueryExecError,
} from '@/services/dynamicDashboard/queryEngine';
import {
  createDashboardComponent,
  deleteDashboardComponent,
  setDashboardMeta,
  updateDashboardComponent,
  userCanReadDashboard,
} from '@/services/dynamicDashboard/componentWrites';
import { removeParticipantTx } from '@/bypassAcl/transactions/dashboardController';
import { resourceAccess } from '@/framework/dashboardAccess';
import { assertNoDashboardNameClash } from '@/services/dynamicDashboard/componentWrites';
import { QueryType } from '@xyne/shared';
import { resolveDashboardAccess } from '@/services/dynamicDashboard/componentWrites';
import { assertDashboardEditAccess } from '@/services/dynamicDashboard/componentWrites';

const readDataSources = resourceAccess('DATA_SOURCES', AccessType.READ);
const writeDataSources = resourceAccess('DATA_SOURCES', AccessType.WRITE);

export const notFound = (message: string): AppError => new AppError(message, 404);
export const forbidden = (message: string): AppError => new AppError(message, 403);

const STATUS_LABEL: Record<number, string> = {
  400: 'BadRequest',
  403: 'Forbidden',
  404: 'NotFound',
  409: 'Conflict',
};

const ms = (d: Date): number => d.getTime();

type DashboardRow = DbDynamicDashboard;
type ParticipantRow = Prisma.DashboardParticipantGetPayload<{}>;
type QueryRow = Prisma.DynamicDashboardQueryGetPayload<{}>;
type MappingRow = Prisma.DynamicDashboardQueryMappingGetPayload<{}>;

const toDashboard = (d: DashboardRow) => ({
  id: d.id,
  workspaceId: d.workspaceId,
  name: d.name,
  description: d.description ?? undefined,
  createdBy: d.createdBy,
  visibility: d.visibility,
  config: d.config,
  createdAt: ms(d.createdAt),
  updatedAt: ms(d.updatedAt),
});

const toParticipant = (p: ParticipantRow) => ({
  id: p.id,
  dashboardId: p.dashboardId,
  userId: p.userId,
  role: p.role,
  joinedAt: ms(p.joinedAt),
  updatedAt: ms(p.updatedAt),
});

const toQuery = (q: QueryRow) => ({
  id: q.id,
  title: q.title ?? undefined,
  queryType: q.queryType,
  queryJson: q.queryJson,
  visualType: q.visualType ?? undefined,
  position: q.position,
  config: q.config,
  createdBy: q.createdBy,
  createdAt: ms(q.createdAt),
  updatedAt: ms(q.updatedAt),
});

const toMapping = (m: MappingRow) => ({
  id: m.id,
  dashboardId: m.dashboardId,
  queryId: m.queryId,
  sequence: m.sequence,
  createdAt: ms(m.createdAt),
  updatedAt: ms(m.updatedAt),
});

// ---- Request body schemas ----
const createBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  visibility: z.nativeEnum(DashboardVisibility).optional(),
});

const componentInput = z.object({
  visualType: z.string(),
  title: z.string().optional(),
  queryJson: z.any(),
  position: z.string(),
  config: z.string().optional(),
});

const createWithComponentsBody = createBody.extend({
  components: z.array(componentInput).default([]),
});

const updateBody = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  visibility: z.nativeEnum(DashboardVisibility).optional(),
  config: z.string().optional(),
});

const addParticipantsBody = z.object({
  participants: z.array(
    z.object({ userId: z.string(), role: z.nativeEnum(DashboardRole) }),
  ),
});

const updateRoleBody = z.object({ role: z.nativeEnum(DashboardRole) });

const componentCreateBody = z.object({
  visualType: z.string(),
  title: z.string().optional(),
  queryJson: z.any(),
  position: z.string(),
  config: z.string().optional(),
  sequence: z.number().optional(),
});

const componentUpdateBody = z.object({
  visualType: z.string().optional(),
  title: z.string().optional(),
  queryJson: z.any().optional(),
  position: z.string().optional(),
  config: z.string().optional(),
});

const positionsBody = z.object({
  updates: z.array(z.object({ id: z.string(), position: z.string() })),
});

// ---- Data source schemas ----
function isParseableCertificate(pem: string): boolean {
  try {
    new X509Certificate(pem);
    return true;
  } catch {
    return false;
  }
}

const includedTableSchema = z.object({
  schemaName: z.string().min(1).max(255),
  tableName: z.string().min(1).max(255),
});

const createDataSourceBodySchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  sourceType: z.enum(['postgres', 'clickhouse']),
  connectionConfig: z.object({
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    user: z.string().min(1).max(255),
    password: z.string().min(1).max(1024),
    database: z.string().min(1).max(255),
    ssl: z.boolean().default(true),
    ca: z
      .string()
      .max(32_768)
      .refine(
        (s) => !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s),
        'This looks like a private key. Upload the CA certificate (server-ca.pem), not the key.',
      )
      .refine(
        isParseableCertificate,
        'Not a valid PEM certificate. Upload the CA file, e.g. server-ca.pem.',
      )
      .optional(),
  }),
  includedTables: z.array(includedTableSchema).max(10000).optional(),
});

const discoverTablesBodySchema = createDataSourceBodySchema.pick({
  sourceType: true,
  connectionConfig: true,
});

export class DashboardController {
  private readonly dataSourceService = new DataSourceService();

  // ---- context / response helpers ----
  /** The caller's user and workspace, or 401. */
  private authOf(user: { id?: string; workspaceId?: string } | undefined): { userId: string; workspaceId: string } {
    const userId = user?.id;
    const workspaceId = user?.workspaceId;
    if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    return { userId, workspaceId };
  }

  /** authOf for the untyped AI chat stream: writes the 401 and answers null. */
  private requireAuth(req: Request, res: Response): { userId: string; workspaceId: string } | null {
    try {
      return this.authOf(req.user);
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      res.status(error.status).json(error.body);
      return null;
    }
  }

  /** The 400 for a body that fails the handler's own schema (its field errors in `details`). */
  private invalidBody(parsed: z.ZodSafeParseError<unknown>): ContractError {
    return new ContractError(400, {
      error: 'ValidationError',
      message: 'Request body failed validation.',
      details: parsed.error.flatten(),
    });
  }

  // Business/permission failures are thrown as AppError with an explicit
  // status code; everything else is an unexpected 500. Prisma's unique-
  // constraint violation (the DB backstop behind assertNoNameClash) maps to 409.
  private errorFor(e: unknown, tag: string): ContractError {
    if (e instanceof ContractError) return e;
    if (e instanceof AppError) {
      return new ContractError(e.statusCode, { error: STATUS_LABEL[e.statusCode] ?? 'Error', message: e.message });
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return new ContractError(409, { error: 'Conflict', message: 'A dashboard with these values already exists in this workspace.' });
    }
    logger.error(`[DashboardCrud] ${tag} failed:`, e);
    return new ContractError(500, { error: 'InternalServerError', message: 'Request failed' });
  }

  // Creates the dashboard + OWNER participant (+ optional components) in one
  // transaction — shared by create and createWithComponents.
  private createDashboardTx(
    ctx: { userId: string; workspaceId: string },
    data: { name: string; description?: string | undefined; visibility?: DashboardVisibility | undefined },
    components: z.infer<typeof componentInput>[],
  ): Promise<DashboardRow> {
    const trimmedName = data.name.trim();
    return db.$transaction(async (tx) => {
      await assertNoDashboardNameClash(tx, ctx.workspaceId, trimmedName);
      const created = await tx.dynamicDashboard.create({
        data: {
          workspaceId: ctx.workspaceId,
          name: trimmedName,
          description: data.description?.trim(),
          createdBy: ctx.userId,
          visibility: data.visibility ?? DashboardVisibility.PRIVATE,
          config: '{}',
        },
      });
      await tx.dashboardParticipant.create({
        data: {
          workspaceId: ctx.workspaceId,
          dashboardId: created.id,
          userId: ctx.userId,
          role: DashboardRole.OWNER,
        },
      });
      for (let i = 0; i < components.length; i++) {
        const c = components[i]!;
        const query = await tx.dynamicDashboardQuery.create({
          data: {
            workspaceId: ctx.workspaceId,
            title: c.title ?? null,
            queryType: QueryType.external,
            queryJson: c.queryJson,
            visualType: c.visualType as SharedVisualizationType,
            position: c.position,
            config: c.config ?? '{}',
            createdBy: ctx.userId,
          },
        });
        await tx.dynamicDashboardQueryMapping.create({
          data: { workspaceId: ctx.workspaceId, dashboardId: created.id, queryId: query.id, sequence: i },
        });
      }
      return created;
    });
  }

  // =====================================================================
  // READS
  // =====================================================================

  // GET /api/dashboards?scope=mine|shared|all&limit=&offset=
  list = controller(api.dashboards.list, async (input) => {
    const ctx = this.authOf(input.user);
    const scope = (input.query.scope as string) ?? 'all';
    const limit = Math.min(Number(input.query.limit) || 50, 200);
    const offset = Math.max(Number(input.query.offset) || 0, 0);

    // Only list dashboards the requester can read (port of the old
    // DashboardsACL.canSelect): creator, PUBLIC, or a participant. Without
    // this, scope='all' would leak other users' PRIVATE dashboards.
    const readable: Prisma.DynamicDashboardWhereInput = {
      OR: [
        { createdBy: ctx.userId },
        { visibility: DashboardVisibility.PUBLIC },
        { participants: { some: { userId: ctx.userId } } },
      ],
    };
    const where: Prisma.DynamicDashboardWhereInput = {
      workspaceId: ctx.workspaceId,
      AND: [readable],
    };
    if (scope === 'mine') where.createdBy = ctx.userId;
    else if (scope === 'shared') where.createdBy = { not: ctx.userId };

    try {
      const [rows, total] = await Promise.all([
        db.dynamicDashboard.findMany({
          where,
          orderBy: { updatedAt: 'desc' },
          take: limit,
          skip: offset,
        }),
        db.dynamicDashboard.count({ where }),
      ]);
      return {
        dashboards: rows.map(toDashboard),
        total,
        hasMore: offset + rows.length < total,
      };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'list');
    }
  });

  // GET /api/dashboards/:id?queryType=internal|external|all
  getById = controller(api.dashboards.get, async (input) => {
    const ctx = this.authOf(input.user);
    const id = input.params.id!;
    const queryType = (input.query.queryType as string) ?? 'all';
    try {
      const dashboard = await db.dynamicDashboard.findUnique({ where: { id } });
      if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
        throw new ContractError(404, { error: 'NotFound', message: 'Dashboard not found' });
      }
      if (!(await userCanReadDashboard(dashboard as Parameters<typeof userCanReadDashboard>[0], ctx.userId))) {
        throw new ContractError(404, { error: 'NotFound', message: 'Dashboard not found' });
      }
      const [participants, mappings] = await Promise.all([
        db.dashboardParticipant.findMany({ where: { dashboardId: id } }),
        db.dynamicDashboardQueryMapping.findMany({
          where: { dashboardId: id },
          orderBy: { sequence: 'asc' },
          include: { query: true },
        }),
      ]);
      const tiles = mappings
        .filter((m) =>
          queryType === 'all' ? true : m.query.queryType === queryType,
        )
        .map((m) => ({ mapping: toMapping(m), query: toQuery(m.query) }));
      return {
        dashboard: toDashboard(dashboard),
        participants: participants.map(toParticipant),
        tiles,
      };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'getById');
    }
  });

  // GET /api/dashboards/:id/participants
  listParticipants = controller(api.dashboards.participants, async (input) => {
    const ctx = this.authOf(input.user);
    const id = input.params.id!;
    try {
      const dashboard = await db.dynamicDashboard.findUnique({ where: { id } });
      if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
        throw new ContractError(404, { error: 'NotFound', message: 'Dashboard not found' });
      }
      if (!(await userCanReadDashboard(dashboard as Parameters<typeof userCanReadDashboard>[0], ctx.userId))) {
        throw new ContractError(404, { error: 'NotFound', message: 'Dashboard not found' });
      }
      const participants = await db.dashboardParticipant.findMany({
        where: { dashboardId: id },
        orderBy: { joinedAt: 'asc' },
      });
      return { participants: participants.map(toParticipant) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'listParticipants');
    }
  });

  // =====================================================================
  // DASHBOARD WRITES
  // =====================================================================

  // POST /api/dashboards  — creates the dashboard + OWNER participant.
  create = controller(api.dashboards.create, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const parsed = createBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    try {
      const dashboard = await this.createDashboardTx(ctx, parsed.data, []);
      reply.status(201);
      return { dashboard: toDashboard(dashboard) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'create');
    }
  });

  // POST /api/dashboards/with-components
  createWithComponents = controller(api.dashboards.createWithComponents, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const parsed = createWithComponentsBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    try {
      const dashboard = await this.createDashboardTx(ctx, parsed.data, parsed.data.components);
      reply.status(201);
      return { dashboard: toDashboard(dashboard) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'createWithComponents');
    }
  });

  // PATCH /api/dashboards/:id — permission rules live in setDashboardMeta
  // (shared with the AI's set_dashboard_meta tool).
  update = controller(api.dashboards.update, async (input) => {
    const ctx = this.authOf(input.user);
    const id = input.params.id!;
    const parsed = updateBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    try {
      const updated = await setDashboardMeta(id, parsed.data, ctx);
      return { dashboard: toDashboard(updated) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'update');
    }
  });

  // DELETE /api/dashboards/:id  (owner-only cascade)
  remove = controller(api.dashboards.remove, async (input) => {
    const ctx = this.authOf(input.user);
    const id = input.params.id!;
    try {
      await db.$transaction(async (tx) => {
        const dashboard = await tx.dynamicDashboard.findUnique({ where: { id } });
        if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
          throw notFound('Dashboard not found');
        }
        const { isOwner } = await resolveDashboardAccess(tx, dashboard, ctx.userId);
        if (!isOwner) {
          throw forbidden('Only dashboard owners can delete the dashboard');
        }
        // App-side cascade (relationMode = "prisma" — no DB FKs).
        const mappings = await tx.dynamicDashboardQueryMapping.findMany({
          where: { dashboardId: id },
        });
        await tx.dynamicDashboardQueryMapping.deleteMany({ where: { dashboardId: id } });
        await tx.dynamicDashboardQuery.deleteMany({
          where: { id: { in: mappings.map((m) => m.queryId) } },
        });
        await tx.dashboardParticipant.deleteMany({ where: { dashboardId: id } });
        await tx.dynamicDashboard.delete({ where: { id } });
      });
      return { success: true };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'remove');
    }
  });

  // =====================================================================
  // PARTICIPANTS
  // =====================================================================

  // POST /api/dashboards/:id/participants
  addParticipants = controller(api.dashboards.addParticipants, async (input) => {
    const ctx = this.authOf(input.user);
    const dashboardId = input.params.id!;
    const parsed = addParticipantsBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    try {
      await db.$transaction(async (tx) => {
        const dashboard = await tx.dynamicDashboard.findUnique({ where: { id: dashboardId } });
        if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
          throw notFound("Dashboard doesn't exist");
        }
        const { isOwner, isEditor } = await resolveDashboardAccess(tx, dashboard, ctx.userId);
        if (!isOwner && !isEditor) {
          throw forbidden('Only dashboard owners or editors can add participants');
        }
        if (isEditor && parsed.data.participants.some((p) => p.role === DashboardRole.OWNER)) {
          throw forbidden('Editors cannot grant owner role');
        }
        for (const p of parsed.data.participants) {
          const user = await tx.user.findUnique({ where: { id: p.userId } });
          if (!user) continue;
          const existing = await tx.dashboardParticipant.findUnique({
            where: { dashboardId_userId: { dashboardId, userId: p.userId } },
          });
          if (existing) continue;
          await tx.dashboardParticipant.create({
            data: { workspaceId: ctx.workspaceId, dashboardId, userId: p.userId, role: p.role },
          });
        }
      });
      const participants = await db.dashboardParticipant.findMany({
        where: { dashboardId },
        orderBy: { joinedAt: 'asc' },
      });
      return { participants: participants.map(toParticipant) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'addParticipants');
    }
  });

  // DELETE /api/dashboards/:id/participants/:userId
  removeParticipant = controller(api.dashboards.removeParticipant, async (input) => {
    const ctx = this.authOf(input.user);
    const dashboardId = input.params.id!;
    const targetUserId = input.params.userId!;
    try {
      await removeParticipantTx(dashboardId, ctx, targetUserId);
      return { success: true };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'removeParticipant');
    }
  });

  // PATCH /api/dashboards/:id/participants/:userId
  updateParticipantRole = controller(api.dashboards.updateParticipantRole, async (input) => {
    const ctx = this.authOf(input.user);
    const dashboardId = input.params.id!;
    const targetUserId = input.params.userId!;
    const parsed = updateRoleBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    const { role } = parsed.data;
    try {
      const updated = await db.$transaction(async (tx) => {
        const dashboard = await tx.dynamicDashboard.findUnique({ where: { id: dashboardId } });
        if (!dashboard || dashboard.workspaceId !== ctx.workspaceId) {
          throw notFound("Dashboard doesn't exist");
        }
        const { isOwner, isEditor } = await resolveDashboardAccess(tx, dashboard, ctx.userId);
        if (!isOwner && !isEditor) {
          throw forbidden('Only dashboard owners or editors can update participant roles');
        }
        const target = await tx.dashboardParticipant.findUnique({
          where: { dashboardId_userId: { dashboardId, userId: targetUserId } },
        });
        if (!target) throw notFound('User is not a participant');
        if (isEditor && role === DashboardRole.OWNER) {
          throw forbidden('Editors cannot grant owner role');
        }
        if (isEditor && target.role === DashboardRole.OWNER) {
          throw forbidden('Editors cannot modify owner roles');
        }
        if (targetUserId === dashboard.createdBy) {
          throw forbidden("Cannot change dashboard creator's role");
        }
        return tx.dashboardParticipant.update({
          where: { id: target.id },
          data: { role },
        });
      });
      return { participant: toParticipant(updated) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'updateParticipantRole');
    }
  });

  // =====================================================================
  // TILES / COMPONENTS  (external queries linked via mapping)
  // =====================================================================

  // POST /api/dashboards/:id/components
  createComponent = controller(api.dashboards.createComponent, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const dashboardId = input.params.id!;
    const parsed = componentCreateBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    const c = parsed.data;
    try {
      const result = await createDashboardComponent(dashboardId, c, ctx);
      reply.status(201);
      return {
        query: toQuery(result.query),
        mapping: toMapping(result.mapping),
      };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'createComponent');
    }
  });

  // PATCH /api/dashboards/components/:queryId
  updateComponent = controller(api.dashboards.updateComponent, async (input) => {
    const ctx = this.authOf(input.user);
    const queryId = input.params.queryId!;
    const parsed = componentUpdateBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    const c = parsed.data;
    try {
      const updated = await updateDashboardComponent(queryId, c, ctx);
      return { query: toQuery(updated) };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'updateComponent');
    }
  });

  // PATCH /api/dashboards/:id/components/positions  (batch drag/resize)
  updatePositions = controller(api.dashboards.updatePositions, async (input) => {
    const ctx = this.authOf(input.user);
    const dashboardId = input.params.id!;
    const parsed = positionsBody.safeParse(input.body);
    if (!parsed.success) throw this.invalidBody(parsed);
    try {
      await db.$transaction(async (tx) => {
        await assertDashboardEditAccess(tx, dashboardId, ctx.userId, ctx.workspaceId);
        // All updated tiles must belong to this dashboard.
        const ids = parsed.data.updates.map((u) => u.id);
        const mappings = await tx.dynamicDashboardQueryMapping.findMany({
          where: { dashboardId, queryId: { in: ids } },
        });
        const allowed = new Set(mappings.map((m) => m.queryId));
        for (const u of parsed.data.updates) {
          if (!allowed.has(u.id)) {
            throw forbidden('Tile does not belong to this dashboard');
          }
          await tx.dynamicDashboardQuery.update({
            where: { id: u.id },
            data: { position: u.position },
          });
        }
      });
      return { success: true };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'updatePositions');
    }
  });

  // DELETE /api/dashboards/components/:queryId
  deleteComponent = controller(api.dashboards.deleteComponent, async (input) => {
    const ctx = this.authOf(input.user);
    const queryId = input.params.queryId!;
    try {
      await deleteDashboardComponent(queryId, ctx);
      return { success: true };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.errorFor(e, 'deleteComponent');
    }
  });

  // =====================================================================
  // AI CHAT (SSE proxy to the dashboard-ai Claw agent)
  // =====================================================================

  aiCreate = async (req: Request, res: Response): Promise<void> => {
    const ctx = this.requireAuth(req, res);
    if (!ctx) return;
    const { userId, workspaceId } = ctx;
    const user = req.user!;

    const parsed = DashboardAiCreateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'BadRequest',
        message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
      return;
    }
    const { prompt, dataSourceId, currentPlan, sessionId, lastError, dashboardId, focusedComponentId, newThread } =
      parsed.data;
    if (!dashboardId) {
      res.status(400).json({ error: 'BadRequest', message: 'dashboardId is required for the dashboard AI chat' });
      return;
    }

    const dataSource = await this.dataSourceService.findWorkspace(dataSourceId, workspaceId);
    if (!dataSource) {
      res.status(404).json({ error: 'NotFound', message: 'Data source not found' });
      return;
    }

    try {
      await db.$transaction((tx) =>
        assertDashboardEditAccess(tx, dashboardId, userId, workspaceId));
    } catch (e) {
      if (e instanceof AppError) {
        res.status(e.statusCode).json({ error: 'Forbidden', message: e.message });
        return;
      }
      throw e;
    }

    const cacConfig = await AgentsConfig.fetch().catch(() => AgentsConfig.defaults());
    const [tables, relationships] = await Promise.all([
      db.dataSourceTable.findMany({
        where: { dataSourceId },
        include: { columns: true },
        orderBy: [{ schemaName: 'asc' }, { tableName: 'asc' }],
        take: cacConfig.dataSourceIngestTableLimit,
      }),
      db.dataSourceRelationship.findMany({
        where: { dataSourceId },
        include: {
          fromColumn: { include: { table: true } },
          toColumn: { include: { table: true } },
        },
      }),
    ]);

    const dashboardContext = buildDashboardContext({
      dataSourceName: dataSource.name,
      sourceType: dataSource.sourceType,
      tables,
      relationships,
      currentPlan,
      focusedComponentId,
    });

    const errorBlock = lastError
      ? `Previous attempt failed at execution. Error:\n${lastError.slice(0, 500)}\n\nPlease correct the queryPlan and retry (re-check table/column names and join types with get_table_schema).\n\n`
      : '';

    const effectiveSessionId = newThread
      ? `dashboard-${dashboardId}-${uuidv4().slice(0, 8)}`
      : (sessionId ?? `dashboard-${dashboardId}`);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Content-Encoding', 'none');
    if (res.socket) res.socket.setNoDelay(true);
    res.flushHeaders();

    const pingInterval = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: 'ping' })}\n\n`);
        if (typeof (res as { flush?: () => void }).flush === 'function') {
          (res as unknown as { flush: () => void }).flush();
        }
      }
    }, config.dashboard.aiSsePingIntervalMs);

    // Tear down the upstream claw-auth fetch the moment the dashboard's SSE
    // connection drops — same safety net as xyneAIControllerV2.
    const upstreamAbort = new AbortController();
    const onClientClose = (): void => {
      if (!upstreamAbort.signal.aborted) upstreamAbort.abort();
    };
    res.on('close', onClientClose);

    const runReq: ClawRunRequest = {
      userId,
      spacesWorkspaceId: req.user?.workspaceId,
      userName: user.name ?? user.displayName ?? 'Unknown',
      userEmail: user.email ?? '',
      query: `${errorBlock}${prompt}`,
      agentSlug: 'dashboard-ai',
      provider: 'spaces',
      conversationId: effectiveSessionId,
      channelId: '',
      sessionId: effectiveSessionId,
      dataSourceId,
      draftId: dashboardId,
      ...(focusedComponentId ? { focusedComponentId } : {}),
      dashboardContext,
      webSearchEnabled: false,
      deepResearchEnabled: false,
      createCanvasEnabled: false,
    };

    try {
      const result = await runClawAgentStream(req, res, runReq, {
        signal: upstreamAbort.signal,
      });
      if (result.error) {
        res.write(
          `data: ${JSON.stringify({ type: 'error', message: result.error, recoverable: false })}\n\n`,
        );
      }
    } catch (streamError) {
      const message = streamError instanceof Error ? streamError.message : String(streamError);
      logger.error('[DashboardAI] stream failed', {
        userId,
        dashboardId,
        dataSourceId,
        error: message,
      });
      if (!res.writableEnded) {
        res.write(
          `data: ${JSON.stringify({ type: 'error', message, recoverable: false })}\n\n`,
        );
      }
    } finally {
      res.off('close', onClientClose);
      clearInterval(pingInterval);
    }

    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'end' })}\n\n`);
      res.end();
    }
  };


  aiCancel = controller(api.dashboard.ai.cancel, async (input) => {
    const ctx = this.authOf(input.user);
    const runId = input.params['runId'];
    if (!runId) {
      throw new ContractError(400, { error: 'BadRequest', message: 'runId is required' });
    }
    const result = await cancelClawAgentRun(
      input,
      ctx.userId,
      runId,
      input.user?.workspaceId,
    );
    if (!result.success) {
      throw new ContractError(502, { success: false, error: result.error ?? 'Cancel failed' });
    }
    return { success: true, runId, status: result.status };
  });

  // =====================================================================
  // QUERY EXECUTION (component data + preview)
  // =====================================================================

  queryGetComponentData = controller(api.dashboard.query.componentData, async (input) => {
    const ctx = this.authOf(input.user);
    const { userId, workspaceId } = ctx;

    const componentId = input.params['id'];
    if (!componentId) {
      throw new ContractError(400, { error: 'BadRequest', message: 'componentId is required' });
    }

    const component = await db.dynamicDashboardQuery.findUnique({ where: { id: componentId } });
    if (!component) {
      throw new ContractError(404, { error: 'NotFound', message: 'Component not found' });
    }

    const mapping = await db.dynamicDashboardQueryMapping.findFirst({ where: { queryId: componentId } });
    const dashboard = mapping
      ? await db.dynamicDashboard.findUnique({ where: { id: mapping.dashboardId } })
      : null;
    if (!dashboard || dashboard.workspaceId !== workspaceId) {
      if (!dashboard) {
        logger.warn('[DashboardQuery] orphan query (no dashboard mapping)', { componentId });
      }
      throw new ContractError(404, { error: 'NotFound', message: 'Component not found' });
    }

    if (!(await userCanReadDashboard(dashboard as Parameters<typeof userCanReadDashboard>[0], userId))) {
      throw new ContractError(404, { error: 'NotFound', message: 'Component not found' });
    }

    const plan: unknown = component.queryJson;
    const componentType = (component.visualType ?? undefined) as SharedVisualizationType | undefined;
    const bypassCache =
      input.query['bypassCache'] === '1' || input.query['bypassCache'] === 'true';

    try {
      const result = await executeQueryPlan(plan, { workspaceId, componentType, bypassCache });
      return {
        componentId,
        visualType: component.visualType,
        data: result.data,
        rows: result.rows,
        rowCount: result.rowCount,
        executedAt: new Date().toISOString(),
      };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.execErrorFor(e);
    }
  });

  queryPreview = controller(api.dashboard.query.preview, { checks: { dataSources: readDataSources } }, async (input) => {
    const ctx = this.authOf(input.user);
    const { workspaceId } = ctx;

    let plan: unknown;
    let visualType: SharedVisualizationType | undefined;
    let bypassCache = false;
    if (input.body && typeof input.body === 'object' && 'plan' in input.body) {
      plan = (input.body as { plan: unknown }).plan;
      const rawType = (input.body as { visualType?: unknown }).visualType;
      if (rawType !== undefined) {
        if (
          typeof rawType !== 'string' ||
          !(Object.values(SharedVisualizationType) as string[]).includes(rawType)
        ) {
          throw new ContractError(400, {
            error: 'BadRequest',
            message: `Invalid visualType: ${String(rawType)}`,
          });
        }
        visualType = rawType as SharedVisualizationType;
      }
      bypassCache = (input.body as { bypassCache?: unknown }).bypassCache === true;
    } else {
      plan = input.body;
    }

    try {
      const result = await executeQueryPlan(plan, { workspaceId, componentType: visualType, bypassCache });
      return {
        visualType,
        data: result.data,
        rows: result.rows,
        rowCount: result.rowCount,
        debug: result.debug,
        executedAt: new Date().toISOString(),
      };
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw this.execErrorFor(e);
    }
  });

  // =====================================================================
  // DATA SOURCES
  // =====================================================================

  dataSourcesList = controller(api.dashboard.datasource.list, { checks: { dataSources: readDataSources } }, async (input) => {
    const workspaceId = this.workspaceOf(input.user);
    try {
      const dataSources = await this.dataSourceService.list(workspaceId);
      return { dataSources };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[DataSource] list failed:', err);
      throw new ContractError(500, { error: 'InternalServerError' });
    }
  });

  dataSourcesGetConfig = controller(api.dashboard.datasource.config, { checks: { dataSources: readDataSources } }, async () => {
    return { ingestTableLimit: config.dataSource.ingestTableLimit };
  });

  dataSourcesCreate = controller(api.dashboard.datasource.create, { checks: { dataSources: writeDataSources } }, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const { userId, workspaceId } = ctx;

    const parsed = createDataSourceBodySchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, {
        error: 'ValidationError',
        message: 'Request body failed validation.',
        details: parsed.error.flatten(),
      });
    }

    const agentsConfig = await AgentsConfig.fetch().catch(() => AgentsConfig.defaults());
    const ingestLimit = agentsConfig.dataSourceIngestTableLimit;
    if (parsed.data.includedTables && parsed.data.includedTables.length > ingestLimit) {
      throw new ContractError(400, {
        error: 'ValidationError',
        message: `Too many tables selected: requested ${parsed.data.includedTables.length}, max is ${ingestLimit}.`,
        limit: ingestLimit,
      });
    }

    const createInput: CreateDataSourceInput = {
      workspaceId,
      name: parsed.data.name,
      description: parsed.data.description,
      sourceType: parsed.data.sourceType,
      connectionConfig: parsed.data.connectionConfig,
      createdBy: userId,
    };

    try {
      const { dataSource } = await this.dataSourceService.create(createInput);
      const queued = await this.dataSourceService.enqueueIngestion(
        dataSource.id,
        parsed.data.includedTables,
      );
      if (!queued) {
        throw new ContractError(503, {
          error: 'ServiceUnavailable',
          message:
            'Data source was created but ingestion could not be queued. Retry from the admin panel once the queue recovers.',
          id: dataSource.id,
        });
      }
      reply.status(202);
      return {
        id: dataSource.id,
        status: dataSource.ingestionStatus,
        name: dataSource.name,
        sourceType: dataSource.sourceType,
        createdAt: dataSource.createdAt,
      };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      if (err instanceof DataSourceConnectionError) {
        throw new ContractError(400, { error: 'DataSourceConnectionError', message: err.message });
      }
      logger.error('[DataSource] create failed:', err);
      throw new ContractError(500, {
        error: 'InternalServerError',
        message: 'Failed to create data source.',
      });
    }
  });

  dataSourcesGetById = controller(api.dashboard.datasource.get, { checks: { dataSources: readDataSources } }, async (input) => {
    const workspaceId = this.workspaceOf(input.user);
    const id = this.idOf(input.params);
    try {
      const detail = await this.dataSourceService.getDetail(id, workspaceId);
      if (!detail) {
        throw new ContractError(404, { error: 'NotFound' });
      }
      return detail;
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[DataSource] getById failed:', err);
      throw new ContractError(500, { error: 'InternalServerError' });
    }
  });

  dataSourcesGetSchema = controller(api.dashboard.datasource.schema, { checks: { dataSources: readDataSources } }, async (input) => {
    const workspaceId = this.workspaceOf(input.user);
    const id = this.idOf(input.params);
    try {
      const schema = await this.dataSourceService.getSchema(id, workspaceId);
      if (!schema) {
        throw new ContractError(404, { error: 'NotFound' });
      }
      return schema;
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[DataSource] getSchema failed:', err);
      throw new ContractError(500, { error: 'InternalServerError' });
    }
  });

  dataSourcesTest = controller(api.dashboard.datasource.test, { checks: { dataSources: writeDataSources } }, async (input) => {
    this.workspaceOf(input.user);
    const parsed = discoverTablesBodySchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { error: 'ValidationError', details: parsed.error.flatten() });
    }
    try {
      const probe = await this.dataSourceService.testConnection(
        parsed.data.sourceType as SourceType,
        parsed.data.connectionConfig,
      );
      if (probe.ok) {
        return { ok: true, version: probe.version };
      } else {
        throw new ContractError(400, { ok: false, error: probe.error ?? 'connection failed' });
      }
    } catch (err) {
      if (err instanceof ContractError) throw err;
      if (err instanceof SsrfBlockedError) {
        throw new ContractError(400, { ok: false, error: err.message });
      }
      logger.error('[DataSource] testConnection failed:', err);
      throw new ContractError(500, { ok: false, error: 'Internal error while testing connection.' });
    }
  });

  dataSourcesDiscoverTables = controller(api.dashboard.datasource.discoverTables, { checks: { dataSources: writeDataSources } }, async (input) => {
    this.workspaceOf(input.user);
    const parsed = discoverTablesBodySchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { error: 'ValidationError', details: parsed.error.flatten() });
    }
    try {
      const tables = await this.dataSourceService.discoverTables(
        parsed.data.sourceType as SourceType,
        parsed.data.connectionConfig,
      );
      return { tables };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      if (err instanceof SsrfBlockedError) {
        throw new ContractError(400, { error: 'SsrfBlockedError', message: err.message });
      }
      logger.error('[DataSource] discoverTables failed:', err);
      throw new ContractError(400, {
        error: 'DiscoveryError',
        message:
          err instanceof Error
            ? err.message
            : 'Could not list tables for the supplied connection.',
      });
    }
  });

  dataSourcesRemove = controller(api.dashboard.datasource.remove, { checks: { dataSources: writeDataSources } }, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const id = this.idOf(input.params);
    try {
      const ok = await this.dataSourceService.remove(id, ctx.workspaceId, ctx.userId);
      if (!ok) {
        throw new ContractError(404, { error: 'NotFound' });
      }
      reply.status(204);
      return null;
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[DataSource] remove failed:', err);
      throw new ContractError(500, { error: 'InternalServerError' });
    }
  });

  dataSourcesRefresh = controller(api.dashboard.datasource.refresh, { checks: { dataSources: writeDataSources } }, async (input, reply) => {
    const ctx = this.authOf(input.user);
    const id = this.idOf(input.params);
    try {
      const { found, includedTables } = await this.dataSourceService.requestRefresh(
        id,
        ctx.workspaceId,
        ctx.userId,
      );
      if (!found) {
        throw new ContractError(404, { error: 'NotFound' });
      }
      const queued = await this.dataSourceService.enqueueIngestion(id, includedTables);
      if (!queued) {
        throw new ContractError(503, {
          error: 'ServiceUnavailable',
          message: 'Refresh accepted but ingestion could not be queued. Retry once the queue recovers.',
          id,
        });
      }
      reply.status(202);
      return { id, status: 'pending' };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      logger.error('[DataSource] refresh failed:', err);
      throw new ContractError(500, { error: 'InternalServerError' });
    }
  });

  private workspaceOf(user: { workspaceId?: string } | undefined): string {
    if (!user?.workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    return user.workspaceId;
  }

  private idOf(params: { id?: string }): string {
    if (!params.id) throw new ContractError(400, { error: 'BadRequest', message: 'Missing id.' });
    return params.id;
  }

  private execErrorFor(e: unknown): ContractError {
    if (e instanceof ContractError) return e;
    if (e instanceof QueryExecError) {
      switch (e.kind) {
        case 'not_found':
          return new ContractError(404, { error: 'NotFound', message: e.message });
        case 'unauthorized':
          return new ContractError(403, { error: 'Forbidden', message: e.message });
        case 'invalid_plan':
          return new ContractError(400, { error: 'BadRequest', message: e.message });
        case 'shape_mismatch':
          return new ContractError(422, { error: 'ShapeMismatch', message: e.message, details: e.details });
        case 'execution_failed':
          // Return a generic message; the detail is logged server-side in QueryExecutor.
          return new ContractError(500, { error: 'InternalServerError', message: 'Query execution failed.' });
      }
    }
    logger.error('[DashboardQuery] unexpected error', { error: e });
    return new ContractError(500, { error: 'InternalServerError' });
  }
}







