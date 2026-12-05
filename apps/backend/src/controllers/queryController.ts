import { AccessType, FormEntityType, api } from '@xyne/shared';
import { createQueryService } from '@/services/queryService/queryService';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller, type AccessCheck } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';

const TICKET_ENTITY_TYPES: ReadonlySet<string> = new Set([FormEntityType.TICKET, FormEntityType.SUB_TICKET]);
const ticketsRead = resourceAccess('TICKETS', AccessType.READ);

/**
 * Ticket analytics read the same rows as /api/tickets, so they need the same TICKETS READ
 * permission. `entityType` is in the body (execute, validate) or the query string (fields).
 */
function analyticsEntityAccess(): AccessCheck<void> {
  return async (input) => {
    type WithEntityType = { entityType?: unknown } | undefined;
    const entityType = (input.body as WithEntityType)?.entityType ?? (input.query as WithEntityType)?.entityType;
    if (typeof entityType === 'string' && TICKET_ENTITY_TYPES.has(entityType)) {
      await ticketsRead(input);
    }
  };
}

export class QueryController {
  /**
   * GET /api/analytics-query/fields
   * Get available fields for an entity type
   */
  static getFields = controller(api.analyticsQuery.fields, { checks: { entity: analyticsEntityAccess() } }, async (input) => {
    try {
      const entityType = input.query.entityType as string;

      if (!entityType) {
        throw new ContractError(400, {
          success: false,
          error: {
            code: 'MISSING_ENTITY_TYPE',
            message: 'entityType query parameter is required',
          },
        });
      }

      const prisma = DatabaseClient.getInstance();
      const queryService = createQueryService(prisma);

      const availableFields = await queryService.getAvailableFields(entityType);

      return {
        success: true,
        data: availableFields,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    }
  });

  /**
   * POST /api/analytics-query
   * Execute an analytics query
   */
  static executeQuery = controller(api.analyticsQuery.execute, { checks: { entity: analyticsEntityAccess() } }, async (input) => {
    try {
      const prisma = DatabaseClient.getInstance();
      const queryService = createQueryService(prisma);

      const parseResult = queryService.parseQuery(input.body);
      if (!parseResult.success) {
        throw new ContractError(400, {
          success: false,
          error: {
            code: 'PARSE_ERROR',
            message: parseResult.error || 'Invalid query format',
          },
        });
      }

      const validationResult = await queryService.validateQuery(parseResult.query!);
      if (!validationResult.valid) {
        throw new ContractError(400, {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: validationResult.errors.join('; '),
          },
        });
      }

      const result = await queryService.execute(parseResult.query!);

      if (!result.success) {
        // A failed query always carries its error; the refusal answers the result as it is.
        throw new ContractError(400, { ...result, error: result.error! });
      }

      return result;
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    }
  });

  /**
   * POST /api/analytics-query/validate
   * Validate a query without executing it
   */
  static validateQuery = controller(api.analyticsQuery.validate, { checks: { entity: analyticsEntityAccess() } }, async (input) => {
    try {
      const prisma = DatabaseClient.getInstance();
      const queryService = createQueryService(prisma);

      const parseResult = queryService.parseQuery(input.body);
      if (!parseResult.success) {
        throw new ContractError(400, {
          success: false,
          error: {
            code: 'PARSE_ERROR',
            message: parseResult.error || 'Invalid query format',
          },
        });
      }

      const validationResult = await queryService.validateQuery(parseResult.query!);
      if (!validationResult.valid) {
        throw new ContractError(400, {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: validationResult.errors.join('; '),
          },
        });
      }

      return {
        success: true,
        valid: true,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      throw new ContractError(500, {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    }
  });
}