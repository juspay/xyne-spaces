import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { VespaDocType, type VespaChatContainerDocument } from '@/vespa/src/types';
import { toTimestamp } from '@/zero/vespa-injection/core/docHelpers';
import type { ChannelRow } from './fetchChannel';

/** A channel document as written (a type alias, not the interface, so the pipeline takes it as plain fields). */
export type ChannelDoc = Omit<VespaChatContainerDocument, never>;

/** The channel's Vespa document, field for field as mapChannel builds it. Pure: no database, no network. */
export function buildChannelDoc(row: ChannelRow): ChannelDoc {
  const { channel } = row;
  return {
    docType: VespaDocType.CHANNEL,
    docId: channel.id,
    channelName: row.channelName,
    description: channel.description || '',
    createdAt: toTimestamp(channel.createdAt),
    updatedAt: toTimestamp(channel.updatedAt),
    permissions: row.participants,
    isPrivate: channel.visibility === ChannelVisibility.PRIVATE,
    createdBy: channel.createdBy,
    ownerId: channel.createdBy,
    // Left out when the channel has no project; the feed drops undefined keys.
    projectId: channel.projectId ?? undefined,
    visibility: channel.visibility,
    isIm: channel.scopeType === ChannelScopeType.DM,
    isMpim: channel.scopeType === ChannelScopeType.GROUP_DM,
    scopeType: channel.scopeType,
    metadata: JSON.stringify(channel.metadata) || '',
    lastActivityAt: toTimestamp(row.lastActivityAt),
    lastSyncedAt: toTimestamp(row.lastActivityAt),
    topic: '',
    memberCount: row.participants.length,
    isArchived: channel.isArchived ?? false,
    workspaceId: row.workspaceId,
    orgId: row.orgId,
  } as ChannelDoc;
}
