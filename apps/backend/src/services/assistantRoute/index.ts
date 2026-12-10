// DISABLED: route removed (POST /api/assistant/route); kept for reference. Re-enable by uncommenting.
export {};
// import type { JsonValue } from '@openfeature/server-sdk';
// import { logger } from '@/utils/logger';
// import { superpositionClient } from '@/services/superpositionClient';
// import { ASSISTANT_ROUTE_NONE_ID as NONE_ID } from '@/validators/assistantRouteValidator';
// import { askDecision } from '@/services/decision/ask';
// import { isDecisionEngineConfigured } from '@/services/decision/targets';
// import type { AskFailure } from '@/services/decision/types';
// import { chooseInGroups, type AskChoice, type ChoiceOption } from './choiceInGroups';
//
// export interface AssistantRouteAction {
//   id: string;
//   description: string;
// }
//
// interface JevPick {
//   chosen: string;
//   probability: number;
// }
//
// type AssistantRouteResult =
//   | ({ route: 'actions'; actionIds: string[]; confidence: number } & JevPick)
//   | ({ route: 'ask_ai'; reason: 'none' | 'low_confidence' } & JevPick)
//   | { route: 'unavailable' };
//
// // Why a route was unavailable. Logged, not returned: the client treats every cause the same way.
// type UnavailableReason =
//   | 'classifier_not_configured'
//   | 'config_unavailable'
//   | 'disabled'
//   | 'classifier_timeout'
//   | 'classifier_network'
//   | 'classifier_http_error'
//   | 'classifier_bad_answer'
//   | 'cancelled';
//
// // Expected states, not breakage: logged at info so they don't warn on every message.
// const QUIET_REASONS: ReadonlySet<UnavailableReason> = new Set([
//   'classifier_not_configured',
//   'disabled',
//   'cancelled',
// ]);
//
// interface AssistantRouteContext {
//   userId: string;
//   workspaceId: string;
// }
//
// // Overrides `enabled` and the thresholds without a deploy.
// const CONFIG_KEY = 'assistant_route_config';
//
// // Tuned on jev-latest; re-tune when JEV_MODEL changes. ACTION_THRESHOLD applies to
// // 1 - p(none), not the top option: a sentence naming several actions splits the mass between them.
// const ACTION_THRESHOLD = 0.85;
// const ALSO_THRESHOLD = 0.1;
//
// const TIMEOUT_MS = 5000;
//
// const NONE_DESCRIPTION =
//   'None of these: a general question, or a request about something else, for the AI assistant to answer.';
//
// const INSTRUCTIONS =
//   'Which of these is the user asking to do, or asking how to do? Pick none when the ' +
//   'message is about something else or is a general question.';
//
// const SCREEN_INSTRUCTIONS =
//   'If the user asked a question (what, why, who, which, explain), made small talk, or asked ' +
//   'for something to be written, summarized or found, pick none. Otherwise they want something ' +
//   'done in the app: pick the control on the screen they named, or that does it, or that leads to ' +
//   'where it is done.';
//
// const SCREEN_NONE_DESCRIPTION =
//   'None: a question, small talk, or a request to write, summarize or find something, for the ' +
//   'AI assistant to answer.';
//
// const CHECK_INSTRUCTIONS =
//   '`text` holds what the user asked and the control the assistant is about to use. Pick ' +
//   'whether that control is what they asked for, a way to reach it, or something else.';
//
// const CHECK_NONE_DESCRIPTION = 'None: it cannot be told from this.';
//
// export type AssistantRouteMode = 'actions' | 'screen' | 'check';
//
// // Catalog actions are shuffled against position bias; screen controls keep screen order.
// const PROMPTS: Record<
//   AssistantRouteMode,
//   { instructions: string; none: string; order: <T>(items: T[]) => T[] }
// > = {
//   actions: { instructions: INSTRUCTIONS, none: NONE_DESCRIPTION, order: (items) => shuffle(items) },
//   screen: {
//     instructions: SCREEN_INSTRUCTIONS,
//     none: SCREEN_NONE_DESCRIPTION,
//     order: (items) => items,
//   },
//   check: {
//     instructions: CHECK_INSTRUCTIONS,
//     none: CHECK_NONE_DESCRIPTION,
//     order: (items) => items,
//   },
// };
//
// interface AssistantRouteConfig {
//   enabled: boolean;
//   actionThreshold: number;
//   alsoThreshold: number;
// }
//
// const DEFAULT_CONFIG: AssistantRouteConfig = {
//   enabled: true,
//   actionThreshold: ACTION_THRESHOLD,
//   alsoThreshold: ALSO_THRESHOLD,
// };
//
// const isProbability = (value: unknown): value is number =>
//   typeof value === 'number' && value >= 0 && value <= 1;
//
// // Null when Superposition never initialised: retrying its init here would hold the request for
// // its full network timeout. Remote fields are checked one by one, so a mistyped value cannot turn
// // the kill switch off or make every message match.
// const getConfig = async (ctx: AssistantRouteContext): Promise<AssistantRouteConfig | null> => {
//   if (!superpositionClient.isReady()) return null;
//   const remote = await superpositionClient.getObjectValue(
//     CONFIG_KEY,
//     DEFAULT_CONFIG as unknown as JsonValue,
//     { userId: ctx.userId, workspaceId: ctx.workspaceId }
//   );
//   if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return DEFAULT_CONFIG;
//   const { enabled, actionThreshold, alsoThreshold } = remote as Record<string, unknown>;
//   return {
//     enabled: enabled === undefined ? DEFAULT_CONFIG.enabled : enabled === true,
//     actionThreshold: isProbability(actionThreshold)
//       ? actionThreshold
//       : DEFAULT_CONFIG.actionThreshold,
//     alsoThreshold: isProbability(alsoThreshold) ? alsoThreshold : DEFAULT_CONFIG.alsoThreshold,
//   };
// };
//
// const failureReason = (
//   failure: AskFailure | undefined,
//   signal?: AbortSignal
// ): UnavailableReason => {
//   switch (failure?.kind) {
//     case 'timeout':
//       return 'classifier_timeout';
//     case 'network':
//       return 'classifier_network';
//     case 'status':
//       return 'classifier_http_error';
//     default:
//       return signal?.aborted ? 'cancelled' : 'classifier_bad_answer';
//   }
// };
//
// const shuffle = <T>(items: T[]): T[] => {
//   const out = [...items];
//   for (let i = out.length - 1; i > 0; i--) {
//     const j = Math.floor(Math.random() * (i + 1));
//     [out[i], out[j]] = [out[j] as T, out[i] as T];
//   }
//   return out;
// };
//
// export const routeAssistantMessage = async (
//   text: string,
//   actions: AssistantRouteAction[],
//   ctx: AssistantRouteContext,
//   signal?: AbortSignal,
//   mode: AssistantRouteMode = 'actions'
// ): Promise<AssistantRouteResult> => {
//   const prompt = PROMPTS[mode];
//   const started = Date.now();
//   // Never the text or the action descriptions: they are user content.
//   let groups = 1;
//   const log = (level: 'info' | 'warn', fields: Record<string, unknown>) =>
//     logger[level]('assistant route', {
//       ...fields,
//       actions: actions.length,
//       ...(groups > 1 ? { groups } : {}),
//       latencyMs: Date.now() - started,
//     });
//   const finish = (result: AssistantRouteResult, chosen?: string, confidence?: number) => {
//     log('info', {
//       route: result.route,
//       ...(result.route === 'ask_ai' ? { reason: result.reason } : {}),
//       ...(chosen ? { chosen } : {}),
//       ...(confidence !== undefined ? { confidence } : {}),
//     });
//     return result;
//   };
//   const unavailable = (reason: UnavailableReason): AssistantRouteResult => {
//     log(QUIET_REASONS.has(reason) ? 'info' : 'warn', { route: 'unavailable', reason });
//     return { route: 'unavailable' };
//   };
//
//   if (!isDecisionEngineConfigured()) return unavailable('classifier_not_configured');
//   const config = await getConfig(ctx);
//   if (!config) return unavailable('config_unavailable');
//   if (!config.enabled) return unavailable('disabled');
//
//   // Ordered as the mode wants (see PROMPTS). Criteria are built with fromEntries, not
//   // `criteria[id] =`: ids come from the request, and fromEntries defines own keys without going
//   // through prototype setters.
//   const options: ChoiceOption[] = prompt
//     .order(actions)
//     .map((action) => [action.id, action.description] as const);
//   const offeredIds = new Set(actions.map((action) => action.id));
//
//   let failure: AskFailure | undefined;
//   const ask: AskChoice = async (criteria, timeoutMs) => {
//     const answers = await askDecision(
//       'assistant_route',
//       { text: text.trim() },
//       { action: { type: 'choice', instructions: prompt.instructions, criteria } },
//       timeoutMs,
//       signal,
//       {
//         onFailure: (f) => {
//           failure ??= f;
//         },
//       }
//     );
//     const answer = answers?.action;
//     return answer?.type === 'choice' ? answer : null;
//   };
//   // More options than the engine takes in one question (a busy screen) go in groups.
//   const asked = await chooseInGroups(options, [NONE_ID, prompt.none], ask, TIMEOUT_MS);
//   groups = asked.groups;
//   const answer = asked.answer;
//   if (!answer) return unavailable(failureReason(failure, signal));
//
//   const pick: JevPick = {
//     chosen: answer.choice,
//     probability: answer.probabilities[answer.choice] ?? answer.confidence ?? 0,
//   };
//   if (answer.choice === NONE_ID)
//     return finish({ route: 'ask_ai', reason: 'none', ...pick }, NONE_ID);
//
//   const scored = Object.entries(answer.probabilities)
//     .filter(([id]) => id !== NONE_ID && offeredIds.has(id))
//     .sort((a, b) => b[1] - a[1]);
//   const confidence =
//     scored.length > 0
//       ? Math.min(
//           1,
//           scored.reduce((sum, [, p]) => sum + p, 0)
//         )
//       : answer.confidence;
//   if (confidence === undefined || confidence < config.actionThreshold) {
//     return finish(
//       { route: 'ask_ai', reason: 'low_confidence', ...pick },
//       answer.choice,
//       confidence
//     );
//   }
//
//   const offered = scored.filter(([, p]) => p >= config.alsoThreshold).map(([id]) => id);
//   const actionIds = offered.length > 0 ? offered : [answer.choice];
//
//   return finish({ route: 'actions', actionIds, confidence, ...pick }, pick.chosen, confidence);
// };
