import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { ZodSchema } from 'zod';
import { AppError } from './errorHandler';
import { validateProjectIds, validateChannelIds, validateUserIds, validateUserGroupIds, validateBoardIds, validateTicketIds, validateDocTypes, parseIds } from '@/utils/idValidator';
import { parseDateToTimestamp, parseTimeKeyword } from '@/vespa/src/utils/dateParser';

// DISABLED: route removed (POST /api/assistant/route, POST /api/vespaSearch/related, POST /api/vespaSearch/discussion-title); kept for reference. Re-enable by uncommenting.
// export const validate = (schema: Joi.ObjectSchema) => {
//   return (req: Request, _res: Response, next: NextFunction): void => {
//     const { error } = schema.validate(req.body);
//
//     if (error) {
//       const errorMessage = error.details
//         .map((detail) => detail.message)
//         .join(', ');
//
//       throw new AppError(`Validation error: ${errorMessage}`, 400);
//     }
//
//     next();
//   };
// };

export const validateParams = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error } = schema.validate(req.params);

    if (error) {
      const errorMessage = error.details
        .map((detail) => detail.message)
        .join(', ');

      throw new AppError(`Parameter validation error: ${errorMessage}`, 400);
    }

    next();
  };
};

// DISABLED: route removed (GET /api/vespaSearch, GET /api/vespaSearch/intent); kept for reference. Re-enable by uncommenting.
// export const validateQuery = (schema: Joi.ObjectSchema) => {
//   return (req: Request, _res: Response, next: NextFunction): void => {
//     const { error, value } = schema.validate(req.query, {
//       stripUnknown: true,
//       convert: true
//     });
//
//     if (error) {
//       const errorMessage = error.details
//         .map((detail) => detail.message)
//         .join(', ');
//
//       throw new AppError(`Query validation error: ${errorMessage}`, 400);
//     }
//
//     // Assign validated and transformed values back to req.query
//     req.query = value;
//
//     next();
//   };
// };

// DISABLED: route removed (GET /api/vespaSearch, GET /api/vespaSearch/intent); kept for reference. Re-enable by uncommenting.
// /**
//  * Middleware to validate search filters and return empty results for invalid values
//  */
// export const validateSearchFilters = () => {
//   return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
//     const checked = await checkSearchFilters(req.query as Record<string, any>);
//     if (checked.kind === 'answer') {
//       res.json(checked.body);
//       return;
//     }
//     if (checked.kind === 'error') {
//       next(checked.error);
//       return;
//     }
//     next();
//   };
// };

/**
 * The search filter checks, from the query (validateSearchFilters, and the typed
 * GET /vespaSearch/claw): a filter that can match nothing answers empty results (`answer`), a bad
 * one is an `error` (an AppError, as next() was given), else `ok`.
 */
export async function checkSearchFilters(
  query: Record<string, any>,
): Promise<{ kind: 'ok' } | { kind: 'answer'; body: unknown } | { kind: 'error'; error: unknown }> {
    const {
      priority,
      offset = 0,
      limit = 20,
      projectId,
      in: inChannel,
      from,
      withUser,
      mentions,
      channelMentions,
      groupMentions,
      on,
      after,
      before,
      range,
      callStatus,
      callStartsAt,
      callEndsAt,
      board,
      ticketId,
      assignee,
      type,
      tags,
    } = query;

    // Validate 'on' filter (specific date)
    if (on) {
      const isValid = parseDateToTimestamp(on as string, 'start') !== null;
      if (!isValid) {
        return { kind: 'answer', body: { success: true, data: { grouped: false, results: [], totalCount: 0, offset: Number(offset), limit: Number(limit) } } };
      }
    }

    // Validate 'after' filter (created after date)
    if (after) {
      const isValid = parseDateToTimestamp(after as string, 'start') !== null;
      if (!isValid) {
        return { kind: 'answer', body: { success: true, data: { grouped: false, results: [], totalCount: 0, offset: Number(offset), limit: Number(limit) } } };
      }
    }

    // Validate 'before' filter (created before date)
    if (before) {
      const isValid = parseDateToTimestamp(before as string, 'end') !== null;
      if (!isValid) {
        return { kind: 'answer', body: { success: true, data: { grouped: false, results: [], totalCount: 0, offset: Number(offset), limit: Number(limit) } } };
      }
    }

    // Validate 'range' filter (time keyword)
    if (range) {
      const isValid = parseTimeKeyword(range as string) !== null;
      if (!isValid) {
        return { kind: 'answer', body: { success: true, data: { grouped: false, results: [], totalCount: 0, offset: Number(offset), limit: Number(limit) } } };
      }
    }

    if (callStatus !== undefined && typeof callStatus !== 'string') {
      return { kind: 'error', error: new AppError('callStatus must be a comma-separated string', 400) };
    }

    if (callStartsAt !== undefined) {
      const timestamp = Number(callStartsAt);
      if (!Number.isFinite(timestamp)) {
        return { kind: 'error', error: new AppError('callStartsAt must be a timestamp', 400) };
      }
      if (!Number.isInteger(timestamp)) {
        return { kind: 'error', error: new AppError('callStartsAt must be an integer timestamp', 400) };
      }
      if (timestamp < 0) {
        return { kind: 'error', error: new AppError('callStartsAt cannot be negative', 400) };
      }
    }

    if (callEndsAt !== undefined) {
      const timestamp = Number(callEndsAt);
      if (!Number.isFinite(timestamp)) {
        return { kind: 'error', error: new AppError('callEndsAt must be a timestamp', 400) };
      }
      if (!Number.isInteger(timestamp)) {
        return { kind: 'error', error: new AppError('callEndsAt must be an integer timestamp', 400) };
      }
      if (timestamp < 0) {
        return { kind: 'error', error: new AppError('callEndsAt cannot be negative', 400) };
      }
    }

    // Validate tags filter — reject values containing YQL special characters
    if (tags) {
      const tagValues = (tags as string).split(',').map(t => t.trim());
      const hasIllegalChars = tagValues.some(t => /["()\\]/.test(t));
      if (hasIllegalChars) {
        return { kind: 'error', error: new AppError('Invalid tag values: tags cannot contain quote or bracket characters', 400) };
      }
    }

    // Validate priority filter (supports comma-separated values)
    if (priority) {
      const validPriorities = ['HIGH', 'MEDIUM', 'LOW', 'CRITICAL'];
      const priorityValues = (priority as string).split(',').map(p => p.trim().toUpperCase());
      const allValid = priorityValues.every(p => validPriorities.includes(p));
      if (!allValid) {
        return { kind: 'answer', body: { success: true, data: { grouped: false, results: [], totalCount: 0, offset: Number(offset), limit: Number(limit) } } };
      }
    }

    try {
      // Validate projectId
      if (projectId) {
        const projectIds = parseIds(projectId as string);
        const validation = await validateProjectIds(projectIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid project IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate channel IDs (from 'in' parameter)
      if (inChannel) {
        const channelIds = parseIds(inChannel as string);
        const validation = await validateChannelIds(channelIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid channel IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate user IDs (from 'from' parameter)
      if (from) {
        const userIds = parseIds(from as string);
        const validation = await validateUserIds(userIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid user IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate withUser (IDs)
      if (withUser) {
        const userIds = parseIds(withUser as string);
        const validation = await validateUserIds(userIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid user IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }
 
      // Validate docType (type parameter)
      if (type) {
        const docTypes = parseIds(type as string);
        const validation = validateDocTypes(docTypes);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid document types: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate board IDs
      if (board) {
        const boardIds = parseIds(board as string);
        const validation = await validateBoardIds(boardIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid board IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate ticket IDs (docId)
      if (ticketId) {
        const ticketIds = parseIds(ticketId as string);
        const validation = await validateTicketIds(ticketIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid ticket IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate assignee user IDs
      if (assignee) {
        const userIds = parseIds(assignee as string);
        const validation = await validateUserIds(userIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid assignee IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate mention user IDs (bare @user chips → "mentions contains <userId>")
      if (mentions) {
        const userIds = parseIds(mentions as string);
        const validation = await validateUserIds(userIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid mention user IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate channel-mention IDs (bare #channel chips → "channelMentions contains <channelId>")
      if (channelMentions) {
        const channelIds = parseIds(channelMentions as string);
        const validation = await validateChannelIds(channelIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid channel-mention IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }

      // Validate group-mention IDs (@user-group chips → "groupMentions contains <userGroupId>")
      if (groupMentions) {
        const userGroupIds = parseIds(groupMentions as string);
        const validation = await validateUserGroupIds(userGroupIds);
        if (validation.invalid.length > 0) {
          return { kind: 'error', error: new AppError(`Invalid group-mention IDs: ${validation.invalid.join(', ')}`, 400) };
        }
      }
    } catch (error) {
      // If it's already an AppError, pass to error handler
      if (error instanceof AppError) {
        return { kind: 'error', error };
      }
      // Otherwise, wrap in AppError with original error message
      return { kind: 'error', error: new AppError(`ID validation failed: ${error}`, 500) };
    }

    return { kind: 'ok' };
}

/**
 * Zod validation middleware for request body
 * Use this for routes that use Zod schemas instead of Joi
 */
export const validateZod = <T>(schema: ZodSchema<T>) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      const errorMessage = result.error.issues
        .map((err) => `${err.path.join('.')}: ${err.message}`)
        .join(', ');

      throw new AppError(`Validation error: ${errorMessage}`, 400);
    }

    // Replace body with validated data (strips unknown fields if schema is strict)
    req.body = result.data;

    next();
  };
};
