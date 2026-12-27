import { ReactElement, useState } from 'react';
import { ANDROID_PACKAGE_NAME_PATTERN, SOCIAL_MEDIA_SOURCE_TYPE } from '@xyne/shared';
import { KeyRound, Plug, Plus, Trash2, Unplug } from 'lucide-react';
import { toast } from '@/utils/toast';
import {
  addGooglePlayApps,
  disconnectGooglePlayApp,
  disconnectSocialMediaDesk,
  reconnectGooglePlayApp,
  rotateGooglePlayCredentials,
} from '../../../services/clients/socialMediaDeskApi';
import {
  clearChannelConnectedEmailCache,
  useChannelIntegrationInfo,
} from '../../../hooks/useChannelConnectedEmail';
import { Dialog } from '../../ui/Dialog';
import Button from '../../ui/Button';
import Input from '../../ui/Input';
import { getApiErrorMessage } from '../../../utils/apiError';
import { DeskConnectionCard } from './DeskConnectionCard';
import {
  GooglePlayServiceAccountKeyInput,
  getServiceAccountEmail,
} from './GooglePlayServiceAccountKeyInput';

interface GooglePlayApplicationInput {
  id: string;
  displayName: string;
  packageName: string;
}

function createGooglePlayApplication(): GooglePlayApplicationInput {
  return { id: crypto.randomUUID(), displayName: '', packageName: '' };
}

interface SocialMediaDeskIntegrationCardProps {
  channelId: string;
  canManage: boolean;
}

export const SocialMediaDeskIntegrationCard = ({
  channelId,
  canManage,
}: SocialMediaDeskIntegrationCardProps): ReactElement | null => {
  const [showAddApps, setShowAddApps] = useState(false);
  const [applications, setApplications] = useState<GooglePlayApplicationInput[]>([
    createGooglePlayApplication(),
  ]);
  const [isAdding, setIsAdding] = useState(false);
  const [showReplaceKey, setShowReplaceKey] = useState(false);
  const [serviceAccountKey, setServiceAccountKey] = useState('');
  const [isReplacingKey, setIsReplacingKey] = useState(false);
  const [appAction, setAppAction] = useState<string | null>(null);
  const { isConnected, hasSource, sourceType, connectedLabel, deskApps } =
    useChannelIntegrationInfo(channelId);

  // Play-only by design: every action below is a Play key/package flow. App Store needs its own card.
  if (sourceType !== SOCIAL_MEDIA_SOURCE_TYPE.GOOGLE_PLAY || !hasSource) {
    return null;
  }
  if (!canManage) return null;

  const handleDisconnect = async (): Promise<void> => {
    try {
      await disconnectSocialMediaDesk(channelId);
      clearChannelConnectedEmailCache(channelId);
      toast.success('Google Play apps disconnected. Existing tickets are preserved.');
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to disconnect review source.'));
      throw error;
    }
  };

  const openReplaceKey = (): Promise<void> => {
    setServiceAccountKey('');
    setShowReplaceKey(true);
    return Promise.resolve();
  };

  const handleReplaceKey = async (): Promise<void> => {
    setIsReplacingKey(true);
    try {
      await rotateGooglePlayCredentials(channelId, serviceAccountKey);
      clearChannelConnectedEmailCache(channelId);
      setShowReplaceKey(false);
      setServiceAccountKey('');
      toast.success('Google Play service account key replaced.');
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to replace the key.'));
    } finally {
      setIsReplacingKey(false);
    }
  };

  const handleAppConnection = async (sourceId: string, reconnect: boolean): Promise<void> => {
    setAppAction(`${reconnect ? 'reconnect' : 'disconnect'}:${sourceId}`);
    try {
      if (reconnect) {
        await reconnectGooglePlayApp(channelId, sourceId);
      } else {
        await disconnectGooglePlayApp(channelId, sourceId);
      }
      clearChannelConnectedEmailCache(channelId);
      toast.success(reconnect ? 'Google Play app reconnected.' : 'Google Play app disconnected.');
    } catch (error) {
      toast.error(
        getApiErrorMessage(
          error,
          `Failed to ${reconnect ? 'reconnect' : 'disconnect'} Google Play app.`,
        ),
      );
    } finally {
      setAppAction(null);
    }
  };

  const updateApplication = (
    index: number,
    field: keyof GooglePlayApplicationInput,
    value: string,
  ): void => {
    setApplications(current =>
      current.map((application, applicationIndex) =>
        applicationIndex === index ? { ...application, [field]: value } : application,
      ),
    );
  };

  const normalizedApplications = applications.map(application => ({
    displayName: application.displayName.trim(),
    packageName: application.packageName.trim(),
  }));
  const packageNames = normalizedApplications.map(application => application.packageName);
  const nonEmptyPackageNames = packageNames.filter(Boolean);
  const hasDuplicatePackageNames =
    new Set(nonEmptyPackageNames).size !== nonEmptyPackageNames.length;
  const canAdd =
    normalizedApplications.length > 0 &&
    normalizedApplications.every(
      application =>
        application.displayName.length > 0 &&
        ANDROID_PACKAGE_NAME_PATTERN.test(application.packageName),
    ) &&
    !hasDuplicatePackageNames;

  const handleAddApplications = async (): Promise<void> => {
    if (!canAdd || isAdding) return;
    setIsAdding(true);
    try {
      const result = await addGooglePlayApps(channelId, {
        applications: normalizedApplications,
      });
      setShowAddApps(false);
      setApplications([createGooglePlayApplication()]);
      clearChannelConnectedEmailCache(channelId);
      toast.success(
        `${result.added} Google Play app${result.added === 1 ? '' : 's'} added successfully.`,
      );
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to add Google Play applications.'));
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <div className='flex flex-col gap-3'>
      <DeskConnectionCard
        label='Connected Google Play apps'
        value={connectedLabel}
        isConnected={isConnected}
        onDisconnect={handleDisconnect}
        onReconnect={openReplaceKey}
        reconnectLabel='Replace key'
        disconnectTitle='Disconnect review integration'
        disconnectPrompt='Disconnect all Google Play apps from this desk?'
        disconnectBullets={[
          'New reviews will stop creating tickets.',
          'Replies from this desk will stop.',
          'Existing review tickets and analytics are kept.',
          'You can reconnect this source later.',
        ]}
        trackCategory='social-media-desk-integration'
        provider='google_play'
      />

      <div className='flex flex-col gap-2'>
        {deskApps.map(app => {
          const connectionAction = `${app.isActive ? 'disconnect' : 'reconnect'}:${app.id}`;
          return (
            <div
              key={app.id}
              className='flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3'
            >
              <div className='min-w-0'>
                <p className='truncate text-sm font-medium text-foreground'>{app.displayName}</p>
                <p className='truncate text-xs text-muted-foreground'>
                  {app.externalIdentifier ?? 'Package name unavailable'} ·{' '}
                  {app.isActive ? 'Connected' : 'Disconnected'}
                </p>
              </div>
              <div className='shrink-0'>
                <Button
                  type='button'
                  variant='outline'
                  size='default'
                  loading={appAction === connectionAction}
                  disabled={appAction !== null}
                  onClick={() => void handleAppConnection(app.id, !app.isActive)}
                  data-track-category='social-media-desk-integration'
                  data-track-name='toggle-google-play-app-connection'
                >
                  {app.isActive ? <Unplug size={14} /> : <Plug size={14} />}
                  {app.isActive ? 'Disconnect' : 'Reconnect'}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {isConnected && (
        <div className='flex flex-wrap gap-2'>
          <Button
            type='button'
            variant='outline'
            size='default'
            onClick={() => {
              setApplications([createGooglePlayApplication()]);
              setShowAddApps(true);
            }}
            data-track-category='social-media-desk-integration'
            data-track-name='add-google-play-apps'
          >
            <Plus size={14} />
            Add Google Play apps
          </Button>
          <Button
            type='button'
            variant='outline'
            size='default'
            onClick={() => void openReplaceKey()}
            data-track-category='social-media-desk-integration'
            data-track-name='replace-google-play-key'
          >
            <KeyRound size={14} />
            Replace key
          </Button>
        </div>
      )}

      <Dialog
        open={showAddApps}
        onOpenChange={setShowAddApps}
        title='Add Google Play apps'
        description='Connect additional Google Play applications to this desk.'
      >
        <div className='flex flex-col gap-4 p-5'>
          <div>
            <h2 className='text-base font-semibold text-foreground'>Add Google Play apps</h2>
            <p className='mt-1 text-sm text-muted-foreground'>
              Reviews from these apps will create tickets in this desk.
            </p>
          </div>

          <div className='flex max-h-80 flex-col gap-3 overflow-y-auto'>
            {applications.map((application, index) => (
              <div
                key={application.id}
                className='grid grid-cols-[1fr_1fr_auto] items-end gap-2 rounded-md border border-border p-3'
              >
                <label
                  htmlFor={`google-play-app-name-${index}`}
                  className='flex flex-col gap-1 text-xs text-muted-foreground'
                >
                  App name
                  <Input
                    size='lg'
                    id={`google-play-app-name-${index}`}
                    value={application.displayName}
                    onChange={event => updateApplication(index, 'displayName', event.target.value)}
                    data-track-category='social-media-desk-integration'
                    data-track-name='app-name-input'
                    placeholder='My Android app'
                    maxLength={120}
                  />
                </label>
                <label
                  htmlFor={`google-play-package-name-${index}`}
                  className='flex flex-col gap-1 text-xs text-muted-foreground'
                >
                  Package name
                  <Input
                    size='lg'
                    id={`google-play-package-name-${index}`}
                    value={application.packageName}
                    onChange={event => updateApplication(index, 'packageName', event.target.value)}
                    data-track-category='social-media-desk-integration'
                    data-track-name='package-name-input'
                    placeholder='com.example.app'
                    aria-invalid={
                      application.packageName.length > 0 &&
                      !ANDROID_PACKAGE_NAME_PATTERN.test(application.packageName.trim())
                    }
                  />
                </label>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  aria-label={`Remove application ${index + 1}`}
                  disabled={applications.length === 1}
                  onClick={() =>
                    setApplications(current =>
                      current.filter((_, applicationIndex) => applicationIndex !== index),
                    )
                  }
                  data-track-category='social-media-desk-integration'
                  data-track-name='remove-app-row'
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
          </div>

          {hasDuplicatePackageNames && (
            <p className='text-xs text-destructive'>Package names must be unique.</p>
          )}

          <div className='flex items-center justify-between gap-3'>
            <Button
              type='button'
              variant='ghost'
              size='default'
              disabled={applications.length >= 20}
              onClick={() =>
                setApplications(current => [...current, createGooglePlayApplication()])
              }
              data-track-category='social-media-desk-integration'
              data-track-name='add-app-row'
            >
              <Plus size={14} />
              Add another
            </Button>
            <div className='flex gap-2'>
              <Button
                type='button'
                variant='secondary'
                size='default'
                disabled={isAdding}
                onClick={() => setShowAddApps(false)}
                data-track-category='social-media-desk-integration'
                data-track-name='cancel-add-apps'
              >
                Cancel
              </Button>
              <Button
                type='button'
                size='default'
                loading={isAdding}
                disabled={!canAdd}
                onClick={() => void handleAddApplications()}
                data-track-category='social-media-desk-integration'
                data-track-name='submit-add-apps'
              >
                Add apps
              </Button>
            </div>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={showReplaceKey}
        onOpenChange={open => {
          setShowReplaceKey(open);
          if (!open) setServiceAccountKey('');
        }}
        title='Replace service account key'
        description='Upload a new key. It is verified against every app on this desk before it is stored.'
      >
        <div className='flex flex-col gap-3 p-5'>
          <GooglePlayServiceAccountKeyInput
            id='google-play-replace-service-account-key'
            value={serviceAccountKey}
            onChange={setServiceAccountKey}
            trackCategory='social-media-desk-integration'
          />
          <div className='flex justify-end gap-2'>
            <Button
              size='lg'
              type='button'
              variant='outline'
              onClick={() => setShowReplaceKey(false)}
            >
              Cancel
            </Button>
            <Button
              size='lg'
              type='button'
              loading={isReplacingKey}
              disabled={!getServiceAccountEmail(serviceAccountKey)}
              onClick={() => void handleReplaceKey()}
            >
              Replace key
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
};
