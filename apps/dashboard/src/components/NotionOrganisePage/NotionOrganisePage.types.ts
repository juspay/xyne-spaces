import type { NotionImportJob } from '../../api/notionMigrationApi';

export interface NotionOrganisePageProps {
  job: NotionImportJob;
  /** Back to the Notion page without importing (the import keeps waiting). */
  onClose: () => void;
  /** Called after Import starts, so the page refreshes the job. */
  onStarted: () => Promise<unknown>;
}

/** Where a page will be imported to: Canvases (no channel), or a channel and optionally a folder in it. */
export interface Destination {
  channelId: string | null;
  folderId: string | null;
  folderName?: string;
  /** A folder to create in the channel. */
  newFolder?: string;
}

export type Destinations = Record<string, Destination>;

/** The Move to menu: pick a channel (or Canvases), then a folder in it. */
export type MovePicker =
  | { step: 'channel'; query: string }
  | { step: 'folder'; channelId: string; query: string; creating: boolean; name: string };
