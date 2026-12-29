import { useState, useCallback, memo } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { downloadAttachment } from './utils';
import { toast } from '@/utils/toast';
import { cn } from '../../../utils/classNames';
import { Button } from '@/components/ui/Button';

type DownloadButtonVariant = 'default' | 'overlay';

interface DownloadButtonProps {
  attachmentId: string;
  fileName: string;
  variant?: DownloadButtonVariant;
  onDownloadStart?: () => void;
  onDownloadComplete?: () => void;
  onDownloadError?: (error: Error) => void;
  showLabel?: boolean;
  className?: string;
}

const VARIANT_STYLES: Record<DownloadButtonVariant, string> = {
  default: 'shrink-0',
  overlay:
    'text-foreground hover:bg-muted border-transparent bg-transparent shadow-none dark:border-transparent dark:bg-transparent dark:hover:bg-muted',
} as const;

const ICON_CLASSES: Record<DownloadButtonVariant, string> = {
  default: 'size-[15px]',
  overlay: 'size-[18px]',
} as const;

const ICON_SIZES: Record<DownloadButtonVariant, number> = {
  default: 15,
  overlay: 18,
} as const;

export const DownloadButton = memo<DownloadButtonProps>(
  ({
    attachmentId,
    fileName,
    variant = 'default',
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
    showLabel = false,
    className,
  }) => {
    const [isDownloading, setIsDownloading] = useState(false);

    const handleDownload = useCallback(
      async (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();

        setIsDownloading(true);
        onDownloadStart?.();

        try {
          await downloadAttachment(attachmentId, fileName);
          onDownloadComplete?.();
        } catch (error) {
          const err = error instanceof Error ? error : new Error('Download failed');
          onDownloadError?.(err);
          toast.error(`Failed to download ${fileName}`, {
            description: err.message || 'Please try again later.',
          });
        } finally {
          setIsDownloading(false);
        }
      },
      [attachmentId, fileName, onDownloadStart, onDownloadComplete, onDownloadError],
    );

    const buttonLabel = isDownloading ? 'Downloading...' : `Download ${fileName}`;

    return (
      <Button
        variant={variant === 'overlay' ? 'outline' : 'ghost'}
        size={showLabel ? 'default' : 'icon'}
        type='button'
        onClick={e => void handleDownload(e)}
        disabled={isDownloading}
        data-ph-capture-attribute-track-id='download_attachment'
        className={cn('duration-200', VARIANT_STYLES[variant], showLabel && 'w-full justify-start')}
        title={buttonLabel}
        aria-label={buttonLabel}
        aria-busy={isDownloading}
        data-track-category='MESSAGE_ATTACHMENT'
        data-track-name='DownloadAttachment'
        data-track-metadata={JSON.stringify({ fileName, attachmentId })}
      >
        {isDownloading ? (
          <div className='flex items-center gap-2'>
            <Loader2
              size={ICON_SIZES[variant]}
              className={`animate-spin ${ICON_CLASSES[variant]}`}
              aria-hidden='true'
            />
            {showLabel && <span className={cn('ml-2 text-sm', className)}>Downloading...</span>}
          </div>
        ) : (
          <div className='flex items-center gap-2'>
            <Download
              size={ICON_SIZES[variant]}
              className={ICON_CLASSES[variant]}
              aria-hidden='true'
            />
            {showLabel && <span className={cn('ml-2 text-sm', className)}>Download</span>}
          </div>
        )}
      </Button>
    );
  },
);

DownloadButton.displayName = 'DownloadButton';
