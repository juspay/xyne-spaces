import { ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import type { ActivityWithRelated } from '../../types/activity';
import { ActivityItemCard } from './ActivityItemCard';

/**
 * The Activity-feed entry created when a member's Notion import has finished reading and is
 * waiting for them to organise it. Deep-links to the Organise view for that import. The backend
 * removes it once they import or discard, so it never lingers as a stale to-do.
 */
export const NotionImportActivity = ({
  activity,
  isExpanded,
}: {
  activity: ActivityWithRelated;
  isExpanded: boolean;
}): ReactElement | null => {
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const jobId = activity.actionSourceId ?? '';
  // Page count frozen at creation time in blockId (see notionMigration routes).
  const pages = /^\d+$/.test(activity.blockId ?? '') ? Number(activity.blockId) : null;
  const targetPath =
    jobId && workspaceId
      ? `/${workspaceId}/migrations/notion?organise=${encodeURIComponent(jobId)}`
      : '';

  return (
    <ActivityItemCard
      activity={activity}
      actorId={activity.actorId}
      // System event — the subject is the import, not a person.
      actorName='Notion import'
      channelId={undefined}
      description={<span className='text-sm'>· ready to organise</span>}
      targetPath={targetPath}
      isExpanded={isExpanded}
      actorAction={activity.actorAction}
    >
      <div className={isExpanded ? 'mt-2 text-sm' : 'text-sm'}>
        <span className='font-semibold text-status-pending'>Organise pages</span>
        <span className='text-muted-foreground'>
          {pages !== null
            ? ` — ${String(pages)} page${pages === 1 ? '' : 's'} read from Notion. Choose where they go.`
            : ' — choose where your Notion pages go.'}
        </span>
      </div>
    </ActivityItemCard>
  );
};
