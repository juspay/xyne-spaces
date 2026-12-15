import type { Prisma } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import { DatabaseClient, readReplicaDb } from '@/database/client';
import {
  DeskMetricKey,
  DeskMetricsAgentRow,
  DeskMetricsAiCategoryCount,
  DeskMetricsAiSubCategoryCount,
  DeskMetricsCustomFieldBreakdown,
  DeskMetricsCustomFieldSummary,
  DeskMetricsDateBasis,
  DeskMetricsDeskSummary,
  DeskMetricsPartial,
  DeskMetricsResponse,
  DeskMetricsTicketRow,
  TicketPriority,
  TicketReferenceRelation,
  TicketStatusV2,
  UNCLASSIFIED_AI_CATEGORY,
} from '@xyne/shared';
import { logger } from '@/utils/logger';
import {
  buildDeskMetricsSql,
  deskAgentOwnership,
  deskAgentReplies,
  deskCohortPositions,
  deskCsatStats,
  deskEmailRepliesCount,
  deskFrtRtAggregates,
  deskTicketTimes,
  deskTrendCounts,
  type DeskMetricsSql,
} from '@/bypassAcl/deskMetricsRepository';
import {
  findFormEntityValueTexts,
  findTicketFormEntityValueColumns,
} from '@/database/repositories/formEntityValueRepository';

/**
 * Desk metrics. The counts, averages and times come from raw SQL in
 * bypassAcl/deskMetricsRepository.ts, which returns numbers only; everything shown next to them
 * (ticket fields, names, tags, custom fields, stage history) is read here with plain queries and
 * joined back by position.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BREAKDOWN_VALUES_PER_FIELD = 25;
const PRISMA_IN_CHUNK = 1000;

/** Everything both entry points need to describe one metrics run. */
export interface DeskMetricsQueryParams {
  channelId: string;
  timeRange?: string;
  dateBasis?: DeskMetricsDateBasis;
  frtStageNames: string[];
  assigneeIds: string[];
  stageNames: string[];
  priorities: TicketPriority[];
  userGroupIds: string[];
  tagValues: string[];
  aiCategories?: string[];
  aiSubCategories?: string[];
  customFieldFilter?: {
    keys: string[];
    perKeyFilters?: Record<string, { values?: string[]; textTerms?: string[] }>;
  };
}

/** One metrics run: its client, range and filters, and the SQL built for it. */
interface MetricsContext {
  db: Db;
  channelId: string;
  gte: Date;
  lte: Date;
  assigneeIds: string[];
  /** Stages a ticket counts as disposed in: any whose default status is not To Do or Started. */
  disposedStageNames: string[];
  sql: DeskMetricsSql;
}

export class DeskMetricsRepository {
  private getDbInstance() {
    const replica = readReplicaDb;
    if (replica) {
      logger.info('[DeskMetrics] Using read replica database');
      return replica;
    }
    return DatabaseClient.getInstance();
  }

  /**
   * Extends the shared analytics presets ('today'/'7d'/'30d'/custom)
   * with the ranges the reused dashboard TimeRangePicker emits
   * ('1h'/'24h'/'1y'/'all').
   */
  private resolveRange(timeRange: string | undefined): { gte: Date; lte: Date } {
    const now = new Date();
    const parts = timeRange?.split('_');
    if (parts?.length === 2) {
      const fromMs = Number(parts[0]);
      const toMs = Number(parts[1]);
      if (Number.isFinite(fromMs) && Number.isFinite(toMs)) {
        return { gte: new Date(fromMs), lte: new Date(toMs) };
      }
    }
    return { gte: new Date(now.getTime() - 7 * DAY_MS), lte: now };
  }

  private async buildContext(params: DeskMetricsQueryParams): Promise<MetricsContext> {
    const db = this.getDbInstance();
    const { gte, lte } = this.resolveRange(params.timeRange);
    const { resolved, disposed } = await this.disposedStageNamesForChannel(params.channelId);
    return {
      db,
      channelId: params.channelId,
      gte,
      lte,
      assigneeIds: params.assigneeIds,
      disposedStageNames: disposed,
      sql: buildDeskMetricsSql({ ...params, gte, lte, resolvedStageNames: resolved }),
    };
  }

  /**
   * Every ticket with an activity on the desk in the range: a superset of the cohort, which is built
   * from those activities. Raw SQL refers to these tickets by position, never by id or field.
   */
  private deskTickets(db: Db, channelId: string, gte: Date, lte: Date): Promise<DeskTicket[]> {
    return db.ticket.findMany({
      where: { activities: { some: { channelId, timestamp: { gte, lte } } } },
      select: DESK_TICKET_SELECT,
    });
  }

  /** The cohort's rows, in the SQL's own order and multiplicity, as the desk tickets they point at. */
  private async cohortRows(db: Db, sql: DeskMetricsSql, tickets: DeskTicket[]): Promise<DeskTicket[]> {
    if (tickets.length === 0) return [];
    return pickByPosition(await deskCohortPositions(db, sql, tickets.map((t) => t.id)), tickets);
  }

  /**
   * Dashboard payload — every metric, every cohort ticket row.
   */
  async getMetrics(params: DeskMetricsQueryParams): Promise<DeskMetricsResponse<UnreadableString>> {
    const ctx = await this.buildContext(params);
    const { db, channelId, gte, lte, sql } = ctx;

    const tickets = await this.deskTickets(db, channelId, gte, lte);
    const cohort = await this.cohortRows(db, sql, tickets);
    const tagsByTicket = await this.ticketTags(db, distinctIds(cohort));

    const [aggregates, ticketRows, emailRepliesInRange, csat, trend, agents] = await Promise.all([
      deskFrtRtAggregates(db, sql),
      this.ticketRows(db, ctx, tickets, { withStageMoves: true, tagsByTicket }),
      deskEmailRepliesCount(db, sql),
      deskCsatStats(db, sql),
      this.trendByDay(db, ctx),
      this.agentPerformance(db, ctx, cohort),
    ]);

    return {
      range: { from: gte.toISOString(), to: lte.toISOString() },
      frt: { avgSeconds: aggregates.avgFrt, respondedTickets: aggregates.responded },
      rt: { avgSeconds: aggregates.avgRt, resolvedTickets: aggregates.resolved },
      csat,
      counts: {
        openedInRange: aggregates.opened,
        emailRepliesInRange,
        stageCounts: stageCountsOf(cohort),
      },
      priority: priorityCountsOf(cohort),
      trend,
      tagCategories: tagCategoryCountsOf(cohort, tagsByTicket),
      tagBreakdown: tagCountsOf(cohort, tagsByTicket),
      tickets: ticketRows,
      agents,
    };
  }

  /**
   * Agent-facing run: computes only the requested metrics and only as many
   * ticket rows as were asked for. Everything else is identical to getMetrics
   */
  async queryMetrics(
    params: DeskMetricsQueryParams & {
      metrics: DeskMetricKey[];
      includeTickets?: number;
      customFieldBreakdown?: string[];
    }
  ): Promise<DeskMetricsPartial<UnreadableString>> {
    const ctx = await this.buildContext(params);
    const { db, channelId, gte, lte, sql } = ctx;

    const wanted = new Set(params.metrics);
    const needsAggregate = wanted.has('frt') || wanted.has('rt') || wanted.has('counts');
    const needsCounts = wanted.has('counts');
    // Fetch one extra row so the caller can tell a full page from a truncated one.
    const ticketLimit =
      wanted.has('tickets') && params.includeTickets && params.includeTickets > 0
        ? params.includeTickets
        : null;
    // A named breakdown implies the field work even if 'customFields' wasn't asked for.
    const breakdownFields = params.customFieldBreakdown ?? [];
    const needsFields = wanted.has('customFields') || breakdownFields.length > 0;
    const needsCohort =
      needsCounts || wanted.has('priority') || wanted.has('agents') || wanted.has('tags') ||
      wanted.has('aiCategories') || needsFields;

    const tickets = needsCohort || ticketLimit ? await this.deskTickets(db, channelId, gte, lte) : [];
    const cohort = needsCohort ? await this.cohortRows(db, sql, tickets) : [];
    const [tagsByTicket, fieldValues] = await Promise.all([
      wanted.has('tags') ? this.ticketTags(db, distinctIds(cohort)) : null,
      needsFields ? this.dedupedFieldValues(db, distinctIds(cohort)) : null,
    ]);

    const [aggregates, ticketRows, emailRepliesInRange, csat, trend, agents, customFieldBreakdown] = await Promise.all([
      needsAggregate ? deskFrtRtAggregates(db, sql) : null,
      ticketLimit
        ? this.ticketRows(db, ctx, tickets, {
            limit: ticketLimit + 1,
            // Agent rows are capped to stay small, so they leave out stage history.
            withStageMoves: false,
          })
        : null,
      needsCounts ? deskEmailRepliesCount(db, sql) : null,
      wanted.has('csat') ? deskCsatStats(db, sql) : null,
      wanted.has('trend') ? this.trendByDay(db, ctx) : null,
      wanted.has('agents')
        ? this.agentPerformance(db, ctx, cohort)
        : null,
      fieldValues && breakdownFields.length > 0 ? this.customFieldBreakdown(fieldValues, breakdownFields) : null,
    ]);

    const result: DeskMetricsPartial<UnreadableString> = {
      range: { from: gte.toISOString(), to: lte.toISOString() },
    };

    if (aggregates) {
      if (wanted.has('frt')) {
        result.frt = { avgSeconds: aggregates.avgFrt, respondedTickets: aggregates.responded };
      }
      if (wanted.has('rt')) {
        result.rt = { avgSeconds: aggregates.avgRt, resolvedTickets: aggregates.resolved };
      }
      if (wanted.has('counts')) {
        result.counts = {
          openedInRange: aggregates.opened,
          emailRepliesInRange: emailRepliesInRange ?? 0,
          stageCounts: stageCountsOf(cohort),
        };
      }
    }
    if (csat) result.csat = csat;
    if (wanted.has('priority')) result.priority = priorityCountsOf(cohort);
    if (trend) result.trend = trend;
    if (agents) result.agents = agents;
    if (tagsByTicket) {
      result.tagCategories = tagCategoryCountsOf(cohort, tagsByTicket);
      result.tagBreakdown = tagCountsOf(cohort, tagsByTicket);
    }
    if (fieldValues && wanted.has('customFields')) result.customFields = customFieldSummaryOf(fieldValues);
    if (customFieldBreakdown) result.customFieldBreakdown = customFieldBreakdown;
    if (wanted.has('aiCategories')) {
      result.aiCategoryCounts = aiCategoryCountsOf(cohort);
      result.aiSubCategoryCounts = aiSubCategoryCountsOf(cohort);
    }
    if (ticketRows && ticketLimit) {
      result.ticketsTruncated = ticketRows.length > ticketLimit;
      result.tickets = ticketRows.slice(0, ticketLimit);
    }

    return result;
  }


  /**
   * Every desk in the caller's workspace that the caller participates in.
   */
  async listAccessibleDesks(
    workspaceId: string,
    userId: string
  ): Promise<DeskMetricsDeskSummary[]> {
    const db = this.getDbInstance();

    const preferences = await db.emailChannelPreference.findMany({
      where: { workspaceId },
      select: { channelId: true, deskType: true, metricsEnabled: true },
    });
    if (preferences.length === 0) return [];

    const channelIds = preferences.map(p => p.channelId);
    // Membership is the same gate the per-desk endpoints apply, checked in bulk
    // here so listing 50 desks is one query rather than 50.
    const memberships = await db.channelParticipant.findMany({
      where: { userId, channelId: { in: channelIds } },
      select: { channelId: true },
    });
    const allowed = new Set(memberships.map(m => m.channelId));
    if (allowed.size === 0) return [];

    const channels = await db.channel.findMany({
      where: { id: { in: [...allowed] }, workspaceId },
      select: { id: true, name: true },
    });
    const nameById = new Map(channels.map(c => [c.id, c.name]));

    return preferences
      .filter(p => allowed.has(p.channelId) && nameById.has(p.channelId))
      .map(p => ({
        channelId: p.channelId,
        channelName: nameById.get(p.channelId) ?? null,
        deskType: p.deskType,
        metricsEnabled: p.metricsEnabled === true,
      }))
      .sort((a, b) => (a.channelName ?? '').localeCompare(b.channelName ?? ''));
  }

  /**
   * Text of the given form_entity_values rows (sealed), read through Prisma on the primary, whose
   * client decrypts it; the replica's does not. A row missing here is left out by the caller, never
   * replaced by the raw column, which may be ciphertext.
   */
  private async textValuesById(ids: string[]): Promise<Map<string, UnreadableString>> {
    const out = new Map<string, UnreadableString>();
    if (ids.length === 0) return out;
    const db = DatabaseClient.getInstance();
    for (let i = 0; i < ids.length; i += PRISMA_IN_CHUNK) {
      const rows = await findFormEntityValueTexts(db, ids.slice(i, i + PRISMA_IN_CHUNK));
      for (const r of rows) if (r.textValue !== null) out.set(r.id, r.textValue);
    }
    return out;
  }

  /**
   * One value per (ticket, field), newest wins. form_entity_values is unique on
   * (entityId, entityType, fieldId, contextId, version), so a ticket can carry
   * several rows for the same field across stage context and version — without
   * this dedup a breakdown would double-count them. Read with the same client as the raw
   * SQL it replaces, so a text value is what that SQL saw; its display text is read through
   * textValuesById.
   */
  private async dedupedFieldValues(db: Db, ticketIds: string[]): Promise<DedupedFieldValue[]> {
    const values = await inChunks(ticketIds, (chunk) =>
      findTicketFormEntityValueColumns(db, chunk),
    );
    const fieldIds = [...new Set(values.map((v) => v.fieldId))];
    const [globalFields, formFields] = await Promise.all([
      inChunks(fieldIds, (chunk) =>
        db.globalField.findMany({ where: { id: { in: chunk } }, select: { id: true, fieldName: true } }),
      ),
      inChunks(fieldIds, (chunk) =>
        db.formFields.findMany({ where: { id: { in: chunk } }, select: { id: true, fieldName: true } }),
      ),
    ]);
    const globalName = new Map(globalFields.map((f) => [f.id, f.fieldName]));
    const formName = new Map(formFields.map((f) => [f.id, f.fieldName]));

    const newest = new Map<string, (typeof values)[number] & { fieldName: string | null }>();
    for (const v of values) {
      const fieldName = globalName.get(v.fieldId) ?? formName.get(v.fieldId) ?? null;
      const key = `${v.entityId}\u0000${fieldName === null ? '\u0001' : `\u0002${fieldName}`}`;
      const seen = newest.get(key);
      const newer =
        !seen ||
        v.updatedAt.getTime() > seen.updatedAt.getTime() ||
        (v.updatedAt.getTime() === seen.updatedAt.getTime() && v.id > seen.id);
      if (newer) newest.set(key, { ...v, fieldName });
    }

    return [...newest.values()].map((v): DedupedFieldValue => {
      const items = [...v.items]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((i) => i.item);
      // A text stands in by its hash (it is sealed): its display text is read by id
      // (textValuesById), and equal texts share the hash.
      const fieldValue =
        (v.textValue !== null ? v.textHash : null) ??
        v.plainValue ??
        (v.numberValue !== null ? String(v.numberValue) : null) ??
        (v.boolValue !== null ? String(v.boolValue) : null) ??
        (v.dateValue ? v.dateValue.toISOString() : null) ??
        (items.length > 0 ? items.join(', ') : null);
      return {
        ticketId: v.entityId,
        fieldName: v.fieldName,
        valueId: v.id,
        multiValue: v.items.length > 0,
        textHash: v.textHash,
        isText: v.textValue !== null,
        fieldValue,
        items,
      };
    });
  }

  /** Value distribution for the named custom fields; a text goes out sealed, as `text`. */
  private async customFieldBreakdown(
    fieldValues: DedupedFieldValue[],
    fields: string[]
  ): Promise<DeskMetricsCustomFieldBreakdown<UnreadableString>[]> {
    if (fields.length === 0) return [];
    const wanted = new Set(fields);
    const groups = new Map<string, { field: string; multiValue: boolean; value: string; valueKey: string; textValueId: string | null; tickets: Set<string> }>();
    for (const e of expandFieldValues(fieldValues)) {
      if (e.fieldName === null || !wanted.has(e.fieldName) || e.value === null || e.value === '') continue;
      const valueKey = e.valueKey as string;
      const key = `${e.fieldName}\u0000${valueKey}`;
      const g = groups.get(key) ?? { field: e.fieldName, multiValue: false, value: e.value, valueKey, textValueId: null, tickets: new Set<string>() };
      g.multiValue = g.multiValue || e.multiValue;
      if (e.value < g.value) g.value = e.value;
      if (e.textValueId !== null && (g.textValueId === null || e.textValueId < g.textValueId)) g.textValueId = e.textValueId;
      g.tickets.add(e.ticketId);
      groups.set(key, g);
    }
    const byFieldGroups = new Map<string, Array<(typeof groups extends Map<string, infer G> ? G : never)>>();
    for (const g of groups.values()) byFieldGroups.set(g.field, [...(byFieldGroups.get(g.field) ?? []), g]);
    const rows = [...byFieldGroups.keys()]
      .sort((a, b) => a.localeCompare(b))
      .flatMap((field) =>
        byFieldGroups
          .get(field)!
          .sort((a, b) => b.tickets.size - a.tickets.size || a.valueKey.localeCompare(b.valueKey))
          .slice(0, MAX_BREAKDOWN_VALUES_PER_FIELD + 1),
      );

    const texts = await this.textValuesById(rows.flatMap(r => (r.textValueId ? [r.textValueId] : [])));
    const byField = new Map<string, DeskMetricsCustomFieldBreakdown<UnreadableString>>();
    for (const r of rows) {
      const entry: DeskMetricsCustomFieldBreakdown<UnreadableString> = byField.get(r.field) ?? {
        field: r.field,
        multiValue: r.multiValue,
        values: [],
      };
      entry.multiValue = entry.multiValue || r.multiValue;
      if (r.textValueId) {
        const text = texts.get(r.textValueId);
        if (text !== undefined) entry.values.push({ text, key: r.valueKey, tickets: r.tickets.size });
      } else {
        entry.values.push({ value: r.value, key: r.valueKey, tickets: r.tickets.size });
      }
      byField.set(r.field, entry);
    }
    return [...byField.values()].map(entry =>
      entry.values.length > MAX_BREAKDOWN_VALUES_PER_FIELD
        ? {
            ...entry,
            values: entry.values.slice(0, MAX_BREAKDOWN_VALUES_PER_FIELD),
            truncated: true,
          }
        : entry,
    );
  }

  /**
   * The desk board's stages past To Do and Started. Entering a Completed one resolves a ticket;
   * sitting in any of them (Paused, Completed or Cancelled) means it is disposed.
   */
  private async disposedStageNamesForChannel(
    channelId: string
  ): Promise<{ resolved: string[]; disposed: string[] }> {
    const db = this.getDbInstance();
    const boardId = await this.boardIdForChannel(channelId);
    if (!boardId) return { resolved: [], disposed: [] };
    const stages = await db.stage.findMany({
      where: {
        boardId,
        defaultTicketStatusV2: { notIn: [TicketStatusV2.TODO, TicketStatusV2.STARTED] },
      },
      select: { name: true, defaultTicketStatusV2: true },
    });
    return {
      resolved: stages
        .filter((s) => s.defaultTicketStatusV2 === TicketStatusV2.COMPLETED)
        .map((s) => s.name),
      disposed: stages.map((s) => s.name),
    };
  }

  private async boardIdForChannel(channelId: string): Promise<string | null> {
    const db = this.getDbInstance();
    const pref = await db.emailChannelPreference.findUnique({
      where: { channelId },
      select: { boardId: true },
    });
    if (pref?.boardId) return pref.boardId;
    const ticket = await db.ticket.findFirst({
      where: { channelId },
      orderBy: { createdAt: 'desc' },
      select: { boardId: true },
    });
    return ticket?.boardId ?? null;
  }

  /**
   * One row per cohort ticket, newest first. Times come from the raw SQL as numbers, joined to the
   * ticket by its position in `tickets`; everything shown about the ticket is read with plain queries.
   */
  private async ticketRows(
    db: Db,
    ctx: MetricsContext,
    tickets: DeskTicket[],
    options: { limit?: number; withStageMoves: boolean; tagsByTicket?: Map<string, TicketTag[]> }
  ): Promise<DeskMetricsTicketRow<UnreadableString>[]> {
    if (tickets.length === 0) return [];
    const { sql, gte } = ctx;

    // Everyone who could have made a ticket's latest resolving change: the SQL names that person
    // by their position in this list.
    const resolverIds = [
      ...new Set(
        (
          await inChunks(tickets.map((t) => t.id), (chunk) =>
            db.ticketActivity.groupBy({
              by: ['updatedBy'],
              where: { ticketId: { in: chunk }, activityType: { in: ['STATUS', 'STAGE_NAME'] }, timestamp: { gte } },
            }),
          )
        ).map((r) => r.updatedBy),
      ),
    ];

    const timeRows = await deskTicketTimes(db, sql, tickets.map((t) => t.id), resolverIds, options.limit);
    const rows = timeRows.flatMap((r) => {
      const ticket = r.pos === null ? undefined : tickets[r.pos - 1];
      if (!ticket) {
        logger.warn('[DeskMetrics] cohort ticket missing from the desk ticket read');
        return [];
      }
      return [{ ...r, ticket, createdMs: r.created_ms as number }];
    });
    const ids = [...new Set(rows.map((r) => r.ticket.id))];

    const [csatRows, tagsByTicket, fieldValues, merged, moveRows] = await Promise.all([
      inChunks(ids, (chunk) =>
        db.ticketActivity.findMany({
          where: { ticketId: { in: chunk }, activityType: 'CSAT_RECEIVED' },
          select: { ticketId: true, timestamp: true, value: true },
        }),
      ),
      options.tagsByTicket ?? this.ticketTags(db, ids),
      this.dedupedFieldValues(db, ids),
      inChunks(ids, (chunk) =>
        db.ticketReferenceMapping.findMany({
          where: { targetTicketId: { in: chunk }, relationType: TicketReferenceRelation.MERGED_INTO },
          select: { targetTicketId: true },
        }),
      ),
      options.withStageMoves
        ? inChunks(ids, (chunk) =>
            db.ticketActivity.findMany({
              where: { ticketId: { in: chunk }, activityType: { in: ['STATUS', 'STAGE_NAME', 'PR'] } },
              select: { id: true, ticketId: true, timestamp: true, activityType: true, value: true, updatedBy: true },
            }),
          )
        : Promise.resolve([]),
    ]);

    // Latest CSAT per ticket.
    const csatByTicket = new Map<string, { at: number; value: unknown }>();
    for (const a of csatRows) {
      const seen = csatByTicket.get(a.ticketId);
      if (!seen || a.timestamp.getTime() > seen.at) csatByTicket.set(a.ticketId, { at: a.timestamp.getTime(), value: a.value });
    }
    const mergedTargets = new Set(merged.map((m) => m.targetTicketId));
    const movesByTicket = stageMoveRowsByTicket(moveRows);

    const names = await this.userNames(db, [
      ...rows.map((r) => r.ticket.assignedTo),
      ...resolverIds,
      ...moveRows.map((m) => m.updatedBy),
    ]);

    // custom_fields (non-text, by name) and the texts (sealed, by name), keyed in jsonb order; a
    // field with a text has no plain entry.
    const fieldsByTicket = new Map<string, DedupedFieldValue[]>();
    for (const f of fieldValues) fieldsByTicket.set(f.ticketId, [...(fieldsByTicket.get(f.ticketId) ?? []), f]);
    const textIds = fieldValues.filter((f) => f.fieldName !== null && f.isText).map((f) => f.valueId);
    const texts = await this.textValuesById(textIds);
    const customFieldsOf = (ticketId: string) => {
      const own = [...(fieldsByTicket.get(ticketId) ?? [])].filter((f) => f.fieldName !== null);
      own.sort((a, b) => jsonbKeyOrder(a.fieldName as string, b.fieldName as string));
      const fields: Record<string, string> = {};
      const fieldTexts = new Map<string, UnreadableString>();
      for (const f of own) if (!f.isText && f.fieldValue !== null) fields[f.fieldName as string] = f.fieldValue;
      for (const f of own) {
        if (!f.isText) continue;
        const text = texts.get(f.valueId);
        if (text === undefined) continue;
        delete fields[f.fieldName as string];
        fieldTexts.set(f.fieldName as string, text);
      }
      return {
        customFields: Object.keys(fields).length > 0 ? fields : null,
        customFieldTexts: fieldTexts.size > 0 ? [...fieldTexts].map(([field, text]) => ({ field, text })) : null,
      };
    };

    return rows.map((r) => {
      const t = r.ticket;
      const csatValue = csatByTicket.get(t.id)?.value as { rating?: string; score?: number | string | null } | null | undefined;
      const rawScore = csatValue?.score;
      const score = typeof rawScore === 'string' ? Number(rawScore) : rawScore;
      const rtSeconds = r.rt_seconds !== null && r.rt_seconds >= 0 ? r.rt_seconds : null;
      // Same guard as RT, so createdAt + rtSeconds always lands on resolvedAt.
      const resolvedAt = rtSeconds !== null && r.resolved_ms !== null ? r.resolved_ms : null;
      // Automations log their creator as the actor, so credit the automation instead.
      const resolvedByAutomation = r.resolved_by_automation === 1;
      const resolvedById = r.resolver_pos !== null ? resolverIds[r.resolver_pos - 1] ?? null : null;
      const moves = options.withStageMoves ? stageMovesOf(movesByTicket.get(t.id) ?? [], r.createdMs, names) : null;
      return {
        ticketId: t.id,
        xyneId: t.xyneId,
        channelId: t.channelId,
        title: t.title,
        createdAt: r.createdMs,
        priority: t.priority,
        stageName: t.stageName,
        statusV2: t.statusV2,
        assigneeId: t.assignedTo,
        assigneeName: t.assignedTo ? names.get(t.assignedTo) ?? null : null,
        frtSeconds: r.frt_seconds !== null && r.frt_seconds >= 0 ? r.frt_seconds : null,
        rtSeconds,
        resolvedAt,
        // Only alongside resolvedAt: both describe the same resolving change.
        resolvedById: resolvedAt !== null && !resolvedByAutomation ? resolvedById : null,
        resolvedByName:
          resolvedAt === null
            ? null
            : resolvedByAutomation
              ? 'Automation'
              : resolvedById
                ? names.get(resolvedById) ?? null
                : null,
        stageMoves:
          moves?.map((move) => ({
            from: move.from,
            to: move.to,
            at: move.at,
            seconds: move.seconds !== null && move.seconds >= 0 ? move.seconds : null,
            // Automations log their creator as the actor, so credit the automation instead.
            by: move.byAutomation ? 'Automation' : move.byName,
          })) ?? null,
        csatScore: typeof score === 'number' && Number.isFinite(score) ? score : null,
        csatRating: csatValue?.rating ?? null,
        ...customFieldsOf(t.id),
        tags: tagsByTicket.get(t.id) ?? null,
        hasMergedTickets: mergedTargets.has(t.id),
      };
    });
  }

  /** COALESCE(displayName, name) per user id, read with a plain query. */
  private async userNames(db: Db, ids: Array<string | null>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    const users = await inChunks(unique, (chunk) =>
      db.user.findMany({ where: { id: { in: chunk } }, select: { id: true, name: true, displayName: true } }),
    );
    return new Map(users.map((u) => [u.id, u.displayName ?? u.name]));
  }

  /** Each ticket's distinct desk tags, read with a plain query. */
  private async ticketTags(db: Db, ticketIds: string[]): Promise<Map<string, TicketTag[]>> {
    const rows = await inChunks(ticketIds, (chunk) =>
      db.tag.findMany({
        where: { sourceId: { in: chunk }, sourceType: 'desk-ticket', isDeleted: false },
        select: { sourceId: true, tagCategory: true, tag: true },
      }),
    );
    const seen = new Set<string>();
    const out = new Map<string, TicketTag[]>();
    for (const r of rows) {
      const key = `${r.sourceId}\u0000${r.tagCategory}\u0000${r.tag}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.set(r.sourceId, [...(out.get(r.sourceId) ?? []), { tagCategory: r.tagCategory, tag: r.tag }]);
    }
    return out;
  }

  private async agentPerformance(db: Db, ctx: MetricsContext, cohort: DeskTicket[]): Promise<DeskMetricsAgentRow[]> {
    const { sql, channelId, gte, lte, assigneeIds, disposedStageNames } = ctx;

    // Labels the SQL counts against, by position: the cohort's assignees ('' = unassigned) and
    // everyone who sent a desk email in the range.
    const assigneeKeys = [...new Set(cohort.map((t) => t.assignedTo ?? ''))];
    const replyUserIds = (
      await db.ticketActivity.groupBy({
        by: ['updatedBy'],
        where: {
          channelId,
          activityType: 'EMAIL_SENT',
          timestamp: { gte, lte },
          ...(assigneeIds.length > 0 ? { updatedBy: { in: assigneeIds } } : {}),
        },
      })
    ).map((r) => r.updatedBy);

    const [ownershipRows, replyCounts] = await Promise.all([
      deskAgentOwnership(db, sql, assigneeKeys),
      deskAgentReplies(db, sql, replyUserIds),
    ]);

    const names = await this.userNames(db, [...assigneeKeys, ...replyUserIds]);

    const UNASSIGNED = '__unassigned__';
    const disposedStages = new Set(disposedStageNames);
    const stageCountsByAgent = new Map<string, Array<{ stageName: string; count: number }>>();
    // Tickets now in a Paused/Completed/Cancelled stage, however they got there (bot-created closed too).
    const disposedByAgent = new Map<string, number>();
    const stageTally = new Map<string, Map<string, number>>();
    for (const t of cohort) {
      if (t.isArchived) continue;
      const key = t.assignedTo ?? UNASSIGNED;
      const stage = t.stageName ?? 'Unassigned';
      const tally = stageTally.get(key) ?? new Map<string, number>();
      tally.set(stage, (tally.get(stage) ?? 0) + 1);
      stageTally.set(key, tally);
    }
    for (const [key, tally] of stageTally) {
      for (const [stageName, count] of tally) {
        const counts = stageCountsByAgent.get(key) ?? [];
        counts.push({ stageName, count });
        stageCountsByAgent.set(key, counts);
        if (disposedStages.has(stageName)) {
          disposedByAgent.set(key, (disposedByAgent.get(key) ?? 0) + count);
        }
      }
    }
    for (const counts of stageCountsByAgent.values()) {
      counts.sort((a, b) => b.count - a.count || a.stageName.localeCompare(b.stageName));
    }

    const byAgent = new Map<string, DeskMetricsAgentRow>();
    for (const r of ownershipRows) {
      const assigneeKey = assigneeKeys[(r.pos as number) - 1];
      const assigneeId = assigneeKey === '' ? null : assigneeKey;
      const key = assigneeId ?? UNASSIGNED;
      byAgent.set(key, {
        assigneeId,
        assigneeName: assigneeId ? names.get(assigneeId) ?? null : null,
        assigned: r.assigned ?? 0,
        stageCounts: stageCountsByAgent.get(key) ?? [],
        disposed: disposedByAgent.get(key) ?? 0,
        responded: r.responded ?? 0,
        resolved: r.resolved ?? 0,
        reopened: r.reopened ?? 0,
        avgFrtSeconds: r.avg_frt,
        avgRtSeconds: r.avg_rt,
        csatAvgScore: r.csat_avg,
        csatScoredResponses: r.csat_scored ?? 0,
        csatGood: r.csat_good ?? 0,
        csatBad: r.csat_bad ?? 0,
        emailReplies: 0,
      });
    }
    for (const [i, replies] of replyCounts.entries()) {
      if (!replies) continue; // GROUP BY only ever returned senders with replies
      const userId = replyUserIds[i];
      const existing = byAgent.get(userId);
      if (existing) {
        existing.emailReplies = replies;
        continue;
      }
      byAgent.set(userId, {
        assigneeId: userId,
        assigneeName: names.get(userId) ?? null,
        assigned: 0,
        stageCounts: [],
        disposed: 0,
        responded: 0,
        resolved: 0,
        reopened: 0,
        avgFrtSeconds: null,
        avgRtSeconds: null,
        csatAvgScore: null,
        csatScoredResponses: 0,
        csatGood: 0,
        csatBad: 0,
        emailReplies: replies,
      });
    }

    const rows = [...byAgent.values()].filter(
      (agent) => assigneeIds.length === 0 || assigneeIds.includes(agent.assigneeId ?? '')
    );
    rows.sort(
      (a, b) =>
        b.assigned - a.assigned ||
        b.resolved - a.resolved ||
        b.emailReplies - a.emailReplies ||
        (a.assigneeName ?? '').localeCompare(b.assigneeName ?? '')
    );
    return rows;
  }

  private async trendByDay(db: Db, ctx: MetricsContext): Promise<Array<{ date: string; opened: number; closed: number }>> {
    const { sql, gte, lte } = ctx;
    const rangeDays = (lte.getTime() - gte.getTime()) / DAY_MS;
    const hourly = rangeDays <= 1;

    // Fill all buckets so the chart has no gaps
    const buckets: string[] = [];
    const HOUR_MS = 60 * 60 * 1000;
    const IST_TZ = 'Asia/Kolkata';
    const toISTDateStr = (ms: number): string =>
      new Date(ms).toLocaleDateString('en-CA', { timeZone: IST_TZ }); // → 'YYYY-MM-DD'
    const toISTHourStr = (ms: number): string => {
      const d = new Date(ms);
      const date = d.toLocaleDateString('en-CA', { timeZone: IST_TZ });
      const hour = d
        .toLocaleTimeString('en-GB', { timeZone: IST_TZ, hour: '2-digit', minute: '2-digit' })
        .slice(0, 2);
      return `${date} ${hour}:00`;
    };
    const floorToISTDay = (ms: number): number =>
      new Date(`${toISTDateStr(ms)}T00:00:00+05:30`).getTime();
    const floorToISTHour = (ms: number): number => {
      const d = new Date(ms);
      const date = d.toLocaleDateString('en-CA', { timeZone: IST_TZ });
      const hour = d
        .toLocaleTimeString('en-GB', { timeZone: IST_TZ, hour: '2-digit', minute: '2-digit' })
        .slice(0, 2);
      return new Date(`${date}T${hour}:00:00+05:30`).getTime();
    };

    if (hourly) {
      const startHour = floorToISTHour(gte.getTime());
      const endHour = floorToISTHour(lte.getTime());
      for (let t = startHour; t <= endHour; t += HOUR_MS) {
        buckets.push(toISTHourStr(t));
      }
    } else {
      const startDay = floorToISTDay(gte.getTime());
      const endDay = floorToISTDay(lte.getTime());
      for (let t = startDay; t <= endDay; t += DAY_MS) {
        buckets.push(toISTDateStr(t));
      }
    }
    if (buckets.length === 0) return [];

    const { opened, closed } = await deskTrendCounts(db, sql, buckets, hourly);
    return buckets.map((date, i) => ({ date, opened: opened[i], closed: closed[i] }));
  }
}

type Db = ReturnType<DeskMetricsRepository['getDbInstance']>;

/** The ticket columns every desk metric shows or groups by. */
const DESK_TICKET_SELECT = {
  id: true,
  xyneId: true,
  channelId: true,
  title: true,
  priority: true,
  stageName: true,
  statusV2: true,
  assignedTo: true,
  isArchived: true,
  aiCategory: true,
  aiSubCategory: true,
} satisfies Prisma.TicketSelect;
type DeskTicket = Prisma.TicketGetPayload<{ select: typeof DESK_TICKET_SELECT }>;

type TicketTag = { tagCategory: string; tag: string };

/** A ticket's newest value for one custom field, in the shape the raw SQL used to compute. */
interface DedupedFieldValue {
  ticketId: string;
  fieldName: string | null;
  valueId: string;
  multiValue: boolean;
  textHash: string | null;
  isText: boolean;
  /** COALESCE(text, plain, number, bool, date, joined items), as the SQL wrote it. */
  fieldValue: string | null;
  items: string[];
}

/** The items at the returned 1-based positions, in the returned order. */
function pickByPosition<T>(positions: Array<number | null>, items: T[]): T[] {
  const out: T[] = [];
  for (const pos of positions) {
    const item = pos === null ? undefined : items[pos - 1];
    if (item === undefined) {
      logger.warn('[DeskMetrics] cohort ticket missing from the desk ticket read');
      continue;
    }
    out.push(item);
  }
  return out;
}

async function inChunks<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += PRISMA_IN_CHUNK) out.push(...(await read(ids.slice(i, i + PRISMA_IN_CHUNK))));
  return out;
}

const distinctIds = (tickets: DeskTicket[]): string[] => [...new Set(tickets.map((t) => t.id))];

/** Stable sort by count, highest first: GROUP BY … ORDER BY count DESC. */
const byCountDesc = <T extends { count: number }>(rows: T[]): T[] => rows.sort((a, b) => b.count - a.count);

const tally = <K>(keys: K[]): Map<K, number> => {
  const out = new Map<K, number>();
  for (const k of keys) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
};

/** Current stage of the cohort's (unarchived) tickets. */
function stageCountsOf(cohort: DeskTicket[]): Array<{ stageName: string; count: number }> {
  const counts = tally(cohort.filter((t) => !t.isArchived).map((t) => t.stageName ?? 'Unassigned'));
  return byCountDesc([...counts].map(([stageName, count]) => ({ stageName, count })));
}

function priorityCountsOf(cohort: DeskTicket[]): Array<{ priority: string; count: number }> {
  const counts = tally(cohort.map((t) => t.priority));
  return byCountDesc([...counts].map(([priority, count]) => ({ priority, count })));
}

function aiCategoryCountsOf(cohort: DeskTicket[]): DeskMetricsAiCategoryCount[] {
  const counts = tally(cohort.map((t) => t.aiCategory ?? UNCLASSIFIED_AI_CATEGORY));
  return [...counts]
    .map(([aiCategory, count]) => ({ aiCategory, count }))
    .sort((a, b) => b.count - a.count || a.aiCategory.localeCompare(b.aiCategory));
}

function aiSubCategoryCountsOf(cohort: DeskTicket[]): DeskMetricsAiSubCategoryCount[] {
  const counts = tally(
    cohort.map((t) => `${t.aiCategory ?? UNCLASSIFIED_AI_CATEGORY}\u0000${t.aiSubCategory ?? UNCLASSIFIED_AI_CATEGORY}`),
  );
  return [...counts]
    .map(([key, count]) => {
      const [aiCategory, aiSubCategory] = key.split('\u0000');
      return { aiCategory, aiSubCategory, count };
    })
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.aiCategory.localeCompare(b.aiCategory) ||
        a.aiSubCategory.localeCompare(b.aiSubCategory),
    );
}

/** Distinct cohort tickets per tag category. */
function tagCategoryCountsOf(cohort: DeskTicket[], tags: Map<string, TicketTag[]>): Array<{ tagCategory: string; count: number }> {
  const tickets = new Map<string, Set<string>>();
  for (const id of distinctIds(cohort)) {
    for (const t of tags.get(id) ?? []) tickets.set(t.tagCategory, (tickets.get(t.tagCategory) ?? new Set()).add(id));
  }
  return byCountDesc([...tickets].map(([tagCategory, ids]) => ({ tagCategory, count: ids.size })));
}

/** Distinct cohort tickets per (category, tag). */
function tagCountsOf(cohort: DeskTicket[], tags: Map<string, TicketTag[]>): Array<{ tag: string; tagCategory: string; count: number }> {
  const tickets = new Map<string, { tag: string; tagCategory: string; ids: Set<string> }>();
  for (const id of distinctIds(cohort)) {
    for (const t of tags.get(id) ?? []) {
      const key = `${t.tagCategory}\u0000${t.tag}`;
      const entry = tickets.get(key) ?? { tag: t.tag, tagCategory: t.tagCategory, ids: new Set<string>() };
      entry.ids.add(id);
      tickets.set(key, entry);
    }
  }
  return byCountDesc([...tickets.values()].map((e) => ({ tag: e.tag, tagCategory: e.tagCategory, count: e.ids.size })));
}

/**
 * Field values with multi-value fields expanded element by element, so "Issues" yields
 * Cab/Auto/Other rather than one row per literal combination. `valueKey` is what equal values
 * share: the hash for text, the value itself otherwise. `textValueId` is the row a text value is
 * read from.
 */
function expandFieldValues(values: DedupedFieldValue[]) {
  return values.flatMap((d) =>
    d.multiValue
      ? d.items.map((item) => ({ ticketId: d.ticketId, fieldName: d.fieldName, multiValue: true, value: item as string | null, valueKey: item as string | null, textValueId: null as string | null }))
      : [{ ticketId: d.ticketId, fieldName: d.fieldName, multiValue: false, value: d.fieldValue, valueKey: d.textHash ?? d.fieldValue, textValueId: d.isText ? d.valueId : null }],
  );
}

/** Which custom fields the cohort's tickets actually carry. */
function customFieldSummaryOf(values: DedupedFieldValue[]): DeskMetricsCustomFieldSummary[] {
  const byField = new Map<string, { multiValue: boolean; tickets: Set<string>; keys: Set<string> }>();
  for (const e of expandFieldValues(values)) {
    if (e.fieldName === null) continue;
    const entry = byField.get(e.fieldName) ?? { multiValue: false, tickets: new Set<string>(), keys: new Set<string>() };
    entry.multiValue = entry.multiValue || e.multiValue;
    if (e.value !== null && e.value !== '') entry.tickets.add(e.ticketId);
    if (e.valueKey !== null) entry.keys.add(e.valueKey);
    byField.set(e.fieldName, entry);
  }
  return [...byField]
    .map(([field, e]): DeskMetricsCustomFieldSummary => ({
      field,
      multiValue: e.multiValue,
      ticketsWithValue: e.tickets.size,
      distinctValues: e.keys.size,
    }))
    .sort((a, b) => b.ticketsWithValue - a.ticketsWithValue || a.field.localeCompare(b.field));
}

/** jsonb object key order: shorter keys first, then bytewise. */
function jsonbKeyOrder(a: string, b: string): number {
  return Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** `value->>key`: a JSON object's member as text, null when absent or null. */
function jsonText(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const member = (value as Record<string, unknown>)[key];
  if (member === undefined || member === null) return null;
  return typeof member === 'string' ? member : JSON.stringify(member);
}

type MoveActivity = { id: string; ticketId: string; timestamp: Date; activityType: string; value: unknown; updatedBy: string };

/**
 * Each ticket's stage moves, oldest first: stage changes in either shape plus PR-webhook moves,
 * without no-op moves and stage-reconstruction repairs.
 */
function stageMoveRowsByTicket(rows: MoveActivity[]): Map<string, MoveActivity[]> {
  const out = new Map<string, MoveActivity[]>();
  for (const a of rows) {
    const field = jsonText(a.value, 'field');
    const isMove =
      (a.activityType === 'STATUS' && field === 'stageName') ||
      a.activityType === 'STAGE_NAME' ||
      (a.activityType === 'PR' && field === 'stageName');
    if (!isMove) continue;
    if (jsonText(a.value, 'oldValue') === jsonText(a.value, 'newValue')) continue;
    if (jsonText(a.value, 'source') === 'STAGE_RECONSTRUCTION') continue;
    out.set(a.ticketId, [...(out.get(a.ticketId) ?? []), a]);
  }
  for (const moves of out.values()) {
    moves.sort((x, y) => x.timestamp.getTime() - y.timestamp.getTime() || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  }
  return out;
}

/**
 * A ticket's timeline: each move with the time spent in the stage it left. Setting the first stage
 * is not a move, but it still starts the clock for the next one.
 */
function stageMovesOf(
  moves: MoveActivity[],
  createdMs: number,
  names: Map<string, string>,
): Array<{ from: string; to: string; at: number; seconds: number | null; byName: string | null; byAutomation: boolean }> | null {
  const out: Array<{ from: string; to: string; at: number; seconds: number | null; byName: string | null; byAutomation: boolean }> = [];
  let prevAt: number | null = null;
  for (const m of moves) {
    const at = m.timestamp.getTime();
    const from = jsonText(m.value, 'oldValue');
    const to = jsonText(m.value, 'newValue');
    if (from !== null && from !== '' && to !== null && to !== '') {
      out.push({
        from,
        to,
        at,
        seconds: (at - (prevAt ?? createdMs)) / 1000,
        byName: names.get(m.updatedBy) ?? null,
        byAutomation: jsonText(m.value, 'isAutomation') === 'true' || jsonText(m.value, 'source') === 'AUTOMATION',
      });
    }
    prevAt = at;
  }
  return out.length > 0 ? out : null;
}

export const deskMetricsRepository = new DeskMetricsRepository();
