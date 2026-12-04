import { api, WorkspaceRole } from '@xyne/shared';
import { z } from 'zod';
import {
  downloadTicketExportRequestSchema,
  ticketReportService,
} from '@/services/ticketReportService';
import { AppError } from '@/middleware/errorHandler';
import { logger } from '@/utils/logger';
import { routeAcl } from '@/framework/dashboardAccess';
import { ContractError, controller, file } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';

function toExportUser(user: AuthenticatedUser | undefined) {
  const u = user!;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    workspaceId: u.workspaceId,
    role: u.role as WorkspaceRole,
  };
}

export class TicketReportController {
  downloadData = controller(api.ticketReports.downloadData, {
    checks: { acl: routeAcl() },
    encryptAnswer: 'session',
  }, async input => {
    try {
      const body = downloadTicketExportRequestSchema.parse(input.body);
      return await ticketReportService.downloadExportData(body, toExportUser(input.user));
    } catch (error) {
      const statusCode = error instanceof z.ZodError ? 400 : error instanceof AppError ? error.statusCode : 500;
      throw new ContractError(statusCode, {
        success: false,
        error: error instanceof z.ZodError ? (error.issues as unknown as Record<string, unknown>) : error instanceof AppError ? error.message : 'Failed to download export',
      });
    }
  });

  /** POST /api/ticket-reports/exports/download: the export as an .xlsx file. */
  downloadExport = controller(api.ticketReports.downloadExport, { checks: { acl: routeAcl() } }, async (input, reply) => {
    try {
      const body = downloadTicketExportRequestSchema.parse(input.body);
      const { buffer, fileName } = await ticketReportService.downloadExport(
        body,
        toExportUser(input.user),
      );

      reply.header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      reply.header('Content-Disposition', `attachment; filename="${fileName}"`);
      reply.header('Content-Length', buffer.length.toString());
      return file(buffer);
    } catch (error) {
      logger.error('[TicketReportController] downloadExport failed', error);
      const statusCode =
        error instanceof z.ZodError ? 400 : error instanceof AppError ? error.statusCode : 500;
      throw new ContractError(statusCode, {
        success: false,
        error:
          error instanceof z.ZodError
            ? (error.issues as unknown as Record<string, unknown>)
            : error instanceof AppError
              ? error.message
              : 'Failed to download export',
      });
    }
  });
}

/** The instance whose typed controller the API routes file places. */
export const ticketReportController = new TicketReportController();
