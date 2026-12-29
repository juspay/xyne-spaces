import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/Button';

interface CrumbsV2Props {
  currentCollectionId: string | null;
  currentFolderId: string | null;
  collectionName: string;
  chain: Array<{ id: string; name: string }>;
  onGoToCollections: () => void;
  onGoToParent: (parentId: string | null) => void;
  isAtRoot: boolean;
}

function Sep(): React.ReactElement {
  return (
    <ChevronRight
      className='h-3.5 w-3.5 shrink-0 text-muted-foreground/60'
      aria-hidden
      strokeWidth={1.75}
    />
  );
}

export const CrumbsV2: React.FC<CrumbsV2Props> = ({
  currentCollectionId: _currentCollectionId,
  currentFolderId,
  collectionName,
  chain,
  onGoToCollections,
  onGoToParent,
  isAtRoot,
}) => {
  if (isAtRoot) {
    return <span className='text-[13px] font-medium text-foreground'>Knowledge</span>;
  }

  const atCollectionRoot = currentFolderId === null;

  return (
    <nav
      aria-label='Knowledge path'
      className='flex min-w-0 items-center gap-1 text-[13px] text-muted-foreground'
    >
      <Button
        variant='ghost'
        size='inline'
        type='button'
        onClick={onGoToCollections}
        className='px-1.5 py-0.5 inline-flex items-center'
        data-track-category='knowledge-base'
        data-track-name='breadcrumb-root'
      >
        Knowledge
      </Button>
      <Sep />
      {atCollectionRoot ? (
        <span
          aria-current='page'
          className='max-w-[28ch] truncate rounded-md px-1.5 py-0.5 font-medium text-foreground'
          title={collectionName}
        >
          {collectionName}
        </span>
      ) : (
        <Button
          variant='ghost'
          size='inline'
          type='button'
          onClick={() => onGoToParent(null)}
          className='px-1.5 py-0.5 max-w-[20ch] truncate'
          title={collectionName}
          data-track-category='knowledge-base'
          data-track-name='breadcrumb-collection'
        >
          {collectionName}
        </Button>
      )}
      {chain.map((seg, i) => {
        const isLast = i === chain.length - 1;
        return (
          <span key={seg.id} className='flex min-w-0 items-center gap-1'>
            <Sep />
            {isLast ? (
              <span
                aria-current='page'
                className='max-w-[28ch] truncate rounded-md px-1.5 py-0.5 font-medium text-foreground'
                title={seg.name}
              >
                {seg.name}
              </span>
            ) : (
              <Button
                variant='ghost'
                size='inline'
                type='button'
                onClick={() => onGoToParent(seg.id)}
                className='px-1.5 py-0.5 max-w-[20ch] truncate'
                title={seg.name}
                data-track-category='knowledge-base'
                data-track-name='breadcrumb-folder'
              >
                {seg.name}
              </Button>
            )}
          </span>
        );
      })}
    </nav>
  );
};
