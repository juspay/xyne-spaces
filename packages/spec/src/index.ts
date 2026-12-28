// @xyne/spec: what comes into the backend and what of it is unreadable. Definitions only: no logic
// that reads a value, no I/O. Imports nothing from the workspace (zod only). See README.md.
//
// contract/: the definitions. API routes (api/), internal service routes (internal-api/), the SDK
// API's own routes (sdk-api/), events (events/), Zero mutators (mutators.ts), compose template
// declarations (composeTemplates.ts), replies from outside services (gateway-answers.ts), and only
// the enums and types those definitions use (enums.ts, types.ts). This is where routes, mutators and
// compose templates are added and changed.
export * from './contract/composeTemplates.js';
export * from './contract/indexingTemplates.js';
export { canvasBlobSchema, canvasStoredContentSchema, isMutatorName, mutatorContracts, upsertManyFormEntityValuesBase } from './contract/mutators.js';
export { GATEWAY_ANSWERS } from './contract/gateway-answers.js';
export type { GatewayAnswerName } from './contract/gateway-answers.js';
export type { MutatorName } from './contract/mutators.js';
export { api, auth, clawSessionRoutes, routeNames } from './contract/api/index.js';
export { mobilePushJob, notificationReceivedSocketEvent, orgMemberNotificationEvent } from './contract/events/index.js';
export { internalApi, internalAuth, internalRouteNames } from './contract/internal-api/index.js';
export { sdkApi, sdkApiAuth, sdkRouteNames } from './contract/sdk-api/index.js';
export type { AccessibleNode } from './contract/api/collections/index.js';
export { appsContentFormatSchema, appsFlowInputSchema, appsChatPostMessageBodySchema, appsChatPostEphemeralBodySchema, appsChatPostEphemeralResponseSchema, appsChatUpdateMessageBodySchema, appsChatActionResponseSchema, appsChatDeleteMessageBodySchema, appsChatAgentProgressBodySchema, appsChatAgentProgressResponseSchema } from './contract/api/apps/chat/index.js';
export { memorySearchBodySchema, memoryUpdateBodySchema, memoryReplaceSessionBodySchema, memoryDeleteSessionsBodySchema } from './contract/api/memory/index.js';
export { appsSlackChatDeleteBodySchema, appsSlackChatDeleteResponseSchema, appsSlackChatPostMessageBodySchema, appsSlackChatPostEphemeralBodySchema, appsSlackChatUpdateBodySchema } from './contract/api/apps/slack/index.js';
export { conversationConflict as appsWorkflowConversationConflictSchema, conversationStreamEvent as appsWorkflowConversationStreamEventSchema, deliveryAccepted as appsWorkflowDeliveryAcceptedSchema, deliveryRefused as appsWorkflowDeliveryRefusedSchema, turn as appsWorkflowTurnSchema, workflowError as appsWorkflowErrorSchema } from './contract/api/apps/workflows/index.js';
export { activityPayloadSchema } from './contract/api/activity/index.js';
export { authUser } from './contract/api/auth/index.js';
export { deskMetricsQuery, deskMetricsResponse } from './contract/api/desk-metrics/index.js';
export { TagMethodSchema, CreateTagBodySchema, UpdateTagBodySchema, DeleteTagBodySchema, SetManualTagsBodySchema, CreateTagsConfigBodySchema, UpdateTagsConfigBodySchema } from './contract/api/tags/index.js';
export * from './contract/enums.js';
export * from './contract/types.js';

// core/: the building blocks the definitions are written with: UnreadableString, the contract and
// route builders, fact names, the sealed column maps, the compose template type. Imports nothing
// from contract/. Rarely changed.
export { EXTRACTORS, derive, derivedFactsSchema, fieldFactsSchema } from './core/extractors.js';
export type { Derivable, ExtractorGroups, ExtractorName, ExtractorOutput, ExtractorParams, FieldFacts, DerivedFacts, GmailAttachmentFacts, GmailMessageFacts, SubjectPriority, TelephonyCallState, VerifiedIdToken } from './core/extractors.js';
export { defineRequestContract, makeUnreadable, sourceFieldNames, derivedNames } from './core/define.js';
// Paths into a request body, as REQUEST and MUTATOR manifest rules name them ("a.b.d", "items[].id").
export { copyAtPath, coversPath, forEachLeaf, formatRequestPath, indexedPath, mapAtPath, mapAtPathAsync, parseRequestPath, requestPathsOf } from './core/request-paths.js';
export type { RequestFieldPath, RequestPaths } from './core/request-paths.js';
// Strings encrypted inside a Json or text[] column, by path ("actions[].label", "tags[]").
export { declaredStoredPaths, isStoredPath, mapStoredPaths, storedPaths } from './core/stored-json.js';
export type { StoredPaths } from './core/stored-json.js';
// The text encrypted inside JSON with no fixed shape (a workflow run's data): all but the plaintext keys.
export { mapUnreadableTextByKey } from './core/stored-json.js';
export type { StoredJsonKeyRule } from './core/stored-json.js';
export { UnreadableString, UnreadableStringMisuse, hasJsonContent, hasText, redactUnreadable, unreadableJson, unreadableString } from './core/unreadable-string.js';
// The five doors, the only ways to read an UnreadableString (reveal() itself is not exported).
export { openForClient, openForEgress, openForEncryptionService, openForPrismaWrite, openForZeroWrite } from './core/unreadable-string.js';
export type { Door } from './core/unreadable-string.js';
// Whether a schema has an unreadableString() anywhere inside. core/compose.ts uses it to find a
// template's unreadable inputs; nothing outside this package imports it today.
export { holdsUnreadableSchema } from './core/unreadable-string.js';
export type { DerivedSpec, Encrypted, FieldDerived, RequestContract, RequestBody, RequestDerived, RequestOf, SourceToDerived, UnreadableBody } from './core/define.js';
export { UNREADABLE_PRISMA_COLUMNS, UNREADABLE_PRISMA_JSON_COLUMNS, UNREADABLE_ZERO_COLUMNS, UNREADABLE_ZERO_JSON_COLUMNS } from './core/columns.js';
export { ROUTE_METHODS, defineAuth, defineRoute, defineRouteNames, defineRouter, requestContractOf, route, routeAllowsCookie, routeContracts, routeSpecProblems, unreadableFileFieldsOf, unreadableResponsePaths, unreadableSchemaPaths, REPEAT_SEGMENT_PREFIX } from './core/api-route.js';
export { unreadableFile } from './core/unreadable-file.js';
export type { AnyRouteContract, AuthMap, ResponseFieldPath, FactsFor, Prefixed, RouteBody, RouteBodyInput, RouteContract, RouteDerived, RouteGroup, RouteMethod, RouteParams, RouteQuery, RouteAuth, RouteAuths, RouteEntries, RouteNames, RouteResponse, RouteTable, UnreadableKeys } from './core/api-route.js';
export { defineEvent, unreadableEventPaths } from './core/event.js';
export type { AnyEventContract, EventContract, EventPayload, EventWire } from './core/event.js';
export { declareComposeTemplate } from './core/compose.js';
export type { ComposeInputs, ComposeResult, ComposeTemplate } from './core/compose.js';
