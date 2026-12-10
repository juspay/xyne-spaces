// DISABLED: route removed (POST /api/vespaSearch/related); kept for reference. Re-enable by uncommenting.
export {};
// import { UnreadableString } from '@xyne/spec';
// import { db } from '@/database/client';
// import type { ACLContext } from '@/database/acl/base-acl';
// import { logger } from '@/utils/logger';
// import { stripHtml } from '@/agents/xyne-ai/tools/helpers';
// import { vespaService } from '@/services/vespaSearch';
// import {
//   transformVespaResults,
//   type HitText,
//   type TransformedSearchResult,
// } from '@/services/vespaSearch/resultTransform';
// import { SubApp, VespaDocType, type VespaSearchHit } from '@/vespa/src/types';
//
// export type CandidateKind = 'thread' | 'ticket' | 'canvas' | 'call';
//
// /** Something already in the workspace that the draft might be about. */
// export interface Candidate {
//   /** Stable across requests: `<kind>:<id>`. */
//   id: string;
//   kind: CandidateKind;
//   /** The search result the client opens, exactly as cmd+K would. */
//   result: TransformedSearchResult;
//   /**
//    * Text Jev reads to decide how the candidate relates to the draft: plain, or, when it holds
//    * sealed values, the parts it is made of, put together inside a compose (relatedContext).
//    */
//   text: string | SealedCandidateText;
// }
//
// /** One line of a candidate's text: plain parts and sealed values (HTML stripped in the compose). */
// export type CandidateLine = (string | { sealed: UnreadableString })[];
//
// /**
//  * A candidate's text that holds sealed values: a chat thread's first messages, or, when none
//  * of them has text (or it is not a thread), the search hit's lines.
//  */
// export interface SealedCandidateText {
//   messages?: UnreadableString[];
//   lines: CandidateLine[];
// }
//
// export interface RetrievalContext {
//   /** Who is typing. Searches run as them. */
//   auth: ACLContext;
//   /** The thread being replied in — never suggested back to itself. */
//   conversationId?: string;
// }
//
// export interface RetrievalLimits {
//   /** Message hits to fetch before collapsing them into threads. */
//   messageHits: number;
//   /** Candidates kept per kind. */
//   perKind: number;
// }
//
// /** Enough of each candidate for Jev to judge it, not so much that a long thread dominates. */
//
// export const MAX_CANDIDATE_CHARS = 900;
// /** Opening message plus the first replies — where an answer usually is. */
// const THREAD_MESSAGES = 8;
// /**
//  * The search's transcript filter also matches chat and ticket attachments, so a file
//  * search asks for this many times the page and keeps only its own sub-app.
//  */
// const FILE_PAGE_FACTOR = 3;
// /**
//  * The person's own messages from this long ago or less are left out: what they just
//  * posted is not related context for what they write next.
//  */
// const OWN_RECENT_MS = 30 * 60 * 1000;
// /**
//  * Threads whose text is read at once. Each is its own query, so a long thread can't
//  * crowd out the rest, and a lookup holds no more of the connection pool than this.
//  */
// const THREAD_QUERY_CONCURRENCY = 4;
//
// /**
//  * One search per kind. A single list across schemas does not work: message scores
//  * run higher than ticket and transcript scores, so chat hits push every other kind
//  * off the end. Calls are found through their transcripts — a call without one has
//  * nothing to relate a draft to, and the transcript result is what opens the call.
//  */
// const SEARCHES: Array<{
//   kind: CandidateKind;
//   apps: string[];
//   filters: Record<string, unknown>;
//   /** The file sub-app a hit must be; see FILE_PAGE_FACTOR. */
//   subApp?: SubApp;
// }> = [
//   {
//     kind: 'thread',
//     apps: ['chat'],
//     filters: { slack: { excludeBotMessages: true, docType: [VespaDocType.MESSAGE] } },
//   },
//   { kind: 'ticket', apps: ['ticket'], filters: { ticket: { docType: [VespaDocType.TICKET] } } },
//   // Files use the `default` summary: `lean` leaves out the chunks, and without the
//   // matched chunk a canvas or a call reaches Jev as a bare title.
//   {
//     kind: 'canvas',
//     apps: ['file'],
//     filters: {
//       file: { docType: [VespaDocType.FILE], subApp: [SubApp.CANVAS] },
//       presentationSummary: 'default',
//     },
//     subApp: SubApp.CANVAS,
//   },
//   {
//     kind: 'call',
//     apps: ['file'],
//     filters: {
//       file: { docType: [VespaDocType.FILE], subApp: [SubApp.TRANSCRIPT] },
//       presentationSummary: 'default',
//     },
//     subApp: SubApp.TRANSCRIPT,
//   },
// ];
//
// const plain = (value: string | undefined): string =>
//   stripHtml((value ?? '').replace(/<\/?hi>/gi, ''));
//
// /** A hit's text as a line part: plain text cleaned here, a sealed value cleaned in the compose. */
// const part = (value: HitText | undefined): CandidateLine[number] =>
//   value instanceof UnreadableString ? { sealed: value } : plain(value);
//
// const clip = (value: string): string =>
//   value.length > MAX_CANDIDATE_CHARS ? `${value.slice(0, MAX_CANDIDATE_CHARS)}…` : value;
//
// /** An error for the logs, with the draft taken out of its message wherever it appears. */
// function describeError(error: unknown, draft: string): { name: string; message: string } {
//   if (!(error instanceof Error)) return { name: 'unknown', message: '' };
//   const message = draft ? error.message.split(draft).join('[draft]') : error.message;
//   return { name: error.name, message: message.slice(0, 300) };
// }
//
// /**
//  * Searches as the person typing — the same permission-gated query cmd+K runs, and
//  * like cmd+K it trusts that filter's answer. The draft is marked private so it stays
//  * out of search logs and analytics, and searched as plain text: a draft's "today" is
//  * a word in a sentence, not a time filter. Null when the search fails or `signal`
//  * says the caller has gone — the search in flight still finishes, but nothing after it
//  * runs.
//  *
//  * TODO: re-check results against the app's own read rules, here and in cmd+K
//  * together. The search's permission fields are copies and differ from those rules:
//  * - a call transcript matches for everyone in the call's channel, while a recording
//  *   opens only for the people it is shared with;
//  * - public-channel messages match for guests, who see only the channels granted to them;
//  * - the copies trail changes, so someone removed from a private channel, or a deleted
//  *   ticket, still matches until the index catches up.
//  */
// async function search(
//   draft: string,
//   ctx: RetrievalContext,
//   kind: (typeof SEARCHES)[number],
//   limit: number,
//   signal: AbortSignal | undefined
// ): Promise<TransformedSearchResult[] | null> {
//   const started = Date.now();
//   let stage: 'vespa' | 'transform' = 'vespa';
//   try {
//     const response = await vespaService.searchService.searchVespa(
//       draft,
//       ctx.auth.userId,
//       kind.apps,
//       {
//         offset: 0,
//         limit: kind.subApp ? limit * FILE_PAGE_FACTOR : limit,
//         groupBy: '',
//         slack: {},
//         ticket: {},
//         file: {},
//         mail: {},
//         call: {},
//         workspaceId: ctx.auth.workspaceId,
//         privateQuery: true,
//         literalQuery: true,
//         ...kind.filters,
//       }
//     );
//     const vespaMs = Date.now() - started;
//     if (signal?.aborted) return null;
//     const raw = ((response.root.children ?? []) as VespaSearchHit[])
//       .filter(
//         (hit) => !kind.subApp || ('subApp' in hit.fields && hit.fields.subApp === kind.subApp)
//       )
//       .slice(0, limit);
//     // Message hits become one per thread before they are enriched, which costs
//     // database lookups: most of a page is replies to a few threads.
//     const hits = kind.kind === 'thread' ? firstHitPerThread(raw, ctx) : raw;
//     stage = 'transform';
//     const results = await transformVespaResults(hits, db, false, true);
//     logger.info('[RelatedContext] vespa search', {
//       kind: kind.kind,
//       vespaMs,
//       totalMs: Date.now() - started,
//       hits: hits.length,
//     });
//     return results;
//   } catch (error) {
//     logger.error('[RelatedContext] vespa search failed', {
//       kind: kind.kind,
//       stage,
//       ms: Date.now() - started,
//       error: describeError(error, draft),
//     });
//     return null;
//   }
// }
//
// /**
//  * One message hit per thread — the best-scoring, where a click lands — read from the
//  * search's own fields, before anything is enriched. Left out: the thread being
//  * replied in, and the person's own messages from the last OWN_RECENT_MS (what they
//  * just posted is not related context for what they write next).
//  */
// function firstHitPerThread(hits: VespaSearchHit[], ctx: RetrievalContext): VespaSearchHit[] {
//   const seen = new Set<string>();
//   return hits.filter((hit) => {
//     const { fields } = hit;
//     const threadId = 'threadId' in fields ? fields.threadId : undefined;
//     if (!threadId || threadId === ctx.conversationId || seen.has(threadId)) return false;
//     const recentlyOwn =
//       'userId' in fields &&
//       fields.userId === ctx.auth.userId &&
//       'createdAtTimestamp' in fields &&
//       Date.now() - fields.createdAtTimestamp < OWN_RECENT_MS;
//     if (recentlyOwn) return false;
//     seen.add(threadId);
//     return true;
//   });
// }
//
// /** Each thread hit keyed by its thread, in the order the search ranked them. */
// function toThreads(hits: TransformedSearchResult[]): Array<[string, TransformedSearchResult]> {
//   return hits.flatMap((hit): Array<[string, TransformedSearchResult]> => {
//     const conversationId = hit.searchContext?.conversationId;
//     return conversationId ? [[conversationId, hit]] : [];
//   });
// }
//
// /**
//  * Drops threads that are a ticket's own discussion when that ticket is already a
//  * candidate — the ticket stands for both, and showing the pair reads as a duplicate.
//  * A ticket hit carries its discussion's id, so no lookup is needed.
//  */
// function withoutTicketThreads(
//   threads: Array<[string, TransformedSearchResult]>,
//   tickets: TransformedSearchResult[]
// ): Array<[string, TransformedSearchResult]> {
//   const ticketThreads = new Set(
//     tickets.flatMap((ticket) => ticket.searchContext?.conversationId ?? [])
//   );
//   return threads.filter(([conversationId]) => !ticketThreads.has(conversationId));
// }
//
// /**
//  * The thread as Jev should read it: the opening message and its first replies.
//  * Whether a thread holds the answer or only the same question is decided by the
//  * replies, which the matching hit alone does not show. Messages visible only to
//  * someone else, and deleted ones, are left out.
//  */
// async function threadTexts(conversationIds: string[]): Promise<Map<string, UnreadableString[]>> {
//   const texts = new Map<string, UnreadableString[]>();
//   const readThread = async (conversationId: string): Promise<void> => {
//     // The thread came from the person's own search; a reply meant for someone else
//     // still stays out.
//     const messages = await db.message.findMany({
//       where: { conversationId, isDeleted: false, visibleTo: null },
//       orderBy: { createdAt: 'asc' },
//       take: THREAD_MESSAGES,
//       select: { content: true },
//     });
//     // The content is sealed: stripping, dropping empty ones and labelling happen in the
//     // question's compose (quotedCandidateQuestion).
//     if (messages.length > 0) texts.set(conversationId, messages.map((m) => m.content));
//   };
//   for (let i = 0; i < conversationIds.length; i += THREAD_QUERY_CONCURRENCY) {
//     await Promise.all(conversationIds.slice(i, i + THREAD_QUERY_CONCURRENCY).map(readThread));
//   }
//   return texts;
// }
//
// function describeLines(kind: CandidateKind, result: TransformedSearchResult): CandidateLine[] {
//   switch (kind) {
//     case 'ticket': {
//       const status = result.searchContext?.stageName ?? result.searchContext?.ticketStatus;
//       return [['Ticket: ', part(result.title)], status ? [`Status: ${status}`] : [], [part(result.context)]];
//     }
//     case 'canvas':
//       return [['Document: ', part(result.title)], [part(result.context)]];
//     case 'call':
//       return [['Call: ', part(result.title)], [part(result.subtitle)], [part(result.context)]];
//     default:
//       return [[part(result.context)]];
//   }
// }
//
// /** A hit as Jev reads it: plain text when it holds no sealed value, else its lines. */
// function describe(kind: CandidateKind, result: TransformedSearchResult): string | SealedCandidateText {
//   const lines = describeLines(kind, result);
//   if (lines.some((line) => line.some((item) => typeof item !== 'string'))) return { lines };
//   return clip(
//     lines
//       .map((line) => line.join(''))
//       .filter(Boolean)
//       .join('\n')
//   );
// }
//
// /**
//  * Candidates for `draft`, best first within each kind; null when every search failed.
//  * The thread being replied in is never among them, nor the ticket or call it belongs
//  * to. Once `signal` says the caller has gone, the rest is skipped. Never throws.
//  */
// export async function retrieveCandidates(
//   draft: string,
//   ctx: RetrievalContext,
//   limits: RetrievalLimits,
//   signal?: AbortSignal
// ): Promise<Candidate[] | null> {
//   const found = new Map(
//     await Promise.all(
//       SEARCHES.map(
//         async (kind) =>
//           [
//             kind.kind,
//             await search(
//               draft,
//               ctx,
//               kind,
//               kind.kind === 'thread' ? limits.messageHits : limits.perKind,
//               signal
//             ),
//           ] as const
//       )
//     )
//   );
//   // Every search failing is a failed lookup, not an empty one; one failing just leaves
//   // its kind out.
//   if ([...found.values()].every((results) => results === null)) return null;
//   if (signal?.aborted) return [];
//   // The item being replied in is not related context to itself.
//   const hitsOf = (kind: CandidateKind): TransformedSearchResult[] =>
//     (found.get(kind) ?? []).filter(
//       (result) => !ctx.conversationId || result.searchContext?.conversationId !== ctx.conversationId
//     );
//   const threads = withoutTicketThreads(toThreads(hitsOf('thread')), hitsOf('ticket')).slice(
//     0,
//     limits.perKind
//   );
//   let texts = new Map<string, UnreadableString[]>();
//   try {
//     texts = await threadTexts(threads.map(([conversationId]) => conversationId));
//   } catch (error) {
//     logger.error('[RelatedContext] thread fetch failed', { error: describeError(error, draft) });
//   }
//
//   const candidates: Candidate[] = threads.map(([conversationId, result]) => {
//     const messages = texts.get(conversationId);
//     const hit = describe('thread', result);
//     return {
//       id: `thread:${conversationId}`,
//       kind: 'thread',
//       result,
//       // The hit's own text stands in when none of the messages has text (in the compose).
//       text: messages ? { messages, lines: typeof hit === 'string' ? [[hit]] : hit.lines } : hit,
//     };
//   });
//
//   for (const kind of ['ticket', 'canvas', 'call'] as const) {
//     for (const result of hitsOf(kind)) {
//       candidates.push({
//         id: `${kind}:${result.id}`,
//         kind,
//         result,
//         text: describe(kind, result),
//       });
//     }
//   }
//   return candidates;
// }
