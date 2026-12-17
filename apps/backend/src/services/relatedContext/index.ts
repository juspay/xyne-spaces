// DISABLED: route removed (POST /api/vespaSearch/related); kept for reference. Re-enable by uncommenting.
export {};
// import type { JsonValue } from '@openfeature/server-sdk';
// import { isRelatedDraftWorthLookingUp, normalizeRelatedDraft } from '@xyne/shared';
// import { quotedCandidateQuestionTemplate } from '@xyne/spec';
// import { type UnreadableString } from '@xyne/spec';
// import { composeSafe } from '@/services/encryption/unreadableBuilder';
// import { logger } from '@/utils/logger';
// import { superpositionClient } from '@/services/superpositionClient';
// import type { TransformedSearchResult } from '@/services/vespaSearch/resultTransform';
// import { askDecision } from '@/services/decision/ask';
// import { isDecisionEngineConfigured } from '@/services/decision/targets';
// import type { DecisionAnswer, AskFailure, YesNoQuestion, DecisionQuestion } from '@/services/decision/types';
// import {
//   MAX_CANDIDATE_CHARS,
//   retrieveCandidates,
//   type Candidate,
//   type CandidateKind,
//   type RetrievalContext,
// } from './retrieval';
//
// /** How an existing item relates to what someone is typing. */
// export type RelatedLabel = 'answers_it' | 'same_question' | 'related_discussion';
//
// export interface RelatedItem {
//   id: string;
//   kind: CandidateKind;
//   label: RelatedLabel;
//   /** P(the item is about the same thing as the draft), from Jev. For ordering and tuning. */
//   confidence: number;
//   /** The search result to open, in the shape cmd+K navigation takes. */
//   result: TransformedSearchResult;
// }
//
// export interface RelatedContext {
//   items: RelatedItem[];
//   /**
//    * Whether the draft was ready to search. False means it was not searched — cut off
//    * mid-sentence, or nothing to look up — rather than searched with nothing found.
//    * Absent when that could not be decided (Jev did not answer).
//    */
//   ready?: boolean;
//   /**
//    * The lookup failed — Jev or the search did not answer. Nothing to show for now, but
//    * not an answer to remember: the next pause is worth asking again.
//    */
//   failed?: boolean;
// }
//
// /** Who is typing (their full ACL context) and the thread they are typing in, if any. */
// export type RelatedContextRequest = RetrievalContext;
//
// /**
//  * Superposition object, merged over the defaults below so a partial override (say,
//  * `{ "enabled": true }` for one workspace) keeps every other value.
//  */
// const CONFIG_KEY = 'chat_related_context_config';
//
// interface RelatedContextConfig {
//   enabled: boolean;
//   /**
//    * Message hits fetched before they are collapsed into threads. Several replies of
//    * one thread come back as separate hits, so this runs well above perKind to leave
//    * enough distinct threads.
//    */
//   messageHits: number;
//   /**
//    * Candidates kept per kind (threads, tickets, canvases, calls). This bounds the
//    * pool Jev judges — two questions each, all in one request, which takes longer the
//    * more it carries — not what is shown: every candidate that clears minRelevance
//    * comes back.
//    */
//   perKind: number;
//   /** P(the draft is a finished thought worth searching) needed to search at all. */
//   completeThreshold: number;
//   /**
//    * P(the candidate is about the same thing) needed to show it. On jev-trained over
//    * the seeded scenarios, matches scored 0.53-0.96 and look-alikes 0.01-0.12.
//    */
//   minRelevance: number;
//   /**
//    * Per Jev request. There are two, one after the other: whether the draft is ready
//    * to search, then — after the search — the verdicts on what it found.
//    */
//   timeoutMs: number;
// }
//
// const DEFAULT_CONFIG: RelatedContextConfig = {
//   enabled: false,
//   messageHits: 50,
//   perKind: 10,
//   completeThreshold: 0.5,
//   minRelevance: 0.4,
//   timeoutMs: 5000,
// };
//
// const getConfig = async (req: RelatedContextRequest): Promise<RelatedContextConfig> => {
//   const remote = (await superpositionClient.getObjectValue(CONFIG_KEY, {} as JsonValue, {
//     userId: req.auth.userId,
//     workspaceId: req.auth.workspaceId,
//   })) as Partial<RelatedContextConfig> | null;
//   return { ...DEFAULT_CONFIG, ...remote };
// };
//
// /**
//  * Whether the draft says enough to look anything up. Not whether it is a question: an
//  * update or a decision relates to earlier work as much as a question does. What
//  * fails is the unfinished and the empty — the pause mid-sentence, the "sounds good".
//  * Plain wording with an example per side, as the cmd+K intent question learned.
//  */
// const IS_COMPLETE: YesNoQuestion = {
//   type: 'noul',
//   instructions:
//     'Is `draft` a finished thought with a clear subject that earlier conversations, ' +
//     'tickets or documents could be about?',
//   criteria: {
//     true:
//       'A complete question, problem, request, update or decision, like "how do I get ' +
//       'staging VPN access", "the settlement report is late again" or "we are moving ' +
//       'the release to Friday"',
//     false:
//       'Cut off mid-sentence, or nothing to look up, like "can you check why the", ' +
//       '"ok sounds good, thanks" or "haha nice one"',
//   },
// };
//
// /** The gate: the cleanest signal Jev gives here, far cleaner than the label's own score. */
// const RELEVANT_CRITERIA = {
//   true: 'The same problem or topic, even in different words',
//   false: 'A different subject, even if some words match',
// };
//
// const RELATION_CRITERIA = {
//   answers_it: 'It contains the answer, the fix or the steps for what the draft asks or reports.',
//   same_question:
//     'Someone already asked the same question or reported the same problem there, but it gives no answer.',
//   related_discussion: 'It discusses the same topic or problem, without a direct answer.',
//   unrelated: 'It is about something else, even if some words match.',
// };
//
// const KIND_NAMES: Record<CandidateKind, string> = {
//   thread: 'chat thread',
//   ticket: 'ticket',
//   canvas: 'document',
//   call: 'call',
// };
//
// const LABELS: RelatedLabel[] = ['answers_it', 'same_question', 'related_discussion'];
//
// /**
//  * A candidate as one fenced quote. Any run of three or more quote marks is taken out
//  * of the text in one pass, so nothing left over can close the fence early. Backticks
//  * become plain quotes: in Jev's instructions they point into the state, and a quoted
//  * `draft` would pull the user's own draft into someone else's message.
//  */
// const quoteText = (kind: CandidateKind, text: string): string => {
//   const quoted = text.replace(/"{3,}/g, '"').replace(/`/g, "'");
//   return `Candidate ${KIND_NAMES[kind]}:\n"""\n${quoted}\n"""`;
// };
//
// /**
//  * One question about a candidate: the candidate quoted, then `question`. Text holding sealed
//  * values (a chat thread's messages, a hit's message or description) is quoted by a compose
//  * (quotedCandidateQuestion, the same quoting) and goes out as one sealed value.
//  */
// const candidateQuestion = async (
//   candidate: Candidate,
//   question: string,
//   workspaceId: string
// ): Promise<string | UnreadableString> => {
//   if (typeof candidate.text === 'string') return `${quoteText(candidate.kind, candidate.text)}\n${question}`;
//   const result = await composeSafe(
//     {
//       template: quotedCandidateQuestionTemplate,
//       inputs: {
//         header: `Candidate ${KIND_NAMES[candidate.kind]}`,
//         question,
//         maxChars: MAX_CANDIDATE_CHARS,
//         ...(candidate.text.messages ? { messages: candidate.text.messages } : {}),
//         lines: candidate.text.lines,
//       },
//     },
//     { workspaceId }
//   );
//   if (result.unchanged) throw new Error('related context: compose returned unchanged without a current value');
//   return result.value;
// };
//
// /**
//  * Every candidate's questions, for one Jev request. Jev answers each question on its
//  * own, seeing only the state and that question's instructions — so with just the
//  * draft in the state and each candidate quoted into its own two questions, every
//  * verdict weighs the draft against that one candidate. (Candidates put side by side
//  * in the state bled into each other's answers: a VPN guide scored as "the answer" to
//  * a double charge because the charge runbook sat next to it.)
//  *
//  * The price of this shape: other people's text sits in the instructions, so a message
//  * written to argue its own relevance could get itself shown. Every candidate came from
//  * the reader's own permission-filtered search, so the worst it can do is show up where
//  * it doesn't belong.
//  */
// const verdictQuestions = async (
//   candidates: Candidate[],
//   workspaceId: string
// ): Promise<Record<string, DecisionQuestion>> =>
//   Object.fromEntries(
//     (
//       await Promise.all(
//         candidates.map(async (candidate, i): Promise<Array<[string, DecisionQuestion]>> => [
//           [
//             `relevant${i}`,
//             {
//               type: 'noul',
//               instructions: await candidateQuestion(
//                 candidate,
//                 'Is this candidate about the same problem or topic as `draft`?',
//                 workspaceId
//               ),
//               criteria: RELEVANT_CRITERIA,
//             },
//           ],
//           [
//             `relation${i}`,
//             {
//               type: 'choice',
//               instructions: await candidateQuestion(
//                 candidate,
//                 'How does this candidate relate to what `draft` asks or reports?',
//                 workspaceId
//               ),
//               criteria: RELATION_CRITERIA,
//             },
//           ],
//         ])
//       )
//     ).flat()
//   );
//
// /**
//  * How an on-topic candidate relates. The likeliest of the three related answers, since
//  * once an item is on topic "unrelated" is not a choice left to make; a tie goes to the
//  * milder claim. When Jev left any of the three unscored, its own choice, and failing
//  * that the mildest claim.
//  */
// const labelOf = (relation: Extract<DecisionAnswer, { type: 'choice' }>): RelatedLabel => {
//   const { probabilities, choice } = relation;
//   if (LABELS.every((label) => probabilities[label] !== undefined)) {
//     // LABELS runs from the strongest claim to the mildest, so `>=` hands ties onward.
//     return LABELS.reduce((best, next) =>
//       (probabilities[next] ?? 0) >= (probabilities[best] ?? 0) ? next : best
//     );
//   }
//   return LABELS.find((label) => label === choice) ?? 'related_discussion';
// };
//
// /**
//  * While Jev is down, lookups end at once instead of each waiting out the timeout. Set
//  * when the small readiness call fails the way an outage does — a timeout, no
//  * connection, a 5xx. A 4xx or an odd answer is about one draft, not everyone's; and a
//  * verdict call can fail on its size alone.
//  */
// const JEV_COOLDOWN_MS = 30_000;
// let jevDownUntil = 0;
// const isOutage = (failure: AskFailure): boolean =>
//   failure.kind === 'timeout' ||
//   failure.kind === 'network' ||
//   (failure.kind === 'status' && failure.status >= 500);
//
// /**
//  * The candidates that are about what the draft is about, most relevant first, each
//  * with how it relates; null when Jev could not say. Relevance decides whether it
//  * shows. A candidate whose answers came back unusable is skipped on its own; the
//  * others still count.
//  */
// async function classify(
//   draft: string,
//   candidates: Candidate[],
//   config: RelatedContextConfig,
//   signal: AbortSignal | undefined,
//   workspaceId: string
// ): Promise<RelatedItem[] | null> {
//   const started = Date.now();
//   const answers = await askDecision(
//     'related_context_verdict',
//     { draft },
//     await verdictQuestions(candidates, workspaceId),
//     config.timeoutMs,
//     signal,
//     { partial: true, workspaceId }
//   );
//   const ms = Date.now() - started;
//   logger.info('[RelatedContext] jev verdicts', {
//     candidates: candidates.length,
//     ok: answers !== null,
//     ms,
//   });
//   if (!answers) {
//     // The status or timeout is in the classifier client's warning just before this.
//     if (!signal?.aborted) {
//       logger.error('[RelatedContext] jev verdict call failed', {
//         candidates: candidates.length,
//         ms,
//       });
//     }
//     return null;
//   }
//
//   const items = candidates.flatMap((candidate, i): RelatedItem[] => {
//     const relevant = answers[`relevant${i}`];
//     const relation = answers[`relation${i}`];
//     if (relevant?.type !== 'noul' || relation?.type !== 'choice') return [];
//     if (relevant.noul < config.minRelevance) return [];
//     return [
//       {
//         id: candidate.id,
//         kind: candidate.kind,
//         label: labelOf(relation),
//         confidence: relevant.noul,
//         result: candidate.result,
//       },
//     ];
//   });
//   // Everything that clears the threshold, most relevant first — no cap.
//   return items.sort((a, b) => b.confidence - a.confidence);
// }
//
// /**
//  * Finds conversations, tickets, documents and calls a draft relates to, and how:
//  * where it is answered, where it was asked before, where it was discussed.
//  *
//  * First, whether the draft is ready to search: a finished thought — a question, but
//  * also an update or a decision — not a half-typed sentence or a "sounds good". Only
//  * a ready draft is searched (one search per kind, all at once), and what the search
//  * finds goes to Jev in one call. A draft that is not ready comes back
//  * `{ items: [], ready: false }`, so "not searched" is never mistaken for "nothing
//  * found".
//  *
//  * Returns null only when the feature is off for this user (not configured, or turned
//  * off in Superposition) — the client stops asking for a while. Anything that fails
//  * for this one draft (Jev down or slow, every search erroring) is
//  * `{ items: [], failed: true }`: nothing to show now, but not an answer to keep — the
//  * next pause in typing is worth trying. Never throws.
//  *
//  * `signal` is the caller's client going away — they typed on, or left. Work that has
//  * not started yet is skipped and a Jev call in flight is cancelled.
//  *
//  * Drafts include DMs and private channels, so like radar dedup this only runs
//  * against a Jev that was pointed at explicitly (JEV_URL and JEV_MODEL set), never
//  * the public default endpoint.
//  */
// export async function findRelatedContext(
//   text: string,
//   req: RelatedContextRequest,
//   signal?: AbortSignal
// ): Promise<RelatedContext | null> {
//   if (!isDecisionEngineConfigured()) return null;
//   let config: RelatedContextConfig;
//   try {
//     config = await getConfig(req);
//   } catch (error) {
//     // The flag store is down: treat the feature as off rather than guessing it is on.
//     logger.warn('[RelatedContext] config unavailable', {
//       error: error instanceof Error ? error.name : 'unknown',
//     });
//     return null;
//   }
//   if (!config.enabled) return null;
//
//   const nothing: RelatedContext = { items: [] };
//   const failed: RelatedContext = { items: [], failed: true };
//   const started = Date.now();
//   try {
//     // The composer's own rule, checked again: short drafts, slash commands and ones
//     // that are only mentions or links end here, at no cost.
//     const draft = normalizeRelatedDraft(text);
//     if (!isRelatedDraftWorthLookingUp(draft)) return { items: [], ready: false };
//     if (Date.now() < jevDownUntil) {
//       logger.info('[RelatedContext] lookup', { outcome: 'jev_cooling_down' });
//       return failed;
//     }
//
//     const gate = await askDecision('related_context_gate', { draft }, { is_complete: IS_COMPLETE }, config.timeoutMs, signal, {
//       onFailure: (failure) => {
//         if (isOutage(failure)) jevDownUntil = Date.now() + JEV_COOLDOWN_MS;
//       },
//     });
//     const jevGateMs = Date.now() - started;
//     if (signal?.aborted) return nothing;
//     if (!gate) {
//       logger.error('[RelatedContext] jev is_complete call failed', { ms: jevGateMs });
//       logger.info('[RelatedContext] lookup', { jevGateMs, outcome: 'jev_failed' });
//       return failed;
//     }
//     const isComplete = gate.is_complete;
//     if (isComplete.type !== 'noul' || isComplete.noul < config.completeThreshold) {
//       logger.info('[RelatedContext] lookup', { jevGateMs, outcome: 'not_ready' });
//       return { items: [], ready: false };
//     }
//
//     const retrievalStarted = Date.now();
//     const found = await retrieveCandidates(
//       draft,
//       req,
//       { messageHits: config.messageHits, perKind: config.perKind },
//       signal
//     );
//     const retrievalMs = Date.now() - retrievalStarted;
//     const candidates = found ?? [];
//     // One line per lookup: where the time went and how it ended. Never the draft.
//     const summary = (extra: Record<string, unknown>): void => {
//       logger.info('[RelatedContext] lookup', {
//         jevGateMs,
//         retrievalMs,
//         candidates: candidates.length,
//         totalMs: Date.now() - started,
//         ...extra,
//       });
//     };
//     const searched = (items: RelatedItem[]): RelatedContext => ({ items, ready: true });
//
//     if (signal?.aborted) {
//       summary({ outcome: 'abandoned' });
//       return nothing;
//     }
//     if (!found) {
//       summary({ outcome: 'search_failed' });
//       return { ...failed, ready: true };
//     }
//     if (candidates.length === 0) {
//       summary({ outcome: 'no_candidates' });
//       return searched([]);
//     }
//
//     const items = await classify(draft, candidates, config, signal, req.auth.workspaceId);
//     if (signal?.aborted) {
//       summary({ outcome: 'abandoned' });
//       return nothing;
//     }
//     if (!items) {
//       summary({ outcome: 'jev_failed' });
//       return { ...failed, ready: true };
//     }
//     summary({ outcome: 'ok', items: items.length });
//     return searched(items);
//   } catch (error) {
//     // The error's name only: its message can carry the draft.
//     logger.error('[RelatedContext] lookup failed', {
//       error: error instanceof Error ? error.name : 'unknown',
//       totalMs: Date.now() - started,
//     });
//     return failed;
//   }
// }
