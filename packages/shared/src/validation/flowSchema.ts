// Contract parts: @xyne/spec (contract/types); plaintext-format parts: @xyne/transform (utils/flowSchema). Re-exported here so existing imports keep working; the rest is client code.
export * from '@xyne/spec/contract/types';
export * from '@xyne/transform/utils/flowSchema';
import { MESSAGE_DELIVERY } from '@xyne/spec/contract/types';
import { agentCapabilitySchema, agentChangeSchema, agentDetailRowSchema, agentIdentitySchema, agentKnowledgeSchema, agentKnowledgeSourceSchema, agentMemorySchema, agentPropsSchema, agentProviderStatusSchema, agentSkillSchema, agentToolSelectionSchema, callSchedulePropsSchema, callSlotSchema, chartPointSchema, chartPropsSchema, chartSeriesPointSchema, codePropsSchema, diffPropsSchema, durationMinutesSchema, execTodoSchema, flowActionSchema, flowComponentSchema, flowDefinitionSchema, mcpConfigurePropsSchema, mcpCredentialFieldSchema, mcpSuggestItemSchema, mcpSuggestPropsSchema, planPropsSchema, prApprovalMetaSchema, prApprovalPropsSchema, prPropsSchema, prProviderSchema, prStatusSchema, proposedTodoSchema, providerSuggestItemSchema, providerSuggestPropsSchema, ticketPrioritySchema, ticketPropsSchema, ticketStatusSchema, userQuestionItemSchema, userQuestionOptionSchema, userQuestionPropsSchema } from '@xyne/transform/utils/flowSchema';
import { z } from 'zod';

export function validateFlowComponent(data: unknown) {
  return flowComponentSchema.safeParse(data);
}

export function validateActionRequest(data: unknown) {
  return actionRequestSchema.safeParse(data);
}

export function validateAppActionResponse(data: unknown) {
  return appActionResponseSchema.safeParse(data);
}

export function validateFlowUIMetadata(data: unknown) {
  return flowUIMetadataSchema.safeParse(data);
}

export function formatValidationErrors(result: { success: false; error: z.ZodError }): string[] {
  return result.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return `${path}${issue.message}`;
  });
}

// ============================================================================
// DEPRECATED — kept for backward compatibility
// ============================================================================

/** @deprecated Use validateFlowDefinition */
export function validateFlowJSON(data: unknown) {
  return flowDefinitionSchema.safeParse(data);
}

/** @deprecated Use validateFlowComponent */
export function validateComponent(data: unknown) {
  return flowComponentSchema.safeParse(data);
}

/** @deprecated Use validateAppActionResponse */
export function validateFlowWebhookResponse(data: unknown) {
  return appActionResponseSchema.safeParse(data);
}

// TS mirrors inferred from the schema so the two can't drift.
export type ProposedTodo = z.infer<typeof proposedTodoSchema>;

export type ExecTodo = z.infer<typeof execTodoSchema>;

export type ExecTodoStatus = ExecTodo['status'];

export type PlanProps = z.infer<typeof planPropsSchema>;

export type PlanPhase = PlanProps['phase'];

// TS mirrors inferred from the schema so the two can't drift.
export type PrStatus = z.infer<typeof prStatusSchema>;

export type PrProvider = z.infer<typeof prProviderSchema>;

export type PrProps = z.infer<typeof prPropsSchema>;

// TS mirrors inferred from the schema so the two can't drift.
export type PrApprovalMeta = z.infer<typeof prApprovalMetaSchema>;

export type PrApprovalProps = z.infer<typeof prApprovalPropsSchema>;

export type PrApprovalPhase = PrApprovalProps['phase'];

export type PrApprovalOutcome = Extract<PrApprovalProps, { phase: 'resolved' }>['outcome'];

// TS mirrors inferred from the schema so the two can't drift.
export type CallSlot = z.infer<typeof callSlotSchema>;

export type DurationMinutes = z.infer<typeof durationMinutesSchema>;

export type CallScheduleProps = z.infer<typeof callSchedulePropsSchema>;

export type CallSchedulePhase = CallScheduleProps['phase'];

export type UserQuestionItem = z.infer<typeof userQuestionItemSchema>;

export type UserQuestionOption = z.infer<typeof userQuestionOptionSchema>;

export type UserQuestionProps = z.infer<typeof userQuestionPropsSchema>;

export type CodeProps = z.infer<typeof codePropsSchema>;

export type DiffProps = z.infer<typeof diffPropsSchema>;

export type TicketProps = z.infer<typeof ticketPropsSchema>;

export type TicketArtifactStatus = z.infer<typeof ticketStatusSchema>;

export type TicketArtifactPriority = z.infer<typeof ticketPrioritySchema>;

export type ChartProps = z.infer<typeof chartPropsSchema>;

export type ChartType = ChartProps['type'];

export type ChartPoint = z.infer<typeof chartPointSchema>;

export type ChartSeriesPoint = z.infer<typeof chartSeriesPointSchema>;

// TS mirrors inferred from the schema so the two can't drift.
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;

export type AgentDetailRow = z.infer<typeof agentDetailRowSchema>;

export type AgentSkill = z.infer<typeof agentSkillSchema>;

export type AgentKnowledgeSource = z.infer<typeof agentKnowledgeSourceSchema>;

export type AgentKnowledge = z.infer<typeof agentKnowledgeSchema>;

export type AgentMemory = z.infer<typeof agentMemorySchema>;

export type AgentProviderStatus = z.infer<typeof agentProviderStatusSchema>;

export type AgentToolSelection = z.infer<typeof agentToolSelectionSchema>;

export type AgentIdentity = z.infer<typeof agentIdentitySchema>;

export type AgentProps = z.infer<typeof agentPropsSchema>;

export type AgentVariant = AgentProps['variant'];

export type AgentDraftProps = Extract<AgentProps, { variant: 'draft' }>;

export type AgentDraftPhase = AgentDraftProps['phase'];

export type AgentProfileProps = Extract<AgentProps, { variant: 'profile' }>;

export type AgentUpdateProps = Extract<AgentProps, { variant: 'update' }>;

export type AgentChange = z.infer<typeof agentChangeSchema>;

export type McpSuggestItem = z.infer<typeof mcpSuggestItemSchema>;

export type McpSuggestProps = z.infer<typeof mcpSuggestPropsSchema>;

export type ProviderSuggestItem = z.infer<typeof providerSuggestItemSchema>;

export type ProviderSuggestProps = z.infer<typeof providerSuggestPropsSchema>;

export type McpCredentialField = z.infer<typeof mcpCredentialFieldSchema>;

export type McpConfigureProps = z.infer<typeof mcpConfigurePropsSchema>;

export type MessageDelivery = (typeof MESSAGE_DELIVERY)[number];

// ============================================================================
// ACTION REQUEST (frontend → Xyne backend)
// ============================================================================

export const actionRequestSchema = z.object({
  actionId: z.string().min(1),
  type: z.enum(['submit', 'inputChange']),
  values: z.record(z.string(), z.unknown()),
  context: z.object({
    flowJSON: flowDefinitionSchema,
    messageId: z.string().min(1),
    conversationId: z.string().min(1),
    token: z.string().optional(),
  }),
  applyToDraft: z.boolean().optional(),
  /** The clicking browser's device signature over a write card's tool call (Claw agents verify it). */
  deviceSignature: z.string().min(1).max(4096).optional(),
  /**
   * The clicking browser's device signature for the Claw agent run this click starts (op "run"
   * over the card's message, the action and the hash of `values`); Claw agents verify it.
   */
  runSignature: z.string().min(1).max(4096).optional(),
});

// ============================================================================
// APP ACTION RESPONSE (app backend → Xyne backend → frontend)
// ============================================================================

export const appActionResponseSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('open_screen'),
    flowJSON: flowDefinitionSchema,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('next_screen'),
    flowJSON: flowDefinitionSchema,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('close_screen'),
    finalMessage: z.string().optional(),
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('update_screen_data'),
    data: z.record(z.string(), z.unknown()),
    componentUpdates: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    type: z.literal('ack'),
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('error'),
    message: z.string(),
    code: z.string().optional(),
    /** True when retrying the same action can succeed (see flowActionErrors.ts). */
    retryable: z.boolean().optional(),
  }),
]);

// ============================================================================
// FLOW UI METADATA (stored in DB message)
// ============================================================================

export const flowUIMetadataSchema = z.object({
  hasFlowUI: z.literal(true),
  flowVersion: z.literal('2.0'),
  flowId: z.string().min(1),
  appId: z.string().min(1),
  flowJSON: flowDefinitionSchema,
});

// ============================================================================
// INFERRED TYPES
// ============================================================================

export type ValidatedFlowDefinition = z.infer<typeof flowDefinitionSchema>;

export type ValidatedFlowComponent = z.infer<typeof flowComponentSchema>;

export type ValidatedActionRequest = z.infer<typeof actionRequestSchema>;

export type ValidatedAppActionResponse = z.infer<typeof appActionResponseSchema>;

export type ValidatedFlowUIMetadata = z.infer<typeof flowUIMetadataSchema>;

export type ValidatedFlowAction = z.infer<typeof flowActionSchema>;

// Old type aliases for compat
/** @deprecated */
export const flowJSONSchema = flowDefinitionSchema;

/** @deprecated */
export const componentSchema = flowComponentSchema;

/** @deprecated */
export const flowWebhookResponseSchema = appActionResponseSchema;

/** @deprecated */
export type ValidatedFlowJSON = ValidatedFlowDefinition;
