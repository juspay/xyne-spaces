import type { PrismaClient } from '@prisma/client';
import { currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { dlpConfigured } from '@/services/dlp/dlpConfig';
import {
  DLP_ID_COLUMN,
  DLP_MODEL_TABLES,
  DLP_WORKER_ACTOR,
  dlpStr,
  enqueueDlpWrite,
  isDlpRow,
  type DlpRow,
} from '@/services/dlp/enqueueHooks';

/**
 * Prisma middleware: every write of a column DLP scans (message content, ticket title and
 * description, email subject and body, form text values, ticket activity) enqueues a scan job by
 * ids. Zero mutations do not go through Prisma; the Zero transaction wrapper covers those.
 * The job is delayed, so an enclosing transaction commits before the worker reads the row.
 * Never throws into the write and never waits on DLP.
 */
export function setupDlpEnqueue(prisma: PrismaClient): void {
  prisma.$use(async (params, next) => {
    const result = await next(params);
    try {
      const table = params.model ? DLP_MODEL_TABLES[params.model] : undefined;
      if (!table || !dlpConfigured() || getContextOrNull()?.userId === DLP_WORKER_ACTOR) {
        return result;
      }
      const args = (params.args ?? {}) as { data?: unknown; where?: unknown; create?: unknown; update?: unknown };
      const idColumn = DLP_ID_COLUMN[table];
      const row = isDlpRow(result) ? result : {};
      const where = isDlpRow(args.where) ? args.where : {};
      const workspaceOf = (data: DlpRow): string | null => dlpStr(row.workspaceId) ?? dlpStr(data.workspaceId) ?? dlpStr(where.workspaceId) ?? currentWorkspaceId();
      switch (params.action) {
        case 'create':
          if (isDlpRow(args.data)) {
            enqueueDlpWrite(table, args.data, dlpStr(row[idColumn]) ?? dlpStr(args.data[idColumn]), workspaceOf(args.data), 'create');
          }
          break;
        case 'update':
          if (isDlpRow(args.data)) {
            enqueueDlpWrite(table, args.data, dlpStr(row[idColumn]) ?? dlpStr(where[idColumn]), workspaceOf(args.data), 'update');
          }
          break;
        case 'upsert': {
          // Either branch may have run; scan what either would have written.
          const data = { ...(isDlpRow(args.update) ? args.update : {}), ...(isDlpRow(args.create) ? args.create : {}) };
          enqueueDlpWrite(table, data, dlpStr(row[idColumn]) ?? dlpStr(where[idColumn]) ?? dlpStr(data[idColumn]), workspaceOf(data), 'update');
          break;
        }
        case 'createMany':
        case 'createManyAndReturn':
          // Only rows written with an explicit id can be named; the sweeper finds the rest.
          for (const item of Array.isArray(args.data) ? args.data : [args.data]) {
            if (isDlpRow(item)) {
              enqueueDlpWrite(table, item, dlpStr(item[idColumn]), dlpStr(item.workspaceId) ?? currentWorkspaceId(), 'create');
            }
          }
          break;
        default:
          break; // updateMany: no ids; the sweeper's missed-edit picks cover it
      }
    } catch {
      // never into the write
    }
    return result;
  });
}
