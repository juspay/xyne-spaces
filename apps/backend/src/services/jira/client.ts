import { logger } from '@/utils/logger';
import { ChannelScopeType } from '@xyne/shared';
import { type AdfMediaRef, type AdfMention, type CustomFieldSummary, type JiraCustomFieldKind } from '@xyne/transform';
import { ingest, readSourceOk, splitBySize, storeSourceFile, type SourceRequest } from '@/services/migrationGateway';
import type { IngestRecord } from '@/services/encryption';

const escapeJqlString = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export const buildProjectJql = (projectKey: string, dateFrom?: string, issueKeys?: string[]): string => {
  const clauses = [`project = "${escapeJqlString(projectKey)}"`];

  if (dateFrom) {
    clauses.push(`created >= "${dateFrom}"`);
  }

  if (issueKeys && issueKeys.length > 0) {
    const escapedIssueKeys = issueKeys.map(key => `"${key.replace(/"/g, '\\"')}"`);
    clauses.push(`issuekey IN (${escapedIssueKeys.join(', ')})`);
  }

  return `${clauses.join(' AND ')} ORDER BY created ASC`;
};

/** What a custom field of an issue is, as `jiraIssues` summarized it next to the plaintext. */
export type JiraCustomFieldFacts = {
  kind: JiraCustomFieldKind;
  summary: CustomFieldSummary;
  /** `readable` fields: the importer's meaningful values and the preview's rendering. */
  meaningful?: string[];
  preview?: string;
  /** `text` fields: the value's textHash, and the value itself when it is only a number or a boolean. */
  textHash?: string | null;
  scalar?: string | null;
};

/**
 * A Jira issue as read through `jiraIssues`: `fields` is the readable view of the issue in
 * Jira's own shape (status, priority, type, people, labels, dates, parent, links, attachments
 * without their names, readable custom fields); `values` holds its texts (`jiraIssueValue`
 * names) as their columns store them: ciphertext through the gateway, never read here.
 */
export interface JiraIssueRecord {
  id: string;
  key: string;
  fields: Record<string, any>;
  description: { present: boolean; mentions: AdfMention[]; mediaRefs: AdfMediaRef[] };
  customFields: Record<string, JiraCustomFieldFacts>;
  values: Record<string, string>;
}

/** A Jira comment as read through `jiraComments`; `values.bodyAdf` is its body (ciphertext through the gateway). */
export interface JiraCommentRecord {
  id: string;
  created?: string;
  updated?: string;
  author?: {
    accountId?: string;
    displayName?: string;
    emailAddress?: string;
  };
  mentions: AdfMention[];
  mediaRefs: AdfMediaRef[];
  /** The issue attachments whose file name the comment's text contains. */
  namesAttachmentIds: string[];
  values: Record<string, string>;
}

/** Whose workspace an issue read is for (its values come back under that workspace's key), and which custom fields to read. */
export type JiraReadOptions = {
  workspaceId: string;
  customFields?: Record<string, JiraCustomFieldKind>;
};

interface JiraSearchAnswer {
  issues?: unknown[];
  nextPageToken?: string;
  isLast?: boolean;
  maxResults?: number;
  total?: number;
}

interface JiraAgileIssueAnswer {
  startAt?: number;
  maxResults?: number;
  total?: number;
  issues?: unknown[];
}

interface JiraCommentAnswer {
  startAt?: number;
  maxResults?: number;
  total?: number;
  comments?: unknown[];
}

const nonNull = <T,>(value: T | null | undefined): value is T => value !== null && value !== undefined;
const optionalString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

function toIssueRecord({ facts, values }: IngestRecord): JiraIssueRecord {
  const f = facts as Record<string, any>;
  return {
    id: f.id,
    key: f.key,
    fields: f.fields ?? {},
    description: {
      present: Boolean(f.description?.present),
      mentions: (f.description?.mentions ?? []).map((m: any) => ({ id: m.id ?? undefined, text: m.text ?? undefined, displayName: m.displayName ?? undefined })),
      mediaRefs: f.description?.mediaRefs ?? [],
    },
    customFields: f.customFields ?? {},
    values,
  };
}

function toCommentRecord({ facts, values }: IngestRecord): JiraCommentRecord {
  const f = facts as Record<string, any>;
  return {
    id: f.id,
    created: optionalString(f.created),
    updated: optionalString(f.updated),
    author: f.author ?? undefined,
    mentions: (f.mentions ?? []).map((m: any) => ({ id: m.id ?? undefined, text: m.text ?? undefined, displayName: m.displayName ?? undefined })),
    mediaRefs: f.mediaRefs ?? [],
    namesAttachmentIds: Array.isArray(f.namesAttachmentIds) ? f.namesAttachmentIds.filter(nonNull) : [],
    values,
  };
}

type JiraProjectStatusesResponse = Array<{
  statuses?: Array<{
    name?: string;
  }>;
}>;

type JiraAgileBoardsResponse = {
  values?: Array<{
    id?: number;
    name?: string;
    type?: string;
  }>;
};

type JiraAgileBoardConfigurationResponse = {
  columnConfig?: {
    columns?: Array<{
      name?: string;
      statuses?: Array<{
        name?: string;
      }>;
    }>;
  };
};

export interface JiraFieldRecord {
  id: string;
  name: string;
  schema?: {
    type?: string;
    items?: string;
    custom?: string;
  };
}

const JIRA_LIGHTWEIGHT_INDEX_FIELDS = [
  'summary',
  'status',
  'reporter',
  'creator',
  'assignee',
  'labels',
  'issuetype',
  'parent',
] as const;

/** An attachment as an issue's readable view has it: no file name (that is `jiraIssueValue.attachmentFilename`). */
export interface JiraAttachmentRecord {
  id: string;
  mimeType?: string;
  size?: number;
  created?: string;
  content?: string;
  author?: {
    accountId?: string;
    displayName?: string;
    emailAddress?: string;
  };
}

export class JiraMigrationClient {
  /**
   * One Jira API call (`path` on JUSPAY_JIRA_BASEURL), with the migration bot's credentials:
   * through the egress proxy when the migration gateway is on, where they are the encryption
   * service's. Retried on 429/5xx; the answer's text fields are ciphertext through the gateway.
   */
  async fetchJiraJson<T>(request: SourceRequest, logPrefix = '[jira-migration][jira-api]'): Promise<T> {
    const answer = await readSourceOk('jira', request, request.path.split('?')[0], logPrefix);
    return answer.body as T;
  }

  private async ingestIssues(issues: unknown[], options: JiraReadOptions): Promise<JiraIssueRecord[]> {
    if (issues.length === 0) return [];
    const context = { customFields: options.customFields ?? {} };
    const results = await ingest(
      options.workspaceId,
      splitBySize(issues).map(run => ({ parser: 'jiraIssues' as const, input: { issues: run }, context })),
    );
    return results.flat().map(toIssueRecord);
  }

  async fetchIssuesPage(
    projectKey: string,
    requestPageToken: string | undefined,
    maxResults: number = 100,
    dateFrom: string | undefined,
    fields: string[] = ['*all'],
    options: JiraReadOptions,
  ) {
    const answer = await this.fetchJiraJson<JiraSearchAnswer>({
      path: '/rest/api/3/search/jql',
      method: 'POST',
      body: {
        jql: buildProjectJql(projectKey, dateFrom),
        maxResults,
        fields,
        ...(requestPageToken ? { nextPageToken: requestPageToken } : {}),
      },
    });
    const result = { ...answer, issues: await this.ingestIssues(answer.issues ?? [], options) };

    logger.info('[JiraMigrationImport] Jira search page fetched', {
      projectKey,
      maxResults,
      nextPageTokenPresent: Boolean(requestPageToken),
      returnedIssueCount: result.issues.length,
      total: result.total,
      isLast: result.isLast,
      responseNextPageTokenPresent: Boolean(result.nextPageToken),
      sampleIssueKeys: result.issues.slice(0, 5).map(issue => issue.key),
    });

    return {
      total: typeof result.total === 'number' ? result.total : result.issues.length,
      issues: result.issues,
      nextPageToken: result.nextPageToken || null,
      hasNextPage: result.isLast !== true && Boolean(result.nextPageToken),
      pageSize: maxResults,
      requestPageToken: requestPageToken || null,
    };
  }

  async fetchIssuesByKeys(
    projectKey: string,
    issueKeys: string[],
    dateFrom: string | undefined,
    fields: string[] = ['*all'],
    options: JiraReadOptions,
  ): Promise<JiraIssueRecord[]> {
    const uniqueIssueKeys = [...new Set(issueKeys.map(key => key.trim().toUpperCase()).filter(Boolean))];
    if (uniqueIssueKeys.length === 0) {
      return [];
    }
    const issueChunks: JiraIssueRecord[] = [];
    const chunkSize = 100;

    for (let index = 0; index < uniqueIssueKeys.length; index += chunkSize) {
      const issueKeyChunk = uniqueIssueKeys.slice(index, index + chunkSize);
      const answer = await this.fetchJiraJson<JiraSearchAnswer>({
        path: '/rest/api/3/search/jql',
        method: 'POST',
        body: {
          jql: buildProjectJql(projectKey, dateFrom, issueKeyChunk),
          maxResults: Math.min(issueKeyChunk.length, chunkSize),
          fields,
        },
      });
      issueChunks.push(...(await this.ingestIssues(answer.issues ?? [], options)));
    }

    logger.info('[JiraMigrationImport] Jira search page fetched for selected issue keys', {
      projectKey,
      requestedIssueKeyCount: uniqueIssueKeys.length,
      returnedIssueCount: issueChunks.length,
      sampleIssueKeys: issueChunks.slice(0, 10).map(issue => issue.key),
    });

    return issueChunks;
  }

  async fetchBoardIssuesPage(
    boardId: number,
    startAt: number = 0,
    maxResults: number = 100,
    dateFrom: string | undefined,
    fields: string[] = ['*all'],
    options: JiraReadOptions,
  ) {
    const params = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults),
      fields: fields.join(','),
    });
    if (dateFrom) {
      params.set('jql', `created >= "${dateFrom}"`);
    }

    const answer = await this.fetchJiraJson<JiraAgileIssueAnswer>({ path: `/rest/agile/1.0/board/${boardId}/issue?${params.toString()}` });
    const result = { ...answer, issues: await this.ingestIssues(answer.issues ?? [], options) };

    const returnedCount = result.issues.length;

    logger.info('[JiraMigrationImport] Jira board issues page fetched', {
      boardId,
      startAt,
      maxResults,
      returnedIssueCount: returnedCount,
      total: result.total,
      sampleIssueKeys: (result.issues || []).slice(0, 5).map(issue => issue.key),
    });

    return {
      total: typeof result.total === 'number' ? result.total : returnedCount,
      issues: result.issues,
      nextStartAt: startAt + returnedCount,
      hasNextPage: startAt + returnedCount < (result.total ?? 0),
      pageSize: maxResults,
    };
  }

  async fetchIssuesMetadataPage(
    projectKey: string,
    requestPageToken: string | undefined,
    maxResults: number = 100,
    dateFrom: string | undefined,
    fields: string[] = [...JIRA_LIGHTWEIGHT_INDEX_FIELDS],
    options: JiraReadOptions,
  ) {
    const answer = await this.fetchJiraJson<JiraSearchAnswer>({
      path: '/rest/api/3/search/jql',
      method: 'POST',
      body: {
        jql: buildProjectJql(projectKey, dateFrom),
        maxResults,
        fields,
        ...(requestPageToken ? { nextPageToken: requestPageToken } : {}),
      },
    });
    const result = { ...answer, issues: await this.ingestIssues(answer.issues ?? [], options) };

    return {
      total: typeof result.total === 'number' ? result.total : result.issues.length,
      issues: result.issues,
      nextPageToken: result.nextPageToken || null,
      hasNextPage: result.isLast !== true && Boolean(result.nextPageToken),
      pageSize: maxResults,
      requestPageToken: requestPageToken || null,
    };
  }

  async fetchFieldDefinitions(): Promise<JiraFieldRecord[]> {
    return this.fetchJiraJson<JiraFieldRecord[]>({ path: '/rest/api/3/field' });
  }

  async fetchProjectStatusOrder(projectKey: string): Promise<string[]> {
    const result = await this.fetchJiraJson<JiraProjectStatusesResponse>({ path: `/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses` });
    const seen = new Set<string>();
    const ordered: string[] = [];

    for (const issueType of result || []) {
      for (const status of issueType.statuses || []) {
        const name = status.name?.trim();
        if (!name) continue;
        const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        ordered.push(normalized);
      }
    }

    logger.info('[JiraMigrationImport] Fetched Jira project status order', {
      projectKey,
      statusCount: ordered.length,
      sampleStatuses: ordered.slice(0, 10),
    });

    return ordered;
  }

  async fetchProjectBoardStatusOrder(projectKey: string): Promise<string[] | null> {
    // Preferred: use Jira Agile board configuration because it reflects the user's board column order.
    // If the project has 0 or >1 boards, return null and fall back to other heuristics.
    const boards = await this.fetchJiraJson<JiraAgileBoardsResponse>({
      path: `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=50`,
    });

    const projectBoards = (boards.values || []).filter(board => typeof board.id === 'number');
    if (projectBoards.length !== 1) {
      logger.info('[JiraMigrationImport] Jira project boards not uniquely resolved; skipping board-based status ordering', {
        projectKey,
        boardCount: projectBoards.length,
        boardIds: projectBoards.map(board => board.id).slice(0, 10),
      });
      return null;
    }

    const boardId = projectBoards[0].id as number;
    const configResponse = await this.fetchJiraJson<JiraAgileBoardConfigurationResponse>({ path: `/rest/agile/1.0/board/${boardId}/configuration` });

    const seen = new Set<string>();
    const ordered: string[] = [];

    for (const column of configResponse.columnConfig?.columns || []) {
      for (const status of column.statuses || []) {
        const name = status.name?.trim();
        if (!name) continue;
        const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        ordered.push(normalized);
      }
    }

    logger.info('[JiraMigrationImport] Fetched Jira board status order from Agile configuration', {
      projectKey,
      boardId,
      statusCount: ordered.length,
      sampleStatuses: ordered.slice(0, 10),
    });

    return ordered.length > 0 ? ordered : null;
  }

  async fetchBoardStatusOrderById(boardId: number): Promise<string[] | null> {
    const configResponse = await this.fetchJiraJson<JiraAgileBoardConfigurationResponse>({ path: `/rest/agile/1.0/board/${boardId}/configuration` });

    const seen = new Set<string>();
    const ordered: string[] = [];

    for (const column of configResponse.columnConfig?.columns || []) {
      for (const status of column.statuses || []) {
        const name = status.name?.trim();
        if (!name) continue;
        const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        ordered.push(normalized);
      }
    }

    logger.info('[JiraMigrationImport] Fetched Jira board status order by boardId', {
      boardId,
      statusCount: ordered.length,
      sampleStatuses: ordered.slice(0, 10),
    });

    return ordered.length > 0 ? ordered : null;
  }

  async fetchBoardColumnsAndStatusMap(boardId: number): Promise<{
    columns: string[];
    statusToColumn: Record<string, string>;
  }> {
    const configResponse = await this.fetchJiraJson<JiraAgileBoardConfigurationResponse>({ path: `/rest/agile/1.0/board/${boardId}/configuration` });

    const columns: string[] = [];
    const seenColumns = new Set<string>();
    const statusToColumn: Record<string, string> = {};

    for (const column of configResponse.columnConfig?.columns || []) {
      const columnName = column.name?.trim() || '';
      if (columnName) {
        const columnKey = columnName.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (columnKey && !seenColumns.has(columnKey)) {
          seenColumns.add(columnKey);
          columns.push(columnName);
        }
      }

      for (const status of column.statuses || []) {
        const statusName = status.name?.trim() || '';
        if (!statusName || !columnName) continue;
        const statusKey = statusName.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!statusKey) continue;
        // keep first mapping if duplicates
        if (!statusToColumn[statusKey]) {
          statusToColumn[statusKey] = columnName;
        }
      }
    }

    logger.info('[JiraMigrationImport] Fetched Jira board columns + status mapping', {
      boardId,
      columnCount: columns.length,
      mappedStatuses: Object.keys(statusToColumn).length,
      sampleColumns: columns.slice(0, 10),
    });

    return { columns, statusToColumn };
  }

  /**
   * Every comment of `issueKey`, in order. `attachmentFilenames` (the issue's attachment names by
   * id, as its values hold them) let each comment say which of them its text names.
   */
  async fetchAllComments(issueKey: string, options: JiraReadOptions & { attachmentFilenames?: Record<string, string> }): Promise<JiraCommentRecord[]> {
    const comments: JiraCommentRecord[] = [];
    let startAt = 0;
    const maxResults = 100;
    let total = 0;

    do {
      const answer = await this.fetchJiraJson<JiraCommentAnswer>({
        path: `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=${maxResults}`,
      });
      const page = answer.comments ?? [];
      total = answer.total ?? 0;
      const results = await ingest(
        options.workspaceId,
        splitBySize(page).map(run => ({
          parser: 'jiraComments' as const,
          input: { answer: { comments: run }, attachmentFilenames: options.attachmentFilenames ?? {} },
        })),
      );
      comments.push(...results.flat().map(toCommentRecord));
      startAt += page.length;
      if (page.length === 0) break;
    } while (comments.length < total);

    return comments;
  }

  /**
   * Downloads `attachment` and stores it (`storagePath`). Stored under a name made of its id: the
   * file's own name is a value the backend does not read through the gateway.
   */
  async downloadAttachment(attachment: JiraAttachmentRecord, issueKey: string) {
    if (!attachment.content) {
      throw new Error(`Jira attachment ${attachment.id} does not have a content URL`);
    }

    const uploaded = await storeSourceFile(
      { source: 'jira', url: attachment.content },
      {
        filename: `jira-attachment-${attachment.id}`,
        contentType: attachment.mimeType || 'application/octet-stream',
        metadata: {
          jiraIssueKey: issueKey,
          jiraAttachmentId: attachment.id,
          importedAt: new Date().toISOString(),
        },
        scopeType: ChannelScopeType.TICKET,
        scopeId: issueKey,
      },
      `attachment download for ${issueKey}/${attachment.id}`,
    );

    return {
      storagePath: uploaded.path,
      size: uploaded.size,
      mimeType: uploaded.contentType,
    };
  }
}
