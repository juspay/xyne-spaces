/**
 * Typed reads of Spaces tickets, projects and boards: the `/api/tickets/claw`,
 * `/api/projects/claw` and `/api/boards/claw` GET routes (contracts in
 * packages/spec/src/contract/api/{tickets,projects,boards}/claw). Each row is read
 * with the caller's ACL; related rows (people, board, project, tags, custom
 * fields) come joined. Dates arrive as ISO strings.
 */

import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { chunks, clawGet, queryString } from "./read.js";

// ── Tickets ──────────────────────────────────────────────────────────

export interface TicketPerson {
  id: string;
  name: string;
  email: string;
}

export interface TicketCustomField {
  fieldId: string;
  /** Null when the field's definition is gone or not visible. */
  fieldName: string | null;
  fieldType: string | null;
  /** The value as text; lists (MULTI_SELECT, USER ids) joined with ", ". */
  value: string;
}

/** A ticket with its people, board, project, tags, related tickets and custom fields joined. */
export interface SpacesTicket {
  id: string;
  xyneId: string;
  title: string;
  statusV2: string;
  priority: string;
  stageName: string;
  ticketType: string | null;
  eta: string | null;
  createdAt: string;
  updatedAt: string;
  firstRespondedAt: string | null;
  closedAt: string | null;
  channelId: string;
  conversationId: string;
  boardId: string;
  projectId: string;
  userGroupId: string | null;
  merchantId: string | null;
  aiCategory: string | null;
  aiSubCategory: string | null;
  isArchived: boolean;
  assignedTo: string | null;
  createdBy: string;
  updatedBy: string;
  closedBy: string | null;
  /** Null when unset or the caller cannot see the user. */
  assignedToUser: TicketPerson | null;
  createdByUser: TicketPerson | null;
  updatedByUser: TicketPerson | null;
  closedByUser: TicketPerson | null;
  board: { id: string; name: string } | null;
  project: { id: string; name: string } | null;
  tags: string[];
  /** referenceTicket, in order; `xyneId` null when the caller cannot see that ticket. */
  relatedTickets: Array<{ id: string; xyneId: string | null }>;
  customFields: TicketCustomField[];
  /** Only with `withDescription` (always on getSpacesTicket). */
  description?: string;
}

/**
 * GET /api/tickets/claw. Every filter given must match; a list matches any of its values
 * (values must not contain commas). People filters take user ids or emails.
 */
export interface ListTicketsParams {
  /** Title or xyneId, case-insensitive substring. */
  search?: string | undefined;
  statuses?: readonly string[] | undefined;
  priorities?: readonly string[] | undefined;
  boardIds?: readonly string[] | undefined;
  projectIds?: readonly string[] | undefined;
  stageNames?: readonly string[] | undefined;
  channelIds?: readonly string[] | undefined;
  merchantIds?: readonly string[] | undefined;
  /** Ignored when `merchantIds` is given. */
  hasMerchantId?: boolean | undefined;
  tags?: readonly string[] | undefined;
  userGroupIds?: readonly string[] | undefined;
  ticketTypes?: readonly string[] | undefined;
  aiCategories?: readonly string[] | undefined;
  assignedTo?: readonly string[] | undefined;
  createdBy?: readonly string[] | undefined;
  /** Assigned to OR created by any of them. */
  assignedOrCreatedBy?: readonly string[] | undefined;
  prReviewers?: readonly string[] | undefined;
  qaAssigned?: readonly string[] | undefined;
  /** Omitted: archived and live tickets alike. */
  archived?: boolean | undefined;
  /** ISO 8601; createdAt >= createdAfter, < createdBefore; eta >= dueAfter, <= dueBefore. */
  createdAfter?: string | undefined;
  createdBefore?: string | undefined;
  dueAfter?: string | undefined;
  dueBefore?: string | undefined;
  /** Default updatedAt, desc. */
  orderBy?: "updatedAt" | "createdAt" | undefined;
  order?: "asc" | "desc" | undefined;
  withDescription?: boolean | undefined;
  /** 1-500, default 100. */
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ListTicketsResult {
  tickets: SpacesTicket[];
  /** Emails given in a people filter that matched no user. */
  unresolved: string[];
}

export async function listSpacesTickets(params: ListTicketsParams, auth?: SpacesAuthContext): Promise<ListTicketsResult> {
  return (await clawGet(`/api/tickets/claw${queryString({ ...params })}`, auth)) as ListTicketsResult;
}

/** One ticket by its id or its xyneId, with its description; null when not found or not visible. */
export async function getSpacesTicket(
  ticketIdOrXyneId: string,
  auth?: SpacesAuthContext,
): Promise<(SpacesTicket & { description: string }) | null> {
  const path = `/api/tickets/claw/${encodeURIComponent(ticketIdOrXyneId)}`;
  return (await clawGet<{ ticket: (SpacesTicket & { description: string }) | null }>(path, auth)).ticket;
}

/** Where a ticket lives, without its description. */
export interface SpacesTicketRef {
  id: string;
  xyneId: string;
  title: string;
  channelId: string;
  conversationId: string;
  boardId: string;
  projectId: string;
}

/** Values per refs call (the route takes at most 100 per list). */
const REFS_CHUNK = 100;

/**
 * Tickets matching ANY of the ids, xyneIds or conversation ids (no description). Longer lists
 * are sent in several calls; the answer is de-duplicated by id.
 */
export async function resolveSpacesTicketRefs(
  refs: { ids?: readonly string[] | undefined; xyneIds?: readonly string[] | undefined; conversationIds?: readonly string[] | undefined },
  auth?: SpacesAuthContext,
): Promise<SpacesTicketRef[]> {
  const calls: Array<Record<string, string[]>> = [];
  for (const key of ["ids", "xyneIds", "conversationIds"] as const) {
    for (const part of chunks(refs[key] ?? [], REFS_CHUNK)) calls.push({ [key]: part });
  }
  const pages = await Promise.all(
    calls.map(
      async (call) =>
        ((await clawGet(`/api/tickets/claw/refs${queryString(call)}`, auth)) as { tickets: SpacesTicketRef[] }).tickets,
    ),
  );
  const byId = new Map<string, SpacesTicketRef>();
  for (const ticket of pages.flat()) byId.set(ticket.id, ticket);
  return [...byId.values()];
}

// ── Projects ─────────────────────────────────────────────────────────

export interface SpacesProject {
  id: string;
  name: string;
  code: string;
  description: string | null;
  createdAt: string;
  updatedAt: string | null;
}

/** GET /api/projects/claw: `search` matches the name or the code, case-insensitive; newest first. */
export async function listSpacesProjects(
  params: {
    search?: string | undefined;
    /** Default updatedAt. */
    orderBy?: "updatedAt" | "createdAt" | undefined;
    /** 1-200, default 100. */
    limit?: number | undefined;
    offset?: number | undefined;
  },
  auth?: SpacesAuthContext,
): Promise<SpacesProject[]> {
  return ((await clawGet(`/api/projects/claw${queryString({ ...params })}`, auth)) as { projects: SpacesProject[] })
    .projects;
}

export interface SpacesProjectMembers {
  /** Channels of the project the caller can see. */
  channelCount: number;
  members: TicketPerson[];
  /** More than 500 people. */
  truncated: boolean;
}

/** The people in a project's channels, by name (at most 500). */
export async function listSpacesProjectMembers(projectId: string, auth?: SpacesAuthContext): Promise<SpacesProjectMembers> {
  return clawGet<SpacesProjectMembers>(`/api/projects/claw/${encodeURIComponent(projectId)}/members`, auth);
}

// ── Boards ───────────────────────────────────────────────────────────

export interface SpacesBoard {
  id: string;
  name: string;
  description: string | null;
  projectId: string;
  /** Null when the caller cannot see the project. */
  projectName: string | null;
  createdAt: string;
  updatedAt: string | null;
}

/** GET /api/boards/claw: `search` matches the name, case-insensitive; most recently updated first. */
export async function listSpacesBoards(
  params: {
    search?: string | undefined;
    projectId?: string | undefined;
    /** 1-200, default 100. */
    limit?: number | undefined;
    offset?: number | undefined;
  },
  auth?: SpacesAuthContext,
): Promise<SpacesBoard[]> {
  return ((await clawGet(`/api/boards/claw${queryString({ ...params })}`, auth)) as { boards: SpacesBoard[] }).boards;
}
