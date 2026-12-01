import { z } from 'zod';
import { dependencyGateErrorMessage, type DependencyGateCode } from '@xyne/shared';

export const dependencySettingsSchema = z.object({
  strength: z.enum(['SOFT', 'HARD']).default('SOFT'),
  gatedStageId: z.string().min(1).nullable().default(null),
  satisfiedStageId: z.string().min(1).nullable().default(null),
}).strict();
export const createBlocksSchema = dependencySettingsSchema.extend({
  sourceTicketId: z.string().min(1),
  targetTicketId: z.string().min(1),
}).strict();
export const subTicketGatingSchema = dependencySettingsSchema.omit({ satisfiedStageId: true });

export type DependencySettings = z.infer<typeof dependencySettingsSchema>;
export type CreateBlocksInput = z.infer<typeof createBlocksSchema>;

export class DependencyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = 'DependencyError';
  }
}

/**
 * A stage move refused because unsatisfied dependencies gate the target stage.
 * The payload deliberately carries counts only: the other endpoints of an edge may be
 * tickets the caller cannot read, so ids and titles come from the privacy-safe read endpoint.
 */
export class DependencyGateError extends DependencyError {
  constructor(
    public readonly gateCode: DependencyGateCode,
    public readonly edgeCount: number,
  ) {
    super(gateCode, dependencyGateErrorMessage(gateCode, edgeCount), 409);
    this.name = 'DependencyGateError';
  }

  get details(): { code: DependencyGateCode; count: number } {
    return { code: this.gateCode, count: this.edgeCount };
  }
}
