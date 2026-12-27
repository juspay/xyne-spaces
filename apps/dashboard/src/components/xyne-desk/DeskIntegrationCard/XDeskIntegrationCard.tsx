import { ReactElement, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SOCIAL_MEDIA_SOURCE_TYPE } from '@xyne/shared';
import { KeyRound, Lock, LockOpen } from 'lucide-react';
import { toast } from '@/utils/toast';
import {
  addXAccount,
  disableXChat,
  disconnectXAccount,
  enableXChat,
  getXAccounts,
  getXChatGuessesRemaining,
  getXErrorCode,
  reconnectXAccount,
  updateXAppKeys,
  type XAccountStatus,
  type XAppKeys,
} from '../../../services/clients/socialMediaDeskApi';
import {
  clearChannelConnectedEmailCache,
  useChannelIntegrationInfo,
} from '../../../hooks/useChannelConnectedEmail';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import { getApiErrorMessage } from '../../../utils/apiError';
import { oauthPlatform, openOAuthUrl } from '../../../utils/oauthRedirect';
import { xErrorMessage } from '../../../utils/xErrors';
import { Dialog } from '../../ui/Dialog';
import Button from '../../ui/Button';
import Input from '../../ui/Input';
import { MultiAccountDeskCard } from './MultiAccountDeskCard';
import {
  EMPTY_X_APP_KEYS,
  XAppKeysFields,
  isXAppKeysComplete,
  trimXAppKeys,
} from './XAppKeysFields';

const TRACK = 'x-desk-integration';

const XCHAT_ERROR_MESSAGES: Record<string, string> = {
  xchat_not_set_up:
    'XChat is not set up on this X account. Open Chat in the X app, create a passcode, then try again.',
  xchat_unlock_failed: 'Could not reach X to unlock XChat. Please try again in a moment.',
};

function formatSyncedAt(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleString();
}

/** Which account is about to be authorized on X: a new one, or one to reconnect. */
type ConnectDialog =
  | { mode: 'add' }
  | { mode: 'reconnect'; sourceId: string; label: string }
  | null;

interface XDeskIntegrationCardProps {
  channelId: string;
  canManage: boolean;
}

/**
 * X on the shared multi-account card, plus what only X has: the desk's own X app keys (one set,
 * shared by all its accounts) and per-account XChat.
 */
export const XDeskIntegrationCard = ({
  channelId,
  canManage,
}: XDeskIntegrationCardProps): ReactElement | null => {
  const queryClient = useQueryClient();
  const { isConnected, hasSource, sourceType, deskApps } = useChannelIntegrationInfo(channelId);
  const { confirm, ConfirmDialog } = useConfirmDialog();
  const isXDesk = sourceType === SOCIAL_MEDIA_SOURCE_TYPE.X && hasSource && canManage;

  const accountsQueryKey = ['x-accounts', channelId];
  const {
    data: accountsData,
    isError: accountsFailed,
    refetch: refetchAccounts,
    isFetching: accountsLoading,
  } = useQuery({
    queryKey: accountsQueryKey,
    queryFn: () => getXAccounts(channelId),
    enabled: isXDesk,
  });

  const [connectDialog, setConnectDialog] = useState<ConnectDialog>(null);
  const [isRedirecting, setIsRedirecting] = useState(false);

  const [isKeysDialogOpen, setIsKeysDialogOpen] = useState(false);
  const [keys, setKeys] = useState<XAppKeys>(EMPTY_X_APP_KEYS);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [isSavingKeys, setIsSavingKeys] = useState(false);

  const [xchatTarget, setXchatTarget] = useState<{ sourceId: string; label: string } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [xchatError, setXchatError] = useState<string | null>(null);
  const [isEnablingXChat, setIsEnablingXChat] = useState(false);

  if (!isXDesk) {
    return null;
  }

  const statusById = new Map<string, XAccountStatus>(
    (accountsData?.accounts ?? []).map(account => [account.id, account]),
  );
  const refresh = (): void => {
    clearChannelConnectedEmailCache(channelId);
    void queryClient.invalidateQueries({ queryKey: accountsQueryKey });
  };

  const openKeysDialog = (): void => {
    setKeys(EMPTY_X_APP_KEYS);
    setKeysError(null);
    setIsKeysDialogOpen(true);
  };
  const closeKeysDialog = (): void => {
    setIsKeysDialogOpen(false);
    setKeys(EMPTY_X_APP_KEYS); // never keep secrets in state longer than needed
    setKeysError(null);
  };

  const handleSaveKeys = async (): Promise<void> => {
    setIsSavingKeys(true);
    setKeysError(null);
    try {
      await updateXAppKeys(channelId, trimXAppKeys(keys));
      closeKeysDialog();
      refresh();
      toast.success('X app keys updated for this desk.');
    } catch (error) {
      setKeysError(xErrorMessage(error, 'Failed to update the X app keys.'));
    } finally {
      setIsSavingKeys(false);
    }
  };

  const handleContinueToX = async (): Promise<void> => {
    if (!connectDialog) {
      return;
    }
    setIsRedirecting(true);
    try {
      const authUrl =
        connectDialog.mode === 'add'
          ? await addXAccount(channelId, oauthPlatform())
          : await reconnectXAccount(channelId, connectDialog.sourceId, oauthPlatform());
      setConnectDialog(null);
      openOAuthUrl(authUrl);
    } catch (error) {
      if (getXErrorCode(error) === 'x_keys_required') {
        setConnectDialog(null);
        openKeysDialog();
      }
      toast.error(xErrorMessage(error, 'Failed to start X authorization.'));
    } finally {
      setIsRedirecting(false);
    }
  };

  const openXChatDialog = (sourceId: string, label: string): void => {
    setPasscode('');
    setXchatError(null);
    setXchatTarget({ sourceId, label });
  };
  const closeXChatDialog = (): void => {
    setXchatTarget(null);
    setPasscode(''); // the passcode never outlives the dialog
    setXchatError(null);
  };

  const handleEnableXChat = async (): Promise<void> => {
    if (!xchatTarget || !passcode) {
      return;
    }
    setIsEnablingXChat(true);
    setXchatError(null);
    try {
      await enableXChat(channelId, xchatTarget.sourceId, passcode);
      closeXChatDialog();
      refresh();
      toast.success(
        `XChat enabled for ${xchatTarget.label}. Encrypted DMs will now be readable here.`,
      );
    } catch (error) {
      setPasscode('');
      const code = getXErrorCode(error);
      if (code === 'xchat_invalid_passcode') {
        const left = getXChatGuessesRemaining(error);
        setXchatError(
          left === null
            ? 'X rejected the passcode. Check it in the X app before trying again — wrong attempts are limited.'
            : `X rejected the passcode. ${left} attempt${left === 1 ? '' : 's'} left for this account (shared with its XChat apps). Check it in the X app before trying again.`,
        );
      } else {
        setXchatError(
          (code && XCHAT_ERROR_MESSAGES[code]) ||
            getApiErrorMessage(error, 'Failed to enable XChat.'),
        );
      }
    } finally {
      setIsEnablingXChat(false);
    }
  };

  const confirmDisableXChat = (label: string): Promise<boolean> =>
    confirm({
      title: `Turn off XChat for ${label}`,
      description:
        'The stored XChat keys are deleted. New encrypted DMs will appear as locked messages until XChat is enabled again.',
      confirmLabel: 'Turn off',
      cancelLabel: 'Cancel',
    });

  const disableXChatFor = async (sourceId: string, label: string): Promise<void> => {
    await disableXChat(channelId, sourceId);
    refresh();
    toast.success(`XChat turned off for ${label}.`);
  };

  return (
    <MultiAccountDeskCard
      trackCategory={TRACK}
      provider='x'
      accounts={deskApps}
      isConnected={isConnected}
      noun={{ one: 'X account', many: 'X accounts' }}
      handlePrefix='@'
      accountSlug='x-account'
      disconnectAll={{
        title: 'Disconnect X integration',
        bullets: [
          'New mentions, replies and DMs will stop creating tickets immediately.',
          'Stored XChat keys are deleted and X tokens revoked.',
          'Existing tickets on this desk are kept.',
          'You can reconnect the same accounts later.',
        ],
        successMessage: 'X accounts disconnected. Existing tickets are kept.',
      }}
      disconnect={sourceId => disconnectXAccount(channelId, sourceId)}
      accountDisconnectBullets={() => [
        'New mentions, replies and DMs for this account stop creating tickets.',
        'Its stored XChat keys are deleted and its X tokens revoked.',
        'Existing tickets are kept; you can reconnect it later.',
      ]}
      errorMessage={xErrorMessage}
      onReconnect={(account, label) =>
        setConnectDialog({ mode: 'reconnect', sourceId: account.id, label })
      }
      onAdd={() => setConnectDialog({ mode: 'add' })}
      onChanged={refresh}
      accountDetails={account => {
        const status = statusById.get(account.id);
        const syncedAt = formatSyncedAt(status?.lastSyncedAt ?? null);
        return [
          status && (status.xchatEnabled ? 'XChat on' : 'XChat off — encrypted DMs show as locked'),
          syncedAt && `Last synced ${syncedAt}`,
        ];
      }}
      accountActions={(account, label, { busyKey, run }) => {
        const status = statusById.get(account.id);
        if (!account.isActive || !status) {
          return null;
        }
        return (
          <Button
            type='button'
            variant='outline'
            size='default'
            loading={busyKey === `xchat:${account.id}`}
            disabled={busyKey !== null}
            onClick={() => {
              if (!status.xchatEnabled) {
                openXChatDialog(account.id, label);
                return;
              }
              // Confirm first: the button only spins once the user has confirmed.
              void confirmDisableXChat(label).then(confirmed => {
                if (confirmed) {
                  void run(`xchat:${account.id}`, () => disableXChatFor(account.id, label));
                }
              });
            }}
            data-track-category={TRACK}
            data-track-name={status.xchatEnabled ? 'disable-xchat' : 'enable-xchat'}
          >
            {status.xchatEnabled ? <Lock size={14} /> : <LockOpen size={14} />}
            {status.xchatEnabled ? 'Turn off XChat' : 'Enable XChat'}
          </Button>
        );
      }}
      notice={
        <>
          <div className='flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3'>
            <div className='min-w-0'>
              <p className='text-sm font-medium text-foreground'>X app keys</p>
              <p className='text-xs text-muted-foreground'>
                Used by every account on this desk. Update them if you regenerate them in the X
                Developer Console.
              </p>
            </div>
            <Button
              type='button'
              variant='outline'
              size='default'
              onClick={openKeysDialog}
              data-track-category={TRACK}
              data-track-name='update-x-app-keys'
            >
              <KeyRound size={14} />
              Update keys
            </Button>
          </div>
          {accountsFailed && (
            <div className='flex items-center justify-between gap-3 rounded-md border border-border p-3 text-xs text-muted-foreground'>
              <span>Could not load XChat and sync status for these accounts.</span>
              <Button
                type='button'
                variant='outline'
                size='default'
                loading={accountsLoading}
                onClick={() => void refetchAccounts()}
                data-track-category={TRACK}
                data-track-name='retry-x-accounts'
              >
                Retry
              </Button>
            </div>
          )}
        </>
      }
    >
      <Dialog
        open={connectDialog !== null}
        onOpenChange={open => !open && setConnectDialog(null)}
        title={
          connectDialog?.mode === 'reconnect' ? `Reconnect ${connectDialog.label}` : 'Add X account'
        }
        description='Authorize an X account for this desk.'
      >
        <div className='flex flex-col gap-4 p-5'>
          <div>
            <h2 className='text-base font-semibold text-foreground'>
              {connectDialog?.mode === 'reconnect'
                ? `Reconnect ${connectDialog.label}`
                : 'Add X account'}
            </h2>
            <p className='mt-1 text-sm text-muted-foreground'>
              {connectDialog?.mode === 'reconnect'
                ? `Sign in to ${connectDialog.label} on x.com first — X authorizes whichever account is signed in.`
                : 'Sign in to the X account you want to add on x.com first — X authorizes whichever account is signed in.'}
            </p>
          </div>
          <div className='flex justify-end gap-2'>
            <Button
              size='lg'
              type='button'
              variant='outline'
              onClick={() => setConnectDialog(null)}
            >
              Cancel
            </Button>
            <Button
              size='lg'
              type='button'
              loading={isRedirecting}
              onClick={() => void handleContinueToX()}
              data-track-category={TRACK}
              data-track-name='continue-to-x'
            >
              Continue to X
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={isKeysDialogOpen}
        onOpenChange={open => !open && !isSavingKeys && closeKeysDialog()}
        title='Update X app keys'
        description='Replace the X app keys used by every account on this desk.'
      >
        <form
          className='flex flex-col gap-4 p-5'
          onSubmit={event => {
            event.preventDefault();
            void handleSaveKeys();
          }}
        >
          <div>
            <h2 className='text-base font-semibold text-foreground'>Update X app keys</h2>
            <p className='mt-1 text-sm text-muted-foreground'>
              The new keys replace the current ones for every account using this X app, on this desk
              and others in this workspace. Update them right after regenerating: an account whose X
              login renews before that is disconnected and must be reconnected. To switch to a
              different X app, disconnect all accounts on this desk first.
            </p>
          </div>
          <XAppKeysFields
            idPrefix='x-desk-keys'
            value={keys}
            onChange={setKeys}
            showSetupSteps={false}
            trackCategory={TRACK}
          />
          {keysError && <p className='text-xs text-destructive'>{keysError}</p>}
          <div className='flex justify-end gap-2'>
            <Button
              size='lg'
              type='button'
              variant='outline'
              disabled={isSavingKeys}
              onClick={closeKeysDialog}
            >
              Cancel
            </Button>
            <Button
              size='lg'
              type='submit'
              loading={isSavingKeys}
              disabled={!isXAppKeysComplete(keys)}
              data-track-category={TRACK}
              data-track-name='save-x-app-keys'
            >
              Update keys
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={xchatTarget !== null}
        onOpenChange={open => !open && closeXChatDialog()}
        title='Enable XChat'
        description='Read and reply to encrypted X chats on this desk.'
      >
        <form
          className='flex flex-col gap-4 p-5'
          onSubmit={event => {
            event.preventDefault();
            void handleEnableXChat();
          }}
        >
          <div>
            <h2 className='text-base font-semibold text-foreground'>
              Enable XChat for {xchatTarget?.label}
            </h2>
            <p className='mt-1 text-sm text-muted-foreground'>
              New X DMs are end-to-end encrypted. Enter this account&apos;s XChat passcode so the
              desk can read and answer them.
            </p>
          </div>
          <ul className='list-disc space-y-1 pl-4 text-xs text-muted-foreground'>
            <li>
              The passcode is used once to unlock the account&apos;s chat keys and is not stored.
            </li>
            <li>
              The unlocked keys are stored encrypted. Anyone with access to them could read this
              account&apos;s chats — turn XChat off here to delete them.
            </li>
            <li>
              X allows only a few wrong passcodes per account, shared with its own XChat apps. We
              try once and never retry.
            </li>
          </ul>
          <label htmlFor='x-chat-passcode' className='flex flex-col gap-1 text-sm text-foreground'>
            XChat passcode
            <Input
              size='lg'
              id='x-chat-passcode'
              type='password'
              value={passcode}
              onChange={event => setPasscode(event.target.value)}
              autoComplete='off'
              aria-invalid={Boolean(xchatError)}
              data-track-category={TRACK}
              data-track-name='edit-xchat-passcode'
            />
          </label>
          {xchatError && <p className='text-xs text-destructive'>{xchatError}</p>}
          <div className='flex justify-end gap-2'>
            <Button size='lg' type='button' variant='outline' onClick={closeXChatDialog}>
              Cancel
            </Button>
            <Button
              size='lg'
              type='submit'
              loading={isEnablingXChat}
              disabled={!passcode}
              data-track-category={TRACK}
              data-track-name='submit-xchat-passcode'
            >
              Enable XChat
            </Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog />
    </MultiAccountDeskCard>
  );
};
