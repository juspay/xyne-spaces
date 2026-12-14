// @xyne/spec: what comes into the backend and what of it is unreadable. Definitions only: no logic
// that reads a value, no I/O. Imports nothing from the workspace (zod only). See README.md.
//
// contract/: the definitions. API routes (api/), internal service routes (internal-api/), Zero
// mutators (mutators.ts), compose template declarations (composeTemplates.ts), replies from outside
// services (gateway-answers.ts), and only the enums and types those definitions use (enums.ts,
// types.ts). This is where routes, mutators and compose templates are added and changed.
export * from './contract/composeTemplates.js';
export { canvasBlobSchema, canvasStoredContentSchema, isMutatorName, mutatorContracts } from './contract/mutators.js';
export { GATEWAY_ANSWERS } from './contract/gateway-answers.js';
export type { GatewayAnswerName } from './contract/gateway-answers.js';
export type { MutatorName } from './contract/mutators.js';
export { api, auth } from './contract/api/index.js';
export { internalApi, internalAuth } from './contract/internal-api/index.js';
export type { AccessibleNode } from './contract/api/collections/index.js';
export { appsContentFormatSchema, appsFlowInputSchema, appsChatPostMessageFields, refineAppsChatPostMessage, appsChatPostMessageBodySchema, appsChatPostEphemeralBodySchema, appsChatPostEphemeralResponseSchema, appsChatUpdateMessageBodySchema, appsChatActionResponseSchema, appsChatDeleteMessageBodySchema, appsChatAgentProgressBodySchema, appsChatAgentProgressResponseSchema } from './contract/api/apps/chat/index.js';
export { memorySearchBodySchema, memoryUpdateBodySchema, memoryReplaceSessionBodySchema, memoryDeleteSessionsBodySchema } from './contract/api/memory/index.js';
export { appsSlackChatDeleteBodySchema, appsSlackChatDeleteResponseSchema, appsSlackChatPostMessageBodySchema, appsSlackChatPostEphemeralBodySchema, appsSlackChatUpdateBodySchema } from './contract/api/apps/slack/index.js';
export { conversationConflict as appsWorkflowConversationConflictSchema, conversationStreamEvent as appsWorkflowConversationStreamEventSchema, deliveryAccepted as appsWorkflowDeliveryAcceptedSchema, deliveryRefused as appsWorkflowDeliveryRefusedSchema, turn as appsWorkflowTurnSchema, workflowError as appsWorkflowErrorSchema } from './contract/api/apps/workflows/index.js';
export { activityPayloadSchema } from './contract/api/activity/index.js';
export { authUser } from './contract/api/auth/index.js';
export { deskMetricsQuery, deskMetricsResponse } from './contract/api/desk-metrics/index.js';
export { TagMethodSchema, CreateTagBodySchema, UpdateTagBodySchema, DeleteTagBodySchema, SetManualTagsBodySchema, CreateTagsConfigBodySchema, UpdateTagsConfigBodySchema } from './contract/api/tags/index.js';
export * from './contract/enums.js';
export * from './contract/types.js';

// core/: the building blocks the definitions are written with: Unreadable and the kinds of value it
// holds, the contract and route builders, fact names, the sealed column maps, the compose template
// type. Imports nothing from contract/. Rarely changed.
export { EXTRACTORS, EXTRACTOR_KINDS, derive, derivedFactsSchema, fieldFactsSchema } from './core/extractors.js';
export type { Derivable, ExtractorGroups, ExtractorKind, ExtractorName, ExtractorOfKind, ExtractorOutput, FieldFacts, DerivedFacts } from './core/extractors.js';
export { defineRequestContract, makeUnreadable, sourceFieldNames, derivedNames } from './core/define.js';
export { AnyUnreadable, Unreadable, UnreadableMisuse, hasText, redactUnreadable, unreadable, unreadableKindOf } from './core/unreadable.js';
export type { HeldValue, KindOfUnreadable, ValueOfUnreadable } from './core/unreadable.js';
// The five doors, the only ways to read an Unreadable (reveal() itself is not exported).
export { openForClient, openForEgress, openForEncryptionService, openForPrismaWrite, openForZeroWrite } from './core/unreadable.js';
export type { Door } from './core/unreadable.js';
// Whether a schema has an unreadable field anywhere inside. core/compose.ts uses it to find a
// template's unreadable inputs; nothing outside this package imports it today.
export { holdsUnreadableSchema } from './core/unreadable.js';
export { UNREADABLE_KINDS, decodePlaintext, encodePlaintext, holdsKind } from './core/unreadable-kind.js';
export type { JsonArray, JsonObject, JsonPrimitive, JsonValue, KindOf, KindValue, Plaintext, UnreadableKind, UnreadableValue } from './core/unreadable-kind.js';
export { isCiphertextValue } from './core/ciphertext.js';
export type { DerivedSpec, DerivedSpecFor, Encrypted, FieldDerived, RequestContract, RequestBody, RequestDerived, RequestOf, SourceToDerived, UnreadableBody } from './core/define.js';
export { SEALED_COLUMNS, SEALED_ON_ROW, UNREADABLE_COLUMNS, UNREADABLE_ON_ROW } from './core/columns.js';
export { ROUTE_METHODS, defineAuth, defineRoute, defineRouter, requestContractOf, route, routeAllowsCookie, routeContracts, routeSpecProblems, unreadableResponsePaths, REPEAT_SEGMENT_PREFIX } from './core/api-route.js';
export type { AnyRouteContract, AuthMap, ResponseFieldPath, FactsFor, Prefixed, RouteBody, RouteBodyInput, RouteContract, RouteDerived, RouteGroup, RouteMethod, RouteParams, RouteQuery, RouteAuth, RouteAuths, RouteEntries, RouteResponse, RouteTable, UnreadableKeys } from './core/api-route.js';
export { declareComposeTemplate } from './core/compose.js';
export type { ComposeInputs, ComposeOutput, ComposeResult, ComposeTemplate } from './core/compose.js';
