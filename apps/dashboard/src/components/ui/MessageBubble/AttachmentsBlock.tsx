import React, { useState } from 'react';
import { QueryResultType } from '@rocicorp/zero';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { queries } from '../../../zero/queries';
import { mutators } from '../../../zero/mutators';
import { useZero } from '../../../hooks/useZero';
import MessageAttachment from '../../Chat/MessageAttachment/MessageAttachment';
import { downloadAttachment } from '../../Chat/MessageAttachment/utils';
import { getVideoRowLayout } from '../../Chat/MessageAttachment/videoRowLayout';
import {
  FILE_CHIP_GRID_COLUMNS,
  FILE_CHIP_GRID_MAX_WIDTH,
} from '../../Chat/MessageAttachment/fileChipGrid';
import { FilePill } from '../files';
import { AudioAttachmentCard } from '../files/AudioAttachmentCard';
import { AttachmentRef, attachmentViewerActor } from '../../../machines/attachmentViewerMachine';
import type { LiveArtifactLink, ThreadAppLink } from '../../../utils/clawLiveArtifacts';
import { ThreadAppCard } from '../../Chat/ThreadAppCard/ThreadAppCard';

type AttachmentType = QueryResultType<
  typeof queries.conversationMessagesV2
>[number]['attachments'][number];

interface AttachmentsBlockProps {
  attachments: readonly AttachmentType[];
  className?: string;
  conversationId?: string;
  channelId?: string;
  replyCount?: number;
  allThreadAttachments?: AttachmentRef[];
  parentMessage?: AttachmentRef['parentMessage'];
  sharedByAgent?: boolean;
  liveArtifacts?: ReadonlyMap<string, LiveArtifactLink>;
  threadApps?: ReadonlyMap<string, ThreadAppLink>;
}

/**
 * AttachmentsBlock renders message attachments with expand/collapse functionality.
 * Videos are rendered in separate rows first, then images, then every other file as a FilePill chip.
 *
 * @param attachments - Array of attachment objects
 * @param className - Optional wrapper class name
 */
export const AttachmentsBlock: React.FC<AttachmentsBlockProps> = ({
  attachments,
  className = '',
  conversationId,
  channelId,
  replyCount,
  allThreadAttachments,
  parentMessage,
  sharedByAgent = false,
  liveArtifacts,
  threadApps,
}) => {
  const zero = useZero();
  const [isExpanded, setIsExpanded] = useState(true);

  if (attachments.length === 0) {
    return null;
  }

  const orderedAttachments = [...attachments].sort(
    (a, b) =>
      (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );

  // Separate attachments by deleted status first
  const activeAttachments = orderedAttachments.filter(
    a => !(a as { isDeleted?: boolean }).isDeleted,
  );
  const deletedAttachments = orderedAttachments.filter(
    a => (a as { isDeleted?: boolean }).isDeleted,
  );

  // Separate active attachments by type
  const videoAttachments = activeAttachments.filter(a => a.mimetype.startsWith('video/'));
  const videoRow = getVideoRowLayout(videoAttachments);
  const imageAttachments = activeAttachments.filter(a => a.mimetype.startsWith('image/'));
  const audioAttachments = activeAttachments.filter(a => a.mimetype.startsWith('audio/'));
  const appOf = (attachment: AttachmentType): ThreadAppLink | undefined =>
    sharedByAgent ? threadApps?.get(attachment.originalFilename) : undefined;
  const appAttachments = activeAttachments.flatMap(attachment => {
    const link = appOf(attachment);
    return link ? [{ attachment, link }] : [];
  });
  const listedAttachments = activeAttachments.filter(attachment => !appOf(attachment));
  const fileAttachments = listedAttachments.filter(
    a =>
      !a.mimetype.startsWith('image/') &&
      !a.mimetype.startsWith('video/') &&
      !(audioAttachments.length > 0 && a.mimetype.startsWith('audio/')),
  );
  const showHeader =
    listedAttachments.length > 1 ||
    (listedAttachments.length === 1 && fileAttachments.length === 0);

  const handleFileClick = (attachment: AttachmentType) => {
    // Build attachment refs for the viewer (same order as rendered)
    const allRefs: AttachmentRef[] = orderedAttachments.map(att => {
      const liveArtifact = sharedByAgent ? liveArtifacts?.get(att.originalFilename) : undefined;
      return {
        attachmentId: att.id,
        fileName: att.originalFilename,
        fileUrl: `/attachments/${att.id}/download`,
        mimeType: att.mimetype,
        fileSize: att.size,
        thumbnailUrl: att.thumbnailUrl,
        ...(sharedByAgent && { sharedByAgent }),
        ...(liveArtifact && { liveArtifact }),
        ...(conversationId && { conversationId }),
        ...(channelId && { channelId }),
        ...(replyCount !== undefined && { replyCount }),
      };
    });

    const startIndex = allRefs.findIndex(ref => ref.attachmentId === attachment.id);

    attachmentViewerActor.send({
      type: attachmentViewerActor.getSnapshot().value === 'closed' ? 'OPEN' : 'UPDATE',
      attachments: allRefs,
      startIndex: startIndex >= 0 ? startIndex : 0,
    });
  };

  const handleDelete = (attachmentId: string, fileName: string) => {
    try {
      zero.mutate(mutators.messageAttachment.delete({ attachmentId }));
      toast.success('Attachment deleted', {
        description: `${fileName} has been deleted successfully.`,
      });
    } catch (error) {
      toast.error(`Failed to delete ${fileName}`, {
        description: error instanceof Error ? error.message : 'Please try again later.',
      });
    }
  };

  return (
    <div className={className}>
      {/* Header row — only shown when there are active (non-deleted) attachments */}
      {showHeader && (
        <div className='flex items-center gap-3 text-xs font-medium'>
          <div className='flex items-center gap-1'>
            <span className='text-muted-foreground'>
              {listedAttachments.length > 1
                ? `${listedAttachments.length} files`
                : listedAttachments[0]?.originalFilename}
            </span>
            <button
              type='button'
              aria-label={isExpanded ? 'Collapse attachment list' : 'Expand attachment list'}
              aria-expanded={isExpanded}
              onClick={() => setIsExpanded(!isExpanded)}
              data-track-category='MESSAGE'
              data-track-name='TOGGLE_ATTACHMENT_LIST'
            >
              {isExpanded ? (
                <ChevronDown className='w-4 h-4 text-muted-foreground' />
              ) : (
                <ChevronRight className='w-4 h-4 text-muted-foreground' />
              )}
            </button>
          </div>

          {listedAttachments.length > 1 && (
            <>
              <span className='text-muted-foreground'>|</span>
              <button
                type='button'
                onClick={() => {
                  listedAttachments.forEach(attachment => {
                    void downloadAttachment(attachment.id, attachment.originalFilename);
                  });
                }}
                data-track-category='MESSAGE'
                data-track-name='DOWNLOAD_ALL_ATTACHMENTS'
                className='flex items-center gap-2 text-muted-foreground hover:text-foreground'
              >
                <span>Download all</span>
              </button>
            </>
          )}
        </div>
      )}

      {isExpanded && listedAttachments.length > 0 && (
        <div className={`flex flex-col gap-2 ${showHeader ? 'mt-2' : ''}`}>
          {videoAttachments.length > 0 && (
            <div className='flex w-full flex-wrap gap-2' style={{ maxWidth: videoRow.maxWidth }}>
              {videoRow.items.map(({ video: attachment, ratio, minWidth, maxWidth }) => (
                <div
                  key={attachment.id}
                  className='min-w-0'
                  style={{ flex: `${ratio} 1 ${minWidth}px`, maxWidth }}
                >
                  <MessageAttachment
                    attachment={attachment}
                    allAttachments={orderedAttachments}
                    inVideoRow
                    {...(conversationId && { conversationId })}
                    {...(channelId && { channelId })}
                    {...(replyCount !== undefined && { replyCount })}
                    {...(allThreadAttachments && { allThreadAttachments })}
                    {...(parentMessage && { parentMessage })}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Images - use MessageAttachment with grid layout */}
          {imageAttachments.length > 0 && (
            <div className='flex flex-wrap gap-2'>
              {imageAttachments.map(attachment => (
                <div key={attachment.id} className='flex items-center gap-2 text-sm'>
                  <MessageAttachment
                    attachment={attachment}
                    allAttachments={orderedAttachments}
                    isInMultiImageGroup={imageAttachments.length > 1}
                    {...(conversationId && { conversationId })}
                    {...(channelId && { channelId })}
                    {...(replyCount !== undefined && { replyCount })}
                    {...(allThreadAttachments && { allThreadAttachments })}
                  />
                </div>
              ))}
            </div>
          )}

          {audioAttachments.length > 0 && (
            <div className='flex flex-col gap-2'>
              {audioAttachments.map(attachment => (
                <AudioAttachmentCard
                  key={attachment.id}
                  attachmentId={attachment.id}
                  fileName={attachment.originalFilename}
                  fileSize={attachment.size}
                  onOpen={() => handleFileClick(attachment)}
                  onDownload={() => {
                    void downloadAttachment(attachment.id, attachment.originalFilename);
                  }}
                />
              ))}
            </div>
          )}

          {fileAttachments.length > 0 && (
            <div
              className='grid gap-2'
              style={{
                gridTemplateColumns: FILE_CHIP_GRID_COLUMNS,
                maxWidth: FILE_CHIP_GRID_MAX_WIDTH,
              }}
            >
              {fileAttachments.map(attachment => (
                <FilePill
                  key={attachment.id}
                  fileName={attachment.originalFilename}
                  mimeType={attachment.mimetype}
                  fileSize={attachment.size}
                  fileId={attachment.id}
                  uploadedByUserId={attachment.uploadedByUserId}
                  onClick={() => handleFileClick(attachment)}
                  onDownload={() => {
                    void downloadAttachment(attachment.id, attachment.originalFilename);
                  }}
                  onDelete={() => handleDelete(attachment.id, attachment.originalFilename)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {appAttachments.length > 0 && (
        <div className={`flex flex-col gap-2 ${listedAttachments.length > 0 ? 'mt-2' : ''}`}>
          {appAttachments.map(({ attachment, link }) => (
            <ThreadAppCard
              key={attachment.id}
              attachmentId={attachment.id}
              fileName={attachment.originalFilename}
              mimeType={attachment.mimetype}
              fileSize={attachment.size}
              link={link}
              {...(conversationId && { conversationId })}
              {...(channelId && { channelId })}
            />
          ))}
        </div>
      )}

      {/* Single deleted attachment tombstone — shown only when ALL attachments in the message are deleted */}
      {deletedAttachments.length > 0 && activeAttachments.length === 0 && (
        <div className='mt-2'>
          <div className='flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 w-fit'>
            <div className='flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted'>
              <Trash2 className='h-4 w-4 text-muted-foreground' />
            </div>
            <span className='text-sm text-muted-foreground'>This file was deleted.</span>
          </div>
        </div>
      )}
    </div>
  );
};
