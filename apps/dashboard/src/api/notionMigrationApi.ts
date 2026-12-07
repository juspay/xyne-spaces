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
  /** Someone else's page (OAuth imports): the access the user gets on it. */
  access?: 'editor' | 'viewer';
  /** Its Notion creator isn't on Spaces, or couldn't be identified: the page won't be imported. */
  noOwner?: 'not_on_spaces' | 'unknown';
  /** A database: how many of its rows are written inside its canvas. */
  rows?: number;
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

export interface NotionImportJob {
  id: string;
  /**
   * combined = OAuth + the user's own personal access token (the only way in now). Older imports in
   * History may be token (PAT only), oauth (OAuth only) or integration (an integration token).
   */
  kind: 'token' | 'oauth' | 'combined' | 'integration';
  userId: string;
  status: NotionImportStatus;
  notionWorkspace?: string;
  log: string[];
  /** An import waiting in Organise: every page, parents before their children. */
  pages?: NotionPageItem[];
  summary?: {
    created: number;
    updated: number;
    joined: number;
    skipped: number;
    folders: number;
    attachments: number;
    comments: number;
    /** Everything read from Notion (pages + databases, database rows included). */
    pagesRead?: number;
    /** Of those, database rows written inside their database's canvas. */
    rowsInTables?: number;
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
      /** unchanged = already in Spaces, same Notion content (not rewritten). */
      status: 'created' | 'updated' | 'unchanged' | 'joined';
      /** An existing canvas this import moved to a new channel or folder. */
      moved?: boolean;
      /** Where it is now: "My Canvases" or "#channel › folder". */
      where?: string;
      /** A database: its rows, written inside this canvas. */
      rows?: number;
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
  /**
   * OAuth + personal access token: checks the token, then answers Notion's consent URL (the token
   * waits 10 minutes for the consent). `probe`: test-write pages to tell "can edit" from "can view".
   */
  combinedUrl: async (token: string, probe: boolean): Promise<string> =>
    (await apiInstance.post<{ url: string }>(`${BASE}/combined-import`, { token, probe })).data.url,

  listMine: async (): Promise<{ jobs: NotionImportJob[] }> =>
    (await apiInstance.get<{ jobs: NotionImportJob[] }>(`${BASE}/mine`)).data,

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

  /** Start the import (token or OAuth) with where each of the user's own pages goes. */
  organise: async (
    jobId: string,
    placements: Record<string, NotionPlacement>,
  ): Promise<NotionImportJob> =>
    (await apiInstance.post<NotionImportJob>(`${BASE}/jobs/${jobId}/approve`, { placements })).data,
};
