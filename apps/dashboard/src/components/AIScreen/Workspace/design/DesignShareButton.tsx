import { useEffect, useState, type ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, Link2, Loader2 } from 'lucide-react';
import { toast } from '@/utils/toast';
import { Popover } from '../../../ui/Popover';
import {
  designShareQueryKey,
  designShareUrl,
  designShareViews,
  getDesignShare,
  publishDesignShare,
  publishShareErrorMessage,
  revokeDesignShare,
  type DesignShare,
} from '../../../../services/XyneAI/designShareService';
import { Skeleton } from '@xyne/ui/components/skeleton';
import { Button } from '@/components/ui/Button';

export function DesignShareButton({
  conversationId,
  attachmentId,
  title,
  hasUnsavedEdits,
}: {
  conversationId: string | null;
  attachmentId: string | null;
  title: string;
  hasUnsavedEdits: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const shareable = Boolean(conversationId && attachmentId);

  const trigger = (
    <Button
      variant='ghost'
      size='sm'
      type='button'
      disabled={!shareable}
      aria-label='Share design'
      title={shareable ? 'Share a public link' : 'Only saved versions can be shared'}
      className='text-xs inline-flex items-center gap-1 h-7 disabled:pointer-events-auto disabled:cursor-not-allowed'
      data-track-category='AskAI'
      data-track-name='design-share-open'
      data-testid='design-share'
    >
      <Link2 className='size-3.5' />
      Share
    </Button>
  );

  if (!shareable) return trigger;

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='bottom'
      align='end'
      sideOffset={6}
      collisionPadding={12}
      className='w-[340px] rounded-xl border border-border bg-popover p-0 shadow-lg'
      positionerClassName='z-80'
      trigger={trigger}
    >
      {open && conversationId && attachmentId && (
        <DesignSharePanel
          conversationId={conversationId}
          attachmentId={attachmentId}
          title={title}
          hasUnsavedEdits={hasUnsavedEdits}
        />
      )}
    </Popover>
  );
}

function DesignSharePanel({
  conversationId,
  attachmentId,
  title,
  hasUnsavedEdits,
}: {
  conversationId: string;
  attachmentId: string;
  title: string;
  hasUnsavedEdits: boolean;
}): ReactElement {
  const queryClient = useQueryClient();
  const queryKey = designShareQueryKey(conversationId);
  const shareQuery = useQuery({
    queryKey,
    queryFn: () => getDesignShare(conversationId),
    staleTime: 0,
    refetchInterval: 10_000,
  });
  const [busy, setBusy] = useState<'publish' | 'revoke' | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const share = shareQuery.data ?? null;
  const url = share ? designShareUrl(share.sharePath, window.location.origin) : '';
  const outdated = share !== null && share.attachmentId !== attachmentId;

  const publish = async (): Promise<void> => {
    setBusy('publish');
    try {
      const next = await publishDesignShare({ attachmentId, conversationId, title });
      queryClient.setQueryData<DesignShare | null>(queryKey, next);
    } catch (error) {
      toast.error(publishShareErrorMessage(error, 'Could not create the link'));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (): Promise<void> => {
    if (!share) return;
    setBusy('revoke');
    try {
      await revokeDesignShare(share.id);
      queryClient.setQueryData<DesignShare | null>(queryKey, null);
      setConfirmRevoke(false);
      toast.success('Link revoked');
    } catch {
      toast.error('Could not revoke the link');
    } finally {
      setBusy(null);
    }
  };

  const copy = (): void => {
    void navigator.clipboard.writeText(url).then(
      () => setCopied(true),
      () => toast.error('Could not copy the link'),
    );
  };

  return (
    <div className='flex flex-col gap-3 p-4' data-testid='design-share-panel'>
      <div>
        <p className='text-sm font-semibold text-foreground'>Share design</p>
        <p className='text-xs text-muted-foreground'>
          Anyone with the link can view it, without signing in.
        </p>
      </div>

      {shareQuery.isLoading ? (
        <Skeleton className='h-16 rounded-lg' />
      ) : shareQuery.isError ? (
        <p className='text-xs text-muted-foreground'>
          Couldn’t load the link.{' '}
          <Button
            variant='ghost'
            size='inline'
            type='button'
            onClick={() => void shareQuery.refetch()}
            data-track-category='AskAI'
            data-track-name='design-share-retry'
          >
            Retry
          </Button>
        </p>
      ) : share ? (
        <>
          <div className='flex items-center gap-1.5'>
            <input
              readOnly
              value={url}
              aria-label='Share link'
              onFocus={event => event.currentTarget.select()}
              className='h-8 min-w-0 flex-1 rounded-md border border-border bg-muted/40 px-2 font-mono text-[11px] text-foreground'
              data-testid='design-share-url'
              data-track-category='AskAI'
              data-track-name='design-share-select-link'
            />
            <Button
              variant='outline'
              size='sm'
              type='button'
              onClick={copy}
              className='text-xs h-7'
              data-track-category='AskAI'
              data-track-name='design-share-copy'
              data-testid='design-share-copy'
            >
              {copied ? <Check className='size-3.5' /> : <Copy className='size-3.5' />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <a
              href={url}
              target='_blank'
              rel='noopener noreferrer'
              aria-label='Open link'
              title='Open link'
              className='grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
              data-track-category='AskAI'
              data-track-name='design-share-open-link'
            >
              <ExternalLink className='h-3.5 w-3.5' />
            </a>
          </div>
          <p className='text-xs text-muted-foreground' data-testid='design-share-views'>
            {designShareViews(share.viewCount)}
          </p>
          {outdated && (
            <div className='flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground'>
              <span>The link shows an earlier version.</span>
              <Button
                variant='secondary'
                size='sm'
                type='button'
                disabled={busy !== null}
                onClick={() => void publish()}
                className='text-xs h-7 bg-foreground text-background hover:bg-foreground/90'
                data-track-category='AskAI'
                data-track-name='design-share-update'
                data-testid='design-share-update'
              >
                {busy === 'publish' && <Loader2 className='animate-spin size-3.5' />}
                Update link
              </Button>
            </div>
          )}
          {confirmRevoke ? (
            <div className='flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-foreground'>
              <span>Anyone with the link loses access.</span>
              <span className='flex gap-1'>
                <Button
                  variant='ghost'
                  size='sm'
                  type='button'
                  onClick={() => setConfirmRevoke(false)}
                  className='text-xs h-7'
                  data-track-category='AskAI'
                  data-track-name='design-share-revoke-cancel'
                >
                  Cancel
                </Button>
                <Button
                  variant='destructive'
                  size='sm'
                  type='button'
                  disabled={busy !== null}
                  onClick={() => void revoke()}
                  className='text-xs h-7'
                  data-track-category='AskAI'
                  data-track-name='design-share-revoke-confirm'
                  data-testid='design-share-revoke-confirm'
                >
                  {busy === 'revoke' && <Loader2 className='animate-spin size-3.5' />}
                  Revoke
                </Button>
              </span>
            </div>
          ) : (
            <Button
              variant='destructive'
              size='sm'
              type='button'
              onClick={() => setConfirmRevoke(true)}
              className='text-xs h-7 w-fit'
              data-track-category='AskAI'
              data-track-name='design-share-revoke'
              data-testid='design-share-revoke'
            >
              Revoke link
            </Button>
          )}
        </>
      ) : (
        <Button
          variant='secondary'
          size='sm'
          type='button'
          disabled={busy !== null}
          onClick={() => void publish()}
          className='h-7 text-xs w-fit bg-foreground text-background hover:bg-foreground/90'
          data-track-category='AskAI'
          data-track-name='design-share-publish'
          data-testid='design-share-publish'
        >
          {busy === 'publish' ? (
            <Loader2 className='animate-spin size-3.5' />
          ) : (
            <Link2 className='size-3.5' />
          )}
          Create link
        </Button>
      )}

      {hasUnsavedEdits && (
        <p className='text-xs text-muted-foreground'>
          Your unsaved edits aren’t in the link. Apply them first to share them.
        </p>
      )}
    </div>
  );
}
