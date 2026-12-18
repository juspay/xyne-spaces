import React, { useState } from 'react';
import { useStopWhenCovered } from '../../../hooks/usePageCoverage';
import { ExternalLink, Play, X, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { SiYoutube } from 'react-icons/si';

const YOUTUBE_HOME = 'https://www.youtube.com';

export interface YouTubeThumbnailProps {
  thumbnailUrl: string;
  embedUrl: string;
  watchUrl: string;
  title?: string;
  onClose?: () => void;
  isMobile?: boolean;
}

/** YouTube: clickable title + thumbnail with play / external */
export const YouTubeThumbnail: React.FC<YouTubeThumbnailProps> = ({
  thumbnailUrl,
  embedUrl,
  watchUrl,
  title,
  onClose,
  isMobile,
}) => {
  const [showPlayer, setShowPlayer] = useState(false);
  // A video playing under full-page search, out of reach there, goes back to its thumbnail.
  useStopWhenCovered(showPlayer, () => setShowPlayer(false));
  const displayTitle =
    title && title.length > 70 ? title.slice(0, 70) + '...' : title || 'YouTube video';

  const handleCopy = (event: React.MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    navigator.clipboard
      .writeText(watchUrl)
      .then(() => toast.success('Link copied to clipboard'))
      .catch(() => toast.error('Failed to copy link'));
  };

  return (
    <div
      className='group/yt-preview relative flex w-full max-w-[560px] flex-col gap-1.5 rounded-xl border border-border bg-background p-2'
      role='article'
      aria-label='YouTube video'
    >
      <div className='absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover/yt-preview:opacity-100 md:focus-within:opacity-100'>
        <a
          href={watchUrl}
          target='_blank'
          rel='noopener noreferrer'
          aria-label='Open on YouTube'
          title='Open on YouTube'
          className={
            'rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
          }
          data-track-category='LINK_PREVIEW'
          data-track-name='OpenOnYouTube'
          data-track-metadata={JSON.stringify({ title, watchUrl })}
        >
          <ExternalLink size={14} className='text-current' />
        </a>
        <button
          type='button'
          className={
            'rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
          }
          onClick={handleCopy}
          aria-label='Copy link'
          title='Copy link'
          data-track-category='LINK_PREVIEW'
          data-track-name='CopyYouTubeLink'
          data-track-metadata={JSON.stringify({ title, watchUrl })}
        >
          <Copy size={14} className='text-current' />
        </button>
        {onClose && (
          <button
            type='button'
            className={
              'rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
            }
            onClick={e => {
              e.stopPropagation();
              onClose();
            }}
            aria-label='Close link preview'
            data-track-category='LINK_PREVIEW'
            data-track-name='CloseYouTubeThumbnail'
            data-track-metadata={JSON.stringify({ title, watchUrl })}
          >
            <X size={14} className='text-current' />
          </button>
        )}
      </div>
      <a
        href={YOUTUBE_HOME}
        target='_blank'
        rel='noopener noreferrer'
        className='flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:underline w-fit'
      >
        <SiYoutube size={18} className='shrink-0 text-[#FF0000]' aria-hidden />
        <span>YouTube</span>
      </a>

      <a
        href={watchUrl}
        target='_blank'
        rel='noopener noreferrer'
        className='block truncate pr-16 text-sm font-medium text-foreground hover:underline'
        title={title}
      >
        {displayTitle}
      </a>

      {/* Thumbnail + play / external */}
      <div className='relative aspect-video max-h-[202px] w-full overflow-hidden rounded-lg bg-black md:max-h-[236px] lg:max-h-[270px]'>
        {isMobile ? (
          // Mobile: no inline play, no overlay controls. Tap thumbnail -> open YouTube.
          <a
            href={watchUrl}
            target='_blank'
            rel='noopener noreferrer'
            className='absolute inset-0'
            aria-label='Open on YouTube'
          >
            <img src={thumbnailUrl} alt='' className='w-full h-full object-cover' />
          </a>
        ) : !showPlayer ? (
          <>
            <img
              src={thumbnailUrl}
              alt=''
              className='absolute inset-0 w-full h-full object-cover'
            />

            <button
              type='button'
              onClick={() => setShowPlayer(true)}
              aria-label='Play video'
              className='group absolute inset-0 z-1 flex items-center justify-center focus:outline-hidden'
              data-track-category='LINK_PREVIEW'
              data-track-name='PlayYouTubeVideo'
              data-track-metadata={JSON.stringify({ title, watchUrl })}
            >
              <span className='flex size-11 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-xs transition-transform group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-white'>
                <Play className='ml-0.5 size-5 fill-current' />
              </span>
            </button>
          </>
        ) : (
          <iframe
            src={`${embedUrl}${embedUrl.includes('?') ? '&' : '?'}autoplay=1`}
            title='YouTube video'
            className='absolute inset-0 w-full h-full'
            allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
            allowFullScreen
          />
        )}
      </div>
    </div>
  );
};
