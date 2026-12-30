/**
 * Response contract for the app-side export API; this adapter is the client.
 *
 * The *request* side is per-install configuration, not a fixed shape — the
 * endpoint, method and body template live in `installed_apps.fetchConfig` and are
 * described by AppFetchConfigSchema (apps/core/appFetchConfig.ts). Only the
 * response shape below is fixed, so an app may expose its history wherever and
 * however it likes as long as it answers in this form.
 *
 * Ordering: oldest-first. `nextCursor` continues pagination; absence marks
 * the terminal page.
 *
 * See integrations/README.md, "History export API", for the full contract:
 * request rendering, the signature scheme and throttling.
 */

import type { SubjectPriority, UnreadableString } from '@xyne/spec';
import type { MappedExportAttachment } from '@/apps/core/appFetchConfig';

export interface AppDeskExportSender {
  email: string;
  name?: string;
}

export interface AppDeskExportMessage {
  externalId: string;
  externalThreadId?: string;
  /** Sealed (with the body) when the export came through the egress gateway. */
  subject?: string | UnreadableString;
  /** With a sealed subject: the sealed ticket title and the priority the subject names. */
  ticketTitle?: UnreadableString;
  subjectPriority?: SubjectPriority;
  body: string | UnreadableString;
  /** A sealed body's Meet links (fact `meetLinks`), for the meeting scan. */
  meetLinks?: string[];
  sender: AppDeskExportSender;
  recipients?: string[];
  sentAt: string;
  additionalFormFields?: Record<string, unknown>;
  attachments?: MappedExportAttachment[];
}

export interface AppDeskExportPage {
  messages: AppDeskExportMessage[];
  invalidRows: string[];
  nextCursor?: string;
}
