import { apiInstance } from '../services/clients/apiClient';

// Served by the backend at /api/notion-migration/*.
const BASE = '/notion-migration';

export type NotionImportStatus =
  | 'collecting'
  | 'awaiting_review'
  | 'ingesting'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** The importer's access choice for one top-level Notion page (and everything under it). */
export type NotionSectionChoice = 'public' | 'private-owner' | 'private-me' | 'skip';

/**
 * Where the user puts a page they created in Notion (OAuth import): a channel (its root, one of its folders, or a new
 * folder) or Canvases (channelId null). Access stays as in Notion either way; this only decides where it's listed.
 */
export interface NotionPlacement {
  channelId: string | null;
  folderId?: string | null;
  newFolder?: string;
}

/** One page or database in an OAuth import — a row in Organise. */
export interface NotionPageItem {
  key: string;
  title: string;
  kind: 'page' | 'database';
  parentKey: string | null;
  depth: number;
  /** The user created it in Notion, so they choose where it goes. */
  canPlace: boolean;
  /** Its Notion creator in Spaces, when that's someone else. */
  owner?: string;
  /** Its Notion creator's name, when they have no Spaces account. */
  notionOwner?: string;
  /** Already in Spaces: where it is now. */
  current?: {
    channelId: string | null;
    channelName?: string;
    folderId: string | null;
    folderName?: string;
    placedBy?: string;
  };
}

export interface NotionFolder {
  id: string;
  name: string;
}

export interface NotionChannel {
  id: string;
  name: string;
  members: number;
}

export interface NotionSection {
  key: string;
  title: string;
  pages: number;
  databases: number;
  notionOwner?: { name: string; email?: string };
  spacesOwner?: { id: string; name: string; email: string };
}

export interface NotionImportJob {
  id: string;
  /** token = token import (a pasted Notion integration token); oauth = OAuth import (Connect Notion, the user's own pages) */
  kind: 'token' | 'oauth';
  userId: string;
  status: NotionImportStatus;
  channel?: string;
  notionWorkspace?: string;
  log: string[];
  sections?: NotionSection[];
  /** OAuth import waiting in Organise: every page, parents before their children. */
  pages?: NotionPageItem[];
  summary?: {
    created: number;
    updated: number;
    joined: number;
    skipped: number;
    folders: number;
    attachments: number;
    comments: number;
    /** Canvases this person lost access to because they can no longer see the page in Notion. */
    accessRemoved: string[];
    warnings: string[];
    /** What Notion didn't give us. `kept`: the canvas already existed and was left as it was. Absent on older imports. */
    failed?: Array<{
      what: 'page' | 'database' | 'file' | 'comments' | 'users';
      title: string;
      reason: string;
      kept?: boolean;
    }>;
    unresolvedUsers: Array<{ name: string; email?: string }>;
    canvases: Array<{
      title: string;
      url: string;
      status: 'created' | 'updated' | 'joined';
      access: 'public' | 'private';
      ownerEmail?: string;
      /** Everyone who can open the canvas in Spaces right now. */
      sharedWith?: string[];
    }>;
  };
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export const notionMigrationApi = {
  /** Notion's consent + page-picker URL for the signed-in user; the caller navigates there. */
  connectUrl: async (): Promise<string> =>
    (await apiInstance.get<{ url: string }>(`${BASE}/connect?format=json`)).data.url,

  /** Start an import from the merchant's Notion integration token. */
  startWithToken: async (token: string): Promise<NotionImportJob> =>
    (await apiInstance.post<NotionImportJob>(`${BASE}/token-import`, { token })).data,

  listMine: async (): Promise<{ jobs: NotionImportJob[] }> =>
    (await apiInstance.get<{ jobs: NotionImportJob[] }>(`${BASE}/mine`)).data,

  approve: async (
    jobId: string,
    input: { channel?: string | undefined; sections: Record<string, NotionSectionChoice> },
  ): Promise<NotionImportJob> =>
    (await apiInstance.post<NotionImportJob>(`${BASE}/jobs/${jobId}/approve`, input)).data,

  /** Channels the signed-in user can put their Notion pages into. */
  /** Discard an import that's waiting for review or Organise (nothing was created yet). */
  cancel: async (jobId: string): Promise<NotionImportJob> =>
    (await apiInstance.post<NotionImportJob>(`${BASE}/jobs/${jobId}/cancel`)).data,

  listChannels: async (): Promise<NotionChannel[]> =>
    (await apiInstance.get<{ channels: NotionChannel[] }>(`${BASE}/channels`)).data.channels,

  /** Folders in one of the user's channels. */
  listFolders: async (channelId: string): Promise<NotionFolder[]> =>
    (
      await apiInstance.get<{ folders: NotionFolder[] }>(
        `${BASE}/channels/${encodeURIComponent(channelId)}/folders`,
      )
    ).data.folders,

  /** OAuth import: start it with where each of the user's own pages goes. */
  organise: async (
    jobId: string,
    placements: Record<string, NotionPlacement>,
  ): Promise<NotionImportJob> =>
    (await apiInstance.post<NotionImportJob>(`${BASE}/jobs/${jobId}/approve`, { placements })).data,
};
