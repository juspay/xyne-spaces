// @xyne/spec.
//
// contract/: the API route and Zero mutator definitions, and the enums and types they are built from.
// This is where routes, mutators and compose templates are added and changed.
export * from './contract/composeTemplates.js';
export { isMutatorName, mutatorContracts } from './contract/mutators.js';
export { GATEWAY_ANSWERS } from './contract/gateway-answers.js';
export type { GatewayAnswerName } from './contract/gateway-answers.js';
export type { MutatorName } from './contract/mutators.js';
export { api, auth } from './contract/api/index.js';
export { internalApi, internalAuth } from './contract/internal-api/index.js';
export type { AccessibleNode } from './contract/api/collections/index.js';
export { appsContentFormatSchema, appsFlowInputSchema, appsChatPostMessageFields, refineAppsChatPostMessage, appsChatPostMessageBodySchema, appsChatPostEphemeralBodySchema, appsChatPostEphemeralResponseSchema, appsChatUpdateMessageBodySchema, appsChatActionResponseSchema, appsChatDeleteMessageBodySchema, appsChatAgentProgressBodySchema, appsChatAgentProgressResponseSchema } from './contract/api/apps/chat/index.js';
export { memorySearchBodySchema, memoryUpdateBodySchema, memoryReplaceSessionBodySchema, memoryDeleteSessionsBodySchema } from './contract/api/memory/index.js';
export { appsSlackChatDeleteBodySchema, appsSlackChatDeleteResponseSchema, appsSlackChatPostMessageBodySchema, appsSlackChatPostEphemeralBodySchema, appsSlackChatUpdateBodySchema } from './contract/api/apps/slack/index.js';
export { activityPayloadSchema } from './contract/api/activity/index.js';
export { authUser } from './contract/api/auth/index.js';
export { deskMetricsQuery, deskMetricsResponse } from './contract/api/desk-metrics/index.js';
export { TagMethodSchema, CreateTagBodySchema, UpdateTagBodySchema, DeleteTagBodySchema, SetManualTagsBodySchema, CreateTagsConfigBodySchema, UpdateTagsConfigBodySchema } from './contract/api/tags/index.js';
export * from './contract/enums.js';
export * from './contract/types.js';

// core/: the machinery the definitions use (UnreadableString, the contract builders, fact names, the
// unreadable column maps). Rarely changed.
export { EXTRACTORS, derive, derivedFactsSchema, fieldFactsSchema } from './core/extractors.js';
export type { Derivable, ExtractorGroups, ExtractorName, ExtractorOutput, FieldFacts, DerivedFacts } from './core/extractors.js';
export { defineRequestContract, makeUnreadable, sourceFieldNames, derivedNames } from './core/define.js';
export { UnreadableString, UnreadableStringMisuse, hasText, redactUnreadable, reveal, unreadableString } from './core/unreadable-string.js';
// Used by @xyne/transform's compose (it imported the file directly while both lived in @xyne/shared).
export { holdsUnreadableSchema } from './core/unreadable-string.js';
export type { DerivedSpec, Encrypted, FieldDerived, RequestContract, RequestBody, RequestDerived, RequestOf, SourceToDerived, UnreadableBody } from './core/define.js';
export { SEALED_COLUMNS, SEALED_ON_ROW, UNREADABLE_COLUMNS, UNREADABLE_ON_ROW } from './core/columns.js';
export { ROUTE_METHODS, defineAuth, defineRoute, defineRouter, requestContractOf, route, routeAllowsCookie, routeContracts, routeSpecProblems, unreadableResponsePaths, REPEAT_SEGMENT_PREFIX } from './core/api-route.js';
export type { AnyRouteContract, AuthMap, ResponseFieldPath, FactsFor, Prefixed, RouteBody, RouteBodyInput, RouteContract, RouteDerived, RouteGroup, RouteMethod, RouteParams, RouteQuery, RouteAuth, RouteAuths, RouteEntries, RouteResponse, RouteTable, UnreadableKeys } from './core/api-route.js';
export { declareComposeTemplate } from './core/compose.js';
export type { ComposeInputs, ComposeResult, ComposeTemplate } from './core/compose.js';
