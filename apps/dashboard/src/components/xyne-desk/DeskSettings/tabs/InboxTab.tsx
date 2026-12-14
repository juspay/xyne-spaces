import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Plus, X, Check, Pencil, Trash2 } from 'lucide-react';
import {
  ChannelType,
  FormContextType,
  FormEntityType,
  MAX_DUPLICATE_SCOPE_FIELDS,
  type EmailSignature,
} from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';
import { toast } from 'sonner';
import Avatar from '../../../ui/Avatar/Avatar';
import { UserSelector } from '../../../Tickets/CreateTicketModal/UserSelector';
import { DeskIntegrationCard } from '../../DeskIntegrationCard/DeskIntegrationCard';
import { SocialMediaDeskIntegrationCard } from '../../DeskIntegrationCard/SocialMediaDeskIntegrationCard';
import { AppStoreDeskIntegrationCard } from '../../DeskIntegrationCard/AppStoreDeskIntegrationCard';
import { MetaDeskIntegrationCard } from '../../DeskIntegrationCard/MetaDeskIntegrationCard';
import { XDeskIntegrationCard } from '../../DeskIntegrationCard/XDeskIntegrationCard';
import { ConnectedAppsSection } from '../ConnectedAppsSection';
import { ConnectedSlackSection } from '../ConnectedSlackSection';
import { ConnectedChannelsDeskAppSection } from '../ConnectedChannelsDeskAppSection';
import { InlineSignatureEditor } from '../InlineSignatureEditor';
import { Switch } from '../../../ui/Switch';
import { SearchableMultiSelect } from '../../../ui/SearchableMultiSelect/SearchableMultiSelect';
import { matchesUserQuery } from '../../../../utils/userDisplayName';
import { useChannelApps } from '../../../../hooks/useChannelApps';
import { useCachedQuery } from '../../../../hooks/useCachedQuery';
import { useUsers } from '../../../../hooks/useUsers';
import { useZero } from '../../../../hooks/useZero';
import { mutators } from '../../../../zero/mutators';
import { queries } from '../../../../zero/queries';
import { resolveDisplayFormFields } from '../../../../utils/board/resolveDisplayFormFields';
import { getIconForFieldType } from '../../../Tickets/TicketFilters/fieldTypeIcons';
import type { useDeskSettingsForm } from '../useDeskSettingsForm';
import {
  DUPLICATE_LOOKBACK_CUSTOM_MAX_DAYS,
  DUPLICATE_LOOKBACK_CUSTOM_MIN_DAYS,
  DUPLICATE_LOOKBACK_PRESETS,
} from '../constants';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import SignatureIcon from '../../../icons/SignatureIcon';

type DeskSettingsForm = ReturnType<typeof useDeskSettingsForm>;

/** Matches `EmailComposer` — when not `'false'`, default signature is auto-appended to replies. */
export const SIGNATURE_AUTO_APPEND_STORAGE_KEY = 'signature-auto-append-enabled';

/** Max CC picker rows — avoids rendering unbounded user lists in large orgs. */
const CC_USER_RESULT_LIMIT = 50;

/** Every section that can appear in the Inbox tab, in render order. */
type InboxSectionId =
  | 'emailConnection'
  | 'socialConnections'
  | 'channelsDeskApp'
  | 'connectedApps'
  | 'connectedSlack'
  | 'inboxOwner'
  | 'sendAsAlias'
  | 'dlAliases'
  | 'defaultCc'
  | 'appWebhookDelivery'
  | 'twoStepSend'
  | 'autoMergeEmails'
  | 'duplicateDetection'
  | 'signatures';

/**
 * Sections rendered per desk channel type — the single source of truth for what the
 * Inbox tab shows. Email-only settings (alias, DL, CC, signatures, send behaviour)
 * stay on EMAIL desks; generic desk settings (owner, duplicate detection) show
 * everywhere; app/Slack connections are 1:N per desk and available on every desk
 * type except CHANNELS, which is fed only by its own service-account app.
 * `appWebhookDelivery` is additionally gated at render time: it only shows on APP
 * desks or desks that already have apps connected.
 */
const INBOX_SECTIONS_BY_CHANNEL_TYPE: Record<ChannelType, readonly InboxSectionId[]> = {
  [ChannelType.EMAIL]: [
    'emailConnection',
    'connectedApps',
    'connectedSlack',
    'inboxOwner',
    'sendAsAlias',
    'dlAliases',
    'defaultCc',
    'appWebhookDelivery',
    'twoStepSend',
    'autoMergeEmails',
    'duplicateDetection',
    'signatures',
  ],
  [ChannelType.SLACK]: [
    'connectedApps',
    'connectedSlack',
    'inboxOwner',
    'appWebhookDelivery',
    'duplicateDetection',
  ],
  [ChannelType.APP]: [
    'connectedApps',
    'connectedSlack',
    'inboxOwner',
    'appWebhookDelivery',
    'duplicateDetection',
  ],
  [ChannelType.CALL]: [
    'connectedApps',
    'connectedSlack',
    'inboxOwner',
    'appWebhookDelivery',
    'duplicateDetection',
  ],
  [ChannelType.SOCIAL_MEDIA]: [
    'socialConnections',
    'connectedApps',
    'connectedSlack',
    'inboxOwner',
    'appWebhookDelivery',
    'duplicateDetection',
  ],
  [ChannelType.CHANNELS]: [
    'channelsDeskApp',
    'inboxOwner',
    'appWebhookDelivery',
    'duplicateDetection',
  ],
  // Non-desk channel types never open the Desk Settings Inbox tab, but Record
  // requires every key — empty lists keep the lookup exhaustive and safe.
  [ChannelType.DEFAULT]: [],
  [ChannelType.SUPPORT]: [],
  [ChannelType.SDLC]: [],
};

function filterUsersByQuery(
  users: ReadonlyArray<{ id: string; name: string; email: string; displayName?: string | null }>,
  query: string,
) {
  if (!query.trim()) return [];
  return users.filter(u => matchesUserQuery(u, query));
}

interface InboxTabProps {
  channelId: string;
  form: DeskSettingsForm;
  signatures: EmailSignature[] | undefined;
}

export const InboxTab: React.FC<InboxTabProps> = ({ channelId, form, signatures }) => {
  const allUsers = useUsers();
  const zero = useZero();
  const {
    canManage,
    isEmail,
    isApp,
    isSocial,
    isCall,
    isChannelsDesk,
    isDeskChannel,
    ownerId,
    setOwner,
    sendAsAlias,
    setSendAsAlias,
    sendAsAliasError,
    isDl,
    dlEmail,
    dlAliases,
    setDlAliases,
    ccEmails,
    setCcEmails,
    twoStepSend,
    setTwoStepSend,
    autoMergeEmails,
    setAutoMergeEmails,
    appWebhookDeliveryEnabled,
    setAppWebhookDeliveryEnabled,
    duplicateDetectionEnabled,
    setDuplicateDetectionEnabled,
    duplicateScopeFieldIds,
    setDuplicateScopeFieldIds,
    duplicateLookbackDays,
    setDuplicateLookbackDays,
    boardId,
  } = form;

  // Custom when the saved window matches no preset, or once picked — it then sticks even
  // if the typed number happens to match a preset.
  const [lookbackCustomPicked, setLookbackCustom] = useState(false);
  useEffect(() => setLookbackCustom(false), [channelId]);
  const lookbackCustom =
    lookbackCustomPicked ||
    !DUPLICATE_LOOKBACK_PRESETS.some(preset => preset.days === duplicateLookbackDays);
  const lookbackSelectValue = lookbackCustom ? 'custom' : String(duplicateLookbackDays);
  // The custom box edits text and only commits a clamped number on blur, so clearing it
  // to type a new value doesn't snap to the minimum or auto-save every keystroke.
  const [lookbackDaysInput, setLookbackDaysInput] = useState(String(duplicateLookbackDays));
  useEffect(() => setLookbackDaysInput(String(duplicateLookbackDays)), [duplicateLookbackDays]);
  const commitLookbackDaysInput = (): void => {
    const parsed = parseInt(lookbackDaysInput, 10);
    const days = Number.isNaN(parsed)
      ? duplicateLookbackDays
      : Math.max(
          DUPLICATE_LOOKBACK_CUSTOM_MIN_DAYS,
          Math.min(DUPLICATE_LOOKBACK_CUSTOM_MAX_DAYS, parsed),
        );
    setLookbackDaysInput(String(days));
    if (days !== duplicateLookbackDays) setDuplicateLookbackDays(days);
  };
  const [ccInputValue, setCcInputValue] = useState('');
  const [dlAliasInput, setDlAliasInput] = useState('');
  const commitDlAlias = (): boolean => {
    const candidate = dlAliasInput.trim().toLowerCase();
    if (!candidate) return true;
    if (!/^[^\s@,()]+@[^\s@,()]+\.[^\s@,()]+$/.test(candidate)) return false;
    if (candidate !== dlEmail?.trim().toLowerCase() && !dlAliases.includes(candidate)) {
      setDlAliases(prev => [...prev, candidate]);
    }
    setDlAliasInput('');
    return true;
  };
  const [ccHighlightIndex, setCcHighlightIndex] = useState(0);
  const [signatureModalOpen, setSignatureModalOpen] = useState(false);
  const [editingSignature, setEditingSignature] = useState<EmailSignature | undefined>();
  const [signatureAutoAppendEnabled, setSignatureAutoAppendEnabled] = useState(
    () => localStorage.getItem(SIGNATURE_AUTO_APPEND_STORAGE_KEY) !== 'false',
  );
  const signatureModalRef = useRef<HTMLDivElement>(null);

  // Webhook delivery is a per-channel preference that now applies to any desk
  // carrying app bindings, not just ChannelType.APP. Keep it visible on APP desks
  // even before the first connect so the pre-existing control never disappears.
  const { data: connectedApps } = useChannelApps(channelId, isDeskChannel && canManage);
  const showAppWebhookDelivery = isApp || (connectedApps?.length ?? 0) > 0;

  const [scopeFieldPickerOpen, setScopeFieldPickerOpen] = useState(false);
  // The board's ticket form, not the project's global fields: a legacy form's fields have
  // no GlobalField id, so project-wide options would offer keys the backend can't resolve.
  const [scopeFieldsMapping, scopeFieldsDetails] = useCachedQuery(
    queries.getFormMappingByContextId({
      contextId: boardId || 'nonexistent',
      contextType: FormContextType.BOARD,
      entityType: FormEntityType.TICKET,
    }),
    { enabled: isDeskChannel && !!boardId },
  );
  const scopedFields = useMemo(
    () =>
      scopeFieldsMapping?.formFields
        ? resolveDisplayFormFields(scopeFieldsMapping.formId, [...scopeFieldsMapping.formFields])
        : [],
    [scopeFieldsMapping?.formFields, scopeFieldsMapping?.formId],
  );
  // Chips come from the saved config, not the field list, so a deleted field still gets a
  // chip to remove rather than a stranded id that counts toward the cap forever.
  const scopeFieldById = useMemo(
    () => new Map(scopedFields.map(field => [field.id, field])),
    [scopedFields],
  );
  const selectedDuplicateScopeFields = duplicateScopeFieldIds.map(id => ({
    id,
    field: scopeFieldById.get(id),
  }));
  // No board and an unlanded sync both leave scopedFields empty, so nothing calls a saved
  // field deleted until the result is complete.
  const scopeFieldsResolved = !!boardId && scopeFieldsDetails.type === 'complete';
  const hasUnresolvedScopeField =
    scopeFieldsResolved && selectedDuplicateScopeFields.some(entry => !entry.field);
  const duplicateScopeFieldCapReached = duplicateScopeFieldIds.length >= MAX_DUPLICATE_SCOPE_FIELDS;

  useEffect(() => {
    if (signatureModalOpen) {
      signatureModalRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [signatureModalOpen]);

  const addCcEmail = (email: string) => {
    if (!email || ccEmails.includes(email)) return;
    setCcEmails(prev => [...prev, email]);
    setCcInputValue('');
    setCcHighlightIndex(0);
  };

  const ccUserMatches = filterUsersByQuery(allUsers ?? [], ccInputValue);
  const ccUserMatchesVisible = ccUserMatches.slice(0, CC_USER_RESULT_LIMIT);
  const ccUserMatchesTruncated = ccUserMatches.length > CC_USER_RESULT_LIMIT;

  // Resolve the channel type from the form's type flags to key the section matrix.
  const channelTypeKey = isEmail
    ? ChannelType.EMAIL
    : isChannelsDesk
      ? ChannelType.CHANNELS
      : isSocial
        ? ChannelType.SOCIAL_MEDIA
        : isApp
          ? ChannelType.APP
          : isCall
            ? ChannelType.CALL
            : ChannelType.SLACK; // the only remaining desk channel type
  const sections = new Set(
    isDeskChannel ? (INBOX_SECTIONS_BY_CHANNEL_TYPE[channelTypeKey] ?? []) : [],
  );
  const showSection = (id: InboxSectionId): boolean => sections.has(id);

  return (
    <>
      {showSection('emailConnection') && (
        <DeskIntegrationCard channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <SocialMediaDeskIntegrationCard channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <AppStoreDeskIntegrationCard channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <MetaDeskIntegrationCard provider='instagram' channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <MetaDeskIntegrationCard provider='facebook' channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <MetaDeskIntegrationCard provider='linkedin' channelId={channelId} canManage={canManage} />
      )}
      {showSection('socialConnections') && (
        <XDeskIntegrationCard channelId={channelId} canManage={canManage} />
      )}
      {showSection('channelsDeskApp') && (
        <ConnectedChannelsDeskAppSection channelId={channelId} canManage={canManage} />
      )}
      {/* Apps and Slack are 1:N per desk — the section components additionally hide
          themselves for non-managers, and a Channels desk is fed only by its app's
          channels, so it gets neither. */}
      {showSection('connectedApps') && (
        <ConnectedAppsSection channelId={channelId} canManage={canManage} />
      )}
      {showSection('connectedSlack') && (
        <ConnectedSlackSection channelId={channelId} canManage={canManage} />
      )}

      {showSection('inboxOwner') && (
        <div className='flex flex-col gap-[16px]'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Inbox Owner</div>
            <div className='text-desk-helper'>
              {isEmail
                ? 'This user will be used to create email tickets in this channel'
                : 'This user will be used to create tickets in this channel'}
            </div>
          </div>
          <fieldset
            disabled={!canManage}
            className={`w-full max-w-[300px] border-0 p-0 m-0 min-w-0 ${!canManage ? 'opacity-50' : ''}`}
          >
            <UserSelector
              selectedUserId={ownerId || null}
              onUserSelect={userId => {
                if (userId) setOwner(userId);
              }}
              channelId={channelId}
            />
          </fieldset>
        </div>
      )}

      {showSection('sendAsAlias') && (
        <div className='flex flex-col gap-[16px]'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Send-as alias</div>
            <div className='text-desk-helper w-full max-w-[500px]'>
              {canManage ? (
                <>
                  Use this as the From address for outbound replies. Ideal for aliases like
                  support@yourcompany.com. Leave blank to use the connected mailbox.
                </>
              ) : (
                <>
                  Outbound replies on this desk are sent from this address. Only the desk owner or a
                  channel admin can change it.
                </>
              )}
            </div>
          </div>
          <input
            type='text'
            value={sendAsAlias}
            onChange={e => setSendAsAlias(e.target.value)}
            placeholder='support@yourcompany.com'
            readOnly={!canManage}
            disabled={!canManage}
            aria-invalid={!!sendAsAliasError}
            className={`h-[36px] w-full max-w-[300px] rounded-[10px] border bg-background px-[14px] py-[10px] text-sm text-foreground placeholder:text-muted-foreground shadow-xs focus:outline-hidden focus:ring-1 disabled:cursor-not-allowed disabled:opacity-50 read-only:cursor-default read-only:bg-muted/40 read-only:focus:ring-0 ${
              sendAsAliasError
                ? 'border-red-500 focus:ring-red-500'
                : 'border-border focus:ring-desk-accent'
            }`}
            data-track-category='DeskSettings'
            data-track-name='SendAsAliasInput'
          />
          {sendAsAliasError && (
            <p className='text-[12px] leading-[120%] text-red-500'>{sendAsAliasError}</p>
          )}
        </div>
      )}

      {showSection('dlAliases') && isDl && (
        <div className='flex flex-col gap-[16px]'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Additional inbound addresses</div>
            <div className='text-desk-helper w-full max-w-[500px]'>
              Mail addressed to any of these also lands in this desk. Add domain aliases of{' '}
              {dlEmail ?? 'the distribution list'} — mail sent to an alias keeps the alias in its To
              header, so it is not matched otherwise. Replies still go out from{' '}
              {dlEmail ?? 'the distribution list'}.
            </div>
          </div>
          <div
            className={`flex w-full max-w-[500px] flex-wrap items-center gap-1.5 rounded-[10px] border border-border bg-background p-[6px] text-sm shadow-xs focus-within:ring-1 focus-within:ring-desk-accent ${
              !canManage ? 'cursor-not-allowed bg-muted/40 opacity-60' : ''
            }`}
          >
            {dlAliases.map((alias, idx) => (
              <div
                key={`${alias}-${idx}`}
                className='inline-flex shrink-0 items-center gap-[4px] whitespace-nowrap rounded-[6px] bg-desk-accent-subtle py-[2px] pl-[6px] pr-[4px]'
              >
                <span className='text-[13px] font-medium leading-[18px] tracking-[-0.2px] text-desk-accent-foreground'>
                  {alias}
                </span>
                <button
                  type='button'
                  onClick={() => setDlAliases(prev => prev.filter((_, i) => i !== idx))}
                  disabled={!canManage}
                  className='text-desk-accent-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50'
                  data-track-category='DeskSettings'
                  data-track-name='RemoveDlAlias'
                  aria-label={`Remove ${alias}`}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
            <input
              type='text'
              value={dlAliasInput}
              onChange={e => setDlAliasInput(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Enter' && e.key !== ',' && e.key !== 'Tab') return;
                if (!dlAliasInput.trim()) return;
                e.preventDefault();
                if (!commitDlAlias()) toast.error('Enter a valid email address');
              }}
              onBlur={() => commitDlAlias()}
              placeholder={dlAliases.length === 0 ? 'support.global@yourcompany.io' : ''}
              readOnly={!canManage}
              disabled={!canManage}
              className='h-[24px] min-w-[180px] flex-1 border-0 bg-transparent px-[6px] text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden disabled:cursor-not-allowed'
              data-track-category='DeskSettings'
              data-track-name='DlAliasInput'
            />
          </div>
        </div>
      )}

      {showSection('defaultCc') && (
        <div className='flex flex-col gap-[16px]'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Default CC</div>
            <div className='text-desk-helper'>
              Pre-fill CC recipients for new emails from this desk.
            </div>
          </div>
          <div className='relative'>
            <div
              className={`flex w-full items-center gap-1.5 overflow-x-auto rounded-[10px] border border-border bg-background p-[6px] text-sm shadow-xs scrollbar-none focus-within:ring-1 focus-within:ring-desk-accent ${
                !canManage ? 'cursor-not-allowed bg-muted/40 opacity-60' : ''
              }`}
            >
              {ccEmails.map((email, idx) => (
                <div
                  key={`${email}-${idx}`}
                  className='inline-flex shrink-0 items-center gap-[4px] whitespace-nowrap rounded-[6px] bg-desk-accent-subtle py-[2px] pl-[6px] pr-[4px]'
                >
                  <span className='text-[13px] font-medium leading-[18px] tracking-[-0.2px] text-desk-accent-foreground font-medium'>
                    {email}
                  </span>
                  <button
                    type='button'
                    onClick={() => setCcEmails(prev => prev.filter((_, i) => i !== idx))}
                    disabled={!canManage}
                    className='text-desk-accent-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50'
                    data-track-category='DeskSettings'
                    data-track-name='RemoveCcEmail'
                    aria-label={`Remove ${email}`}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              <input
                type='text'
                value={ccInputValue}
                onChange={e => {
                  setCcInputValue(e.target.value);
                  setCcHighlightIndex(0);
                }}
                data-track-category='DeskSettings'
                data-track-name='CcEmailInput'
                onKeyDown={e => {
                  const hasDropdown = ccInputValue.length >= 1 && ccUserMatchesVisible.length > 0;

                  if (hasDropdown && e.key === 'ArrowDown') {
                    e.preventDefault();
                    setCcHighlightIndex(i => Math.min(i + 1, ccUserMatchesVisible.length - 1));
                    return;
                  }
                  if (hasDropdown && e.key === 'ArrowUp') {
                    e.preventDefault();
                    setCcHighlightIndex(i => Math.max(i - 1, 0));
                    return;
                  }
                  if (hasDropdown && e.key === 'Enter') {
                    e.preventDefault();
                    const user = ccUserMatchesVisible[ccHighlightIndex];
                    if (user) addCcEmail(user.email);
                    return;
                  }
                  if (e.key === 'Enter' || e.key === ' ' || e.key === ',') {
                    e.preventDefault();
                    addCcEmail(ccInputValue.trim());
                  }
                  if (e.key === 'Backspace' && ccInputValue === '' && ccEmails.length > 0) {
                    setCcEmails(prev => prev.slice(0, -1));
                  }
                }}
                placeholder={ccEmails.length === 0 ? 'Add email recipients' : ''}
                readOnly={!canManage}
                disabled={!canManage}
                className='min-w-[80px] flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-desk-helper disabled:cursor-not-allowed'
              />
            </div>

            {ccInputValue.length >= 1 && (
              <div className='absolute left-0 top-full z-10 mt-1.5 w-full max-w-[468px] rounded-[12px] border border-border bg-background shadow-md max-h-[200px] overflow-y-auto py-1'>
                {ccUserMatchesVisible.map((user, idx) => {
                  const isSelected = ccEmails.includes(user.email);
                  const isHighlighted = idx === ccHighlightIndex;
                  return (
                    <button
                      key={user.id}
                      type='button'
                      className={`flex w-full items-center gap-2.5 rounded-[8px] px-3 py-2 text-left transition-colors ${
                        isHighlighted ? 'bg-muted/60' : 'hover:bg-muted/60'
                      }`}
                      data-track-category='DeskSettings'
                      data-track-name='SelectCcUser'
                      onMouseEnter={() => setCcHighlightIndex(idx)}
                      onClick={() => {
                        if (!isSelected) addCcEmail(user.email);
                      }}
                    >
                      <Avatar
                        userId={user.id}
                        size='sm'
                        showActiveStatus={false}
                        className='size-6! shrink-0 rounded-full!'
                      />
                      <span className='min-w-0 flex-1 truncate text-[13px] leading-[18px]'>
                        <span className='font-medium text-foreground'>{user.name}</span>
                        {user.email && <span className='text-desk-helper'> · {user.email}</span>}
                      </span>
                      {isSelected && <Check size={16} className='shrink-0 text-foreground' />}
                    </button>
                  );
                })}
                {ccUserMatches.length === 0 && (
                  <div className='px-3 py-2 text-[13px] text-desk-helper italic'>
                    No matching users
                  </div>
                )}
                {ccUserMatchesTruncated && (
                  <div className='px-3 py-2 text-xs text-desk-helper'>
                    {ccUserMatches.length - CC_USER_RESULT_LIMIT} more results — type to refine
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {showSection('appWebhookDelivery') && showAppWebhookDelivery && (
        <div className='flex items-start justify-between gap-4'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Send replies to app webhook</div>
            <div className='text-desk-helper w-full max-w-[500px]'>
              Forward every reply to the app webhook, and accept the reply only once the webhook
              responds with 200. Turn this off if the app does not consume replies.
            </div>
          </div>
          <Switch
            variant='desk'
            checked={appWebhookDeliveryEnabled}
            onCheckedChange={setAppWebhookDeliveryEnabled}
            disabled={!canManage}
            aria-label='Toggle sending replies to the app webhook'
          />
        </div>
      )}

      {showSection('twoStepSend') && (
        <div className='flex items-start justify-between gap-4'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Two-step send</div>
            <div className='text-desk-helper w-full max-w-[500px]'>
              Show a review step before an email is sent. When on, clicking Send opens a
              confirmation card so you can double-check recipients and content before it goes out.
            </div>
          </div>
          <Switch
            variant='desk'
            checked={twoStepSend}
            onCheckedChange={setTwoStepSend}
            disabled={!canManage}
            aria-label='Toggle two-step send'
          />
        </div>
      )}

      {showSection('autoMergeEmails') && (
        <div className='flex items-start justify-between gap-4'>
          <div className='flex flex-col gap-[4px]'>
            <div className='text-desk-label'>Auto-merge similar emails</div>
            <div className='text-desk-helper w-full max-w-[500px]'>
              Merge emails with the same subject and sender into one ticket, or create separate
              tickets for each thread.
            </div>
          </div>
          <Switch
            variant='desk'
            checked={autoMergeEmails}
            onCheckedChange={setAutoMergeEmails}
            disabled={!canManage}
            aria-label='Toggle auto-merge similar emails'
          />
        </div>
      )}

      {showSection('duplicateDetection') && (
        <div className='flex flex-col gap-[16px]'>
          <div className='flex items-start justify-between gap-4'>
            <div className='flex flex-col gap-[4px]'>
              <div className='text-desk-label'>Limit duplicate detection by field</div>
              <div className='text-desk-helper w-full max-w-[500px]'>
                Possible-duplicate matching runs only when this is on, and only against tickets
                sharing the selected fields. A ticket without a value for a selected field is not
                checked. Select up to {MAX_DUPLICATE_SCOPE_FIELDS} fields.
              </div>
            </div>
            <Switch
              variant='desk'
              checked={duplicateDetectionEnabled}
              onCheckedChange={setDuplicateDetectionEnabled}
              disabled={!canManage}
              aria-label='Toggle limiting duplicate detection by field'
            />
          </div>

          <div className='flex flex-col gap-[8px]'>
            <div className='flex flex-col gap-[4px]'>
              <div className='text-desk-label'>Duplicate detection window</div>
              <div className='text-desk-helper w-full max-w-[500px]'>
                A ticket is compared against tickets created within this window before it. The check
                runs only when &quot;Limit duplicate detection by field&quot; is on — when a ticket
                is created and again when it is opened.
              </div>
            </div>
            <div className='flex flex-wrap items-center gap-2'>
              <Select
                value={lookbackSelectValue}
                onValueChange={value => {
                  if (value === 'custom') {
                    setLookbackCustom(true);
                    // Start from the current window, or a month when it was all time.
                    if (duplicateLookbackDays === 0) setDuplicateLookbackDays(30);
                    return;
                  }
                  setLookbackCustom(false);
                  setDuplicateLookbackDays(Number(value));
                }}
                disabled={!canManage || !duplicateDetectionEnabled}
              >
                <SelectTrigger
                  size='sm'
                  className='w-[180px]'
                  aria-label='Duplicate detection window'
                  data-track-category='DeskSettings'
                  data-track-name='SelectDuplicateLookback'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DUPLICATE_LOOKBACK_PRESETS.map(preset => (
                    <SelectItem key={preset.days} value={String(preset.days)}>
                      {preset.label}
                    </SelectItem>
                  ))}
                  <SelectItem value='custom'>Custom</SelectItem>
                </SelectContent>
              </Select>
              {lookbackCustom && (
                <div className='flex items-center gap-2'>
                  <span className='text-sm text-desk-muted'>Last</span>
                  <input
                    type='number'
                    min={DUPLICATE_LOOKBACK_CUSTOM_MIN_DAYS}
                    max={DUPLICATE_LOOKBACK_CUSTOM_MAX_DAYS}
                    value={lookbackDaysInput}
                    onChange={e => setLookbackDaysInput(e.target.value)}
                    onBlur={commitLookbackDaysInput}
                    onKeyDown={e => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    disabled={!canManage || !duplicateDetectionEnabled}
                    aria-label='Custom duplicate detection window in days'
                    data-track-category='DeskSettings'
                    data-track-name='EditDuplicateLookbackCustomDays'
                    className='h-8 w-20 rounded-md border border-input bg-transparent px-2 text-sm text-foreground focus:outline-hidden focus:ring-1 focus:ring-ring disabled:opacity-50 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'
                  />
                  <span className='text-sm text-desk-muted'>days</span>
                </div>
              )}
            </div>
          </div>

          {duplicateDetectionEnabled && (
            <div className='flex flex-col gap-[8px]'>
              <div className='text-desk-label'>Scope fields</div>
              <div className='flex w-full max-w-[500px] flex-wrap items-center gap-[6px]'>
                {selectedDuplicateScopeFields.map(({ id, field }) => {
                  const isMissing = scopeFieldsResolved && !field;
                  const unresolvedLabel = boardId ? 'Loading…' : 'Unresolved field';
                  const label = field?.fieldName ?? (isMissing ? 'Deleted field' : unresolvedLabel);
                  return (
                    <div
                      key={id}
                      title={isMissing ? `This field no longer exists (${id})` : undefined}
                      className={`inline-flex shrink-0 items-center gap-[4px] whitespace-nowrap rounded-[6px] py-[2px] pl-[6px] pr-[4px] ${
                        isMissing
                          ? 'bg-destructive/10 line-through decoration-destructive/60'
                          : 'bg-desk-accent-subtle'
                      }`}
                    >
                      <span
                        className={`max-w-[220px] truncate text-[13px] font-medium leading-[18px] tracking-[-0.2px] ${
                          isMissing ? 'text-destructive' : 'text-desk-accent-foreground'
                        }`}
                      >
                        {label}
                      </span>
                      <button
                        type='button'
                        onClick={() =>
                          setDuplicateScopeFieldIds(
                            duplicateScopeFieldIds.filter(selected => selected !== id),
                          )
                        }
                        disabled={!canManage || !duplicateDetectionEnabled}
                        className={`hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${
                          isMissing ? 'text-destructive' : 'text-desk-accent-foreground'
                        }`}
                        data-track-category='DeskSettings'
                        data-track-name='RemoveDuplicateScopeField'
                        aria-label={`Remove ${label}`}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  );
                })}
                {scopeFieldsResolved && scopedFields.length > 0 && (
                  <SearchableMultiSelect
                    options={scopedFields.map(field => {
                      const FieldTypeIcon = getIconForFieldType(field.fieldType);
                      return {
                        value: field.id,
                        label: field.fieldName,
                        icon: (
                          <FieldTypeIcon size={13} className='shrink-0 text-muted-foreground' />
                        ),
                      };
                    })}
                    selectedValues={duplicateScopeFieldIds}
                    onSelectedValuesChange={next => {
                      // The trigger is disabled at the cap, but the popover stays open,
                      // so a 6th option is still clickable in the already-open list.
                      // Reject it loudly instead of letting the setter quietly slice it off.
                      if (next.length > MAX_DUPLICATE_SCOPE_FIELDS) {
                        toast.error(`Select up to ${MAX_DUPLICATE_SCOPE_FIELDS} scope fields.`);
                        return;
                      }
                      setDuplicateScopeFieldIds(next);
                    }}
                    isOpen={scopeFieldPickerOpen && duplicateDetectionEnabled && canManage}
                    onOpenChange={open => {
                      if (open && (!duplicateDetectionEnabled || !canManage)) return;
                      setScopeFieldPickerOpen(open);
                    }}
                    searchPlaceholder='Search fields...'
                    searchAriaLabel='Search scope fields'
                    listAriaLabel='Scope fields'
                    emptyMessage='No matching fields'
                    align='start'
                    trackCategory='DeskSettings'
                    trackName='DuplicateScopeFieldOption'
                    trigger={
                      <button
                        type='button'
                        className='inline-flex h-[28px] items-center gap-1.5 rounded-[10px] border border-border bg-background px-3 py-1.5 text-desk-label text-foreground shadow-xs transition-colors hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50'
                        disabled={
                          !canManage || !duplicateDetectionEnabled || duplicateScopeFieldCapReached
                        }
                        data-track-category='DeskSettings'
                        data-track-name='AddDuplicateScopeField'
                      >
                        <Plus size={14} />
                        <span>Add field</span>
                      </button>
                    }
                  />
                )}
              </div>
              {hasUnresolvedScopeField && (
                <div className='w-full max-w-[500px] text-[13px] leading-[18px] text-destructive'>
                  A selected field is not on the board ticket form for this desk, so duplicate
                  detection is skipped until this is fixed. Remove it and pick a field from the list
                  to re-enable the check.
                </div>
              )}
              {!boardId && (
                <div className='text-desk-helper w-full max-w-[500px]'>
                  Set a target board for this desk first — scope fields come from its ticket form.
                </div>
              )}
              {scopeFieldsResolved && scopedFields.length === 0 && (
                <div className='text-desk-helper w-full max-w-[500px]'>
                  This board&apos;s ticket form has no fields yet. Add one there first.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showSection('signatures') && (
        <div className='flex flex-col gap-[16px] rounded-[16px] bg-muted/60 p-[6px] dark:bg-muted/20'>
          <div className='flex items-start justify-between gap-4 py-[8px]'>
            <div className='flex flex-col gap-[4px] px-[6px]'>
              <div className='text-desk-label'>Email Signatures</div>
              <div className='text-desk-helper'>
                Appended to every email reply you send from Xyne Desk.
              </div>
            </div>
            <Switch
              variant='desk'
              checked={signatureAutoAppendEnabled}
              onCheckedChange={checked => {
                setSignatureAutoAppendEnabled(checked);
                try {
                  localStorage.setItem(SIGNATURE_AUTO_APPEND_STORAGE_KEY, String(checked));
                } catch {
                  // Safari private mode / quota exceeded — preference stays in session only
                }
              }}
            />
          </div>

          {signatureModalOpen && (
            <div ref={signatureModalRef}>
              <InlineSignatureEditor
                signatureCount={signatures?.length ?? 0}
                initial={editingSignature}
                onSave={data => {
                  const now = Date.now();
                  if (data.id) {
                    zero.mutate(
                      mutators.emailSignature.update({
                        id: data.id,
                        name: data.name,
                        content: data.content,
                        timestamp: now,
                      }),
                    );
                  } else {
                    const newId = uuidv4();
                    const isFirstSignature = !signatures || signatures.length === 0;
                    zero.mutate(
                      mutators.emailSignature.create({
                        id: newId,
                        name: data.name,
                        content: data.content,
                        timestamp: now,
                      }),
                    );
                    if (isFirstSignature) {
                      zero.mutate(
                        mutators.emailSignature.setDefault({
                          id: newId,
                          timestamp: now,
                        }),
                      );
                    }
                  }
                  setSignatureModalOpen(false);
                  setEditingSignature(undefined);
                }}
                onCancel={() => {
                  setSignatureModalOpen(false);
                  setEditingSignature(undefined);
                }}
              />
            </div>
          )}
          {(!signatures || signatures.length === 0) && !signatureModalOpen ? (
            <div className='relative min-h-[150px] rounded-[16px] bg-background flex items-center justify-center'>
              <svg
                className='absolute inset-0 w-full h-full pointer-events-none'
                xmlns='http://www.w3.org/2000/svg'
              >
                <rect
                  x='0.5'
                  y='0.5'
                  width='calc(100% - 1px)'
                  height='calc(100% - 1px)'
                  rx='16'
                  ry='16'
                  fill='none'
                  stroke='var(--desk-border)'
                  strokeWidth='1'
                  strokeDasharray='5 5'
                />
              </svg>

              <button
                type='button'
                className='inline-flex h-[32px] items-center gap-1.5 rounded-[10px] border border-border bg-background px-3 py-1.5 text-desk-label text-foreground shadow-xs transition-colors hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50'
                disabled={!signatureAutoAppendEnabled}
                onClick={() => {
                  setEditingSignature(undefined);
                  setSignatureModalOpen(true);
                }}
                data-track-category='DeskSettings'
                data-track-name='AddSignature'
              >
                <Plus size={14} />
                <span>Add Signature</span>
              </button>
            </div>
          ) : signatures && signatures.length > 0 && !signatureModalOpen ? (
            <div
              className={`flex flex-col gap-[4px] transition-opacity duration-300 ${signatureAutoAppendEnabled ? 'opacity-100' : 'opacity-40'}`}
            >
              <div className='flex flex-col max-h-[120px] rounded-[14px] p-[6px] gap-[6px] border border-border bg-background overflow-y-auto shadow-xs scrollbar-none'>
                {(signatures ?? []).map(sig => (
                  <div
                    key={sig.id}
                    className='group flex items-center justify-between h-[32px] py-[8px] px-[10px] rounded-[10px] hover:bg-muted/60 transition-colors hover:cursor-pointer'
                  >
                    <div className='flex items-center gap-2 min-w-0'>
                      <SignatureIcon className='text-muted-foreground shrink-0' />
                      <span className='text-desk-label truncate'>{sig.name}</span>
                      {sig.isDefault && (
                        <span className='ml-2 shrink-0 rounded-full bg-desk-accent-badge px-2 py-0.5 text-[11px] font-medium text-desk-accent-foreground'>
                          Default
                        </span>
                      )}
                    </div>
                    <div className='flex items-center gap-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0'>
                      {!sig.isDefault && (
                        <button
                          type='button'
                          data-ph-capture-attribute-track-id='set_default_signature'
                          onClick={() =>
                            zero.mutate(
                              mutators.emailSignature.setDefault({
                                id: sig.id,
                                timestamp: Date.now(),
                              }),
                            )
                          }
                          className='h-auto p-0 text-[13px] font-medium leading-[120%] tracking-[-0.1px] text-foreground hover:bg-transparent'
                          data-track-category='DeskSettings'
                          data-track-name='SetDefaultSignature'
                          data-track-metadata={JSON.stringify({
                            signatureCount: signatures?.length ?? 0,
                            isDefault: true,
                          })}
                        >
                          Set as default
                        </button>
                      )}
                      <button
                        type='button'
                        onClick={() => {
                          setEditingSignature(sig);
                          setSignatureModalOpen(true);
                        }}
                        className='text-desk-muted transition-colors hover:text-foreground'
                        title='Edit signature'
                        aria-label='Edit signature'
                        data-track-category='DeskSettings'
                        data-track-name='EditSignature'
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        type='button'
                        data-ph-capture-attribute-track-id='delete_signature'
                        onClick={() => zero.mutate(mutators.emailSignature.delete({ id: sig.id }))}
                        className='size-auto p-0 text-desk-muted transition-colors hover:bg-transparent hover:text-red-500'
                        title='Delete signature'
                        aria-label='Delete signature'
                        data-track-category='DeskSettings'
                        data-track-name='DeleteSignature'
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className='flex justify-end'>
                <button
                  type='button'
                  className='inline-flex h-[32px] items-center gap-1.5 rounded-[10px] border border-border bg-background px-3 py-1.5 text-desk-label text-foreground shadow-xs transition-colors hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50'
                  disabled={!signatureAutoAppendEnabled}
                  onClick={() => {
                    setEditingSignature(undefined);
                    setSignatureModalOpen(true);
                  }}
                  data-track-category='DeskSettings'
                  data-track-name='AddSignature'
                >
                  <Plus size={14} />
                  <span>Add Signature</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
};
