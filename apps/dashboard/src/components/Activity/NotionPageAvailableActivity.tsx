import { ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import type { ActivityWithRelated } from '../../types/activity';
import { ActivityItemCard } from './ActivityItemCard';

/**
 * The Activity-feed entry created when a Notion page that failed in the user's import (its creator
 * wasn't on Spaces) has now been brought in by someone else. Importing again gives them their access;
 * the backend removes this once they do.
 */
export const NotionPageAvailableActivity = ({
  activity,
  isExpanded,
}: {
  activity: ActivityWithRelated;
  isExpanded: boolean;
}): ReactElement | null => {
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  // The page title, stored in blockId when the item was created.
  const title = activity.blockId || 'A Notion page';
  const targetPath = workspaceId ? `/${workspaceId}/migrations/notion` : '';

  return (
    <ActivityItemCard
      activity={activity}
      actorId={activity.actorId}
      // System event — the subject is the import, not a person.
      actorName='Notion import'
      channelId={undefined}
      description={<span className='text-sm'>· page now in Spaces</span>}
      targetPath={targetPath}
      isExpanded={isExpanded}
      actorAction={activity.actorAction}
    >
      <div className={isExpanded ? 'mt-2 text-sm' : 'text-sm'}>
        <span className='font-semibold text-status-pending'>Import again</span>
        <span className='text-muted-foreground'>
          {` — “${title}” failed in your Notion import and is now in Spaces. Import again to get your access.`}
        </span>
      </div>
    </ActivityItemCard>
  );
};
