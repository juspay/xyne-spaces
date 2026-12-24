import React, { useCallback } from 'react';
import { Download, Music } from 'lucide-react';
import { AudioPlayer } from '../AudioPlayer/AudioPlayer';
import { createPreviewUrl } from '../../../services/clients/fileFetchService';
import { formatFileSize } from '../../Chat/MessageAttachment/utils';

interface AudioAttachmentCardProps {
  attachmentId: string;
  fileName: string;
  fileSize: number;
  onOpen: () => void;
  onDownload: () => void;
}

export const AudioAttachmentCard: React.FC<AudioAttachmentCardProps> = ({
  attachmentId,
  fileName,
  fileSize,
  onOpen,
  onDownload,
}) => {
  const loadAudio = useCallback(() => createPreviewUrl(attachmentId), [attachmentId]);

  return (
    <div className='flex w-full max-w-chat-card flex-col gap-1.5 rounded-[10px] border border-border bg-background px-3 py-2'>
      <div className='flex min-w-0 items-center gap-2'>
        <span className='flex size-7 shrink-0 items-center justify-center rounded-md bg-green-500/10 text-green-600'>
          <Music className='size-4' strokeWidth={1.75} />
        </span>
        <button
          type='button'
          onClick={onOpen}
          className='min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground hover:underline'
          data-track-category='MESSAGE'
          data-track-name='OPEN_AUDIO_ATTACHMENT'
        >
          {fileName}
        </button>
        <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>
          {formatFileSize(fileSize)}
        </span>
        <button
          type='button'
          onClick={onDownload}
          aria-label={`Download ${fileName}`}
          className='shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground'
          data-track-category='MESSAGE'
          data-track-name='DOWNLOAD_AUDIO_ATTACHMENT'
        >
          <Download className='size-4' />
        </button>
      </div>
      <AudioPlayer onLoad={loadAudio} trackCategory='AudioAttachment' showToastOnError />
    </div>
  );
};
