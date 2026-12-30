import { useId, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/Button/Button';
import { Combobox } from '../../components/ui/Combobox/Combobox';
import { Dialog } from '../../components/ui/Dialog/Dialog';
import Input from '../../components/ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/Select';
import { piiTypeLabel } from '../../components/ui/PiiChip';
import { useAuth } from '../../hooks/useAuth';
import { useActiveUsers } from '../../hooks/useUsers';
import {
  DLP_GRANT_PII_TYPES,
  approveDlpAccessRequest,
  createDlpGrant,
  dlpErrorCode,
  type DlpAccessRequest,
  type DlpGrantPiiType,
  type DlpGrantScopeType,
} from '../../services/dlpService';
import { SearchUserV2 } from '../../components/ui/SearchUser/SearchUserV2';
import { matchesUserQuery } from '../../utils/userDisplayName';
import { SearchUserGroups } from '../../components/ui/SearchUserGroups/SearchUserGroups';
import {
  SCOPE_LABELS,
  expiryFromDay,
  pickerInputAction,
  pickerSelectionAfter,
  scopeWarning,
  todayAsDay,
} from './DataProtectionScreen.utils';
import type { DlpNames, NamedOption } from './useDlpNames';

type SubjectType = 'USER' | 'GROUP';
/** A thread share is made from the thread, never here. */
type AdminScope = Exclude<DlpGrantScopeType, 'CONVERSATION'>;
const ADMIN_SCOPES: AdminScope[] = ['WORKSPACE', 'PROJECT', 'BOARD', 'CHANNEL'];
const MAX_OPTIONS = 50;
/** Below the shared person picker's own switch to a virtualised list (more than 30 options). */
const USER_OPTIONS_SHOWN = 25;

interface PickerProps {
  label: string;
  placeholder: string;
  options: NamedOption[];
  selectedId: string;
  onSelect: (id: string) => void;
}

/** One searchable single choice of a place (project, board or channel), with a clear button. */
function Picker({ label, placeholder, options, selectedId, onSelect }: PickerProps): ReactElement {
  const [query, setQuery] = useState('');
  const selected = options.find(option => option.id === selectedId);
  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return options
      .filter(option => !needle || option.name.toLowerCase().includes(needle))
      .slice(0, MAX_OPTIONS)
      .map(option => ({ label: option.name, value: option.id }));
  }, [options, query]);

  return (
    <div className='flex items-end gap-2'>
      <div className='min-w-0 flex-1'>
        <Combobox
          label={label}
          placeholder={placeholder}
          queryString={selected?.name ?? query}
          onInputValueChange={(value): void => {
            const action = pickerInputAction(value, selected?.name);
            if (action === 'ignore') {
              return;
            }
            setQuery(value);
            if (action === 'replace') {
              onSelect('');
            }
          }}
          items={items}
          value={selected ? { label: selected.name, value: selected.id } : null}
          onValueChange={(value): void => {
            onSelect(pickerSelectionAfter(selectedId, value));
            setQuery('');
          }}
        />
      </div>
      {selected && (
        <Button
          variant='ghost'
          size='sm'
          aria-label={`Clear ${label.toLowerCase()}`}
          data-testid='dlp-picker-clear'
          onClick={(): void => {
            onSelect('');
            setQuery('');
          }}
        >
          <X className='size-4' aria-hidden />
        </Button>
      )}
    </div>
  );
}

export interface GiveAccessDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  names: DlpNames;
  onCreated: () => void;
  /**
   * Approving an access request: the dialog starts from what was asked for (the requester, fixed;
   * the PII type and the place, which the admin may widen) and confirming approves the request
   * instead of creating a grant on its own. Mount the dialog fresh for each request (`key`).
   */
  request?: DlpAccessRequest;
}

const isPiiType = (value: string): value is DlpGrantPiiType =>
  (DLP_GRANT_PII_TYPES as readonly string[]).includes(value);

const SAVE_ERRORS: Record<string, string> = {
  GRANT_EXISTS: 'This access already exists',
  ALREADY_DECIDED: 'Someone already decided this request',
  INVALID_EXPIRY: 'The end date must be in the future',
  SUBJECT_NOT_ELIGIBLE: 'This person can no longer be given access',
  SCOPE_DOES_NOT_COVER: 'This scope would not let them see the value they asked for',
};

/** Gives a person or a user group the right to see hidden values in one place. */
export function GiveAccessDialog({
  open,
  onOpenChange,
  names,
  onCreated,
  request,
}: GiveAccessDialogProps): ReactElement {
  const { user } = useAuth();
  const activeUsers = useActiveUsers();
  const [subjectType, setSubjectType] = useState<SubjectType>('USER');
  const [subjectId, setSubjectId] = useState(request?.requesterId ?? '');
  const [scopeType, setScopeType] = useState<DlpGrantScopeType>(request?.contextType ?? 'CHANNEL');
  // A thread is never picked from a list: it is the request's own thread.
  const [scopeId, setScopeId] = useState(
    request && request.contextType !== 'CONVERSATION' && request.contextType !== 'WORKSPACE'
      ? request.contextId
      : '',
  );
  const [piiType, setPiiType] = useState<DlpGrantPiiType>(
    request && isPiiType(request.piiType) ? request.piiType : 'ALL',
  );
  // Optional end date (`YYYY-MM-DD`); empty = until revoked.
  const [untilDay, setUntilDay] = useState('');
  const untilId = useId();
  const [saving, setSaving] = useState(false);
  const [userQuery, setUserQuery] = useState('');
  // The people offered: those matching the typed text, at most USER_OPTIONS_SHOWN. The shared
  // picker switches to a virtualised list above 30 options, and that list comes up empty inside
  // this dialog, so it is always given a short list and the user types to narrow it.
  const matchingUsers = useMemo(
    () =>
      userQuery.trim()
        ? activeUsers.filter(user => matchesUserQuery(user, userQuery))
        : activeUsers,
    [activeUsers, userQuery],
  );
  const selectedUser = useMemo(
    () => activeUsers.filter(user => user.id === subjectId),
    [activeUsers, subjectId],
  );
  const userOptions = useMemo(
    () => matchingUsers.filter(user => user.id !== subjectId).slice(0, USER_OPTIONS_SHOWN),
    [matchingUsers, subjectId],
  );
  const [userPickerOpen, setUserPickerOpen] = useState(false);
  // "This thread only" is offered only when the request came from a thread.
  const scopes: DlpGrantScopeType[] =
    request?.contextType === 'CONVERSATION' ? ['CONVERSATION', ...ADMIN_SCOPES] : ADMIN_SCOPES;

  const scopeOptions: Record<Exclude<AdminScope, 'WORKSPACE'>, NamedOption[]> = {
    PROJECT: names.projects,
    BOARD: names.boards,
    CHANNEL: names.channels,
  };
  const targetId =
    scopeType === 'WORKSPACE'
      ? (user?.workspaceId ?? '')
      : scopeType === 'CONVERSATION'
        ? (request?.contextId ?? '')
        : scopeId;
  const canSave = subjectId !== '' && targetId !== '';
  // Approving with a scope wider than one thread gives more than was asked for: say what.
  const coverage =
    request && targetId !== ''
      ? scopeWarning(
          scopeType,
          scopeType === 'WORKSPACE' || scopeType === 'CONVERSATION'
            ? undefined
            : scopeOptions[scopeType].find(option => option.id === scopeId)?.name,
          piiType,
        )
      : null;

  const save = async (): Promise<void> => {
    setSaving(true);
    const expiresAt = expiryFromDay(untilDay);
    try {
      if (request) {
        await approveDlpAccessRequest(request.id, {
          scopeType,
          scopeId: targetId,
          piiType,
          ...(expiresAt && { expiresAt }),
        });
        toast.success('Request approved');
      } else {
        await createDlpGrant({
          subjectType,
          ...(subjectType === 'USER' ? { userId: subjectId } : { userGroupId: subjectId }),
          scopeType,
          scopeId: targetId,
          piiType,
          ...(expiresAt && { expiresAt }),
        });
        toast.success('Access given');
        setSubjectId('');
        setScopeId('');
        setUntilDay('');
      }
      onCreated();
      onOpenChange(false);
    } catch (error) {
      toast.error(
        SAVE_ERRORS[dlpErrorCode(error) ?? ''] ??
          (request
            ? 'The request could not be approved. The person may no longer be able to open that place. The request is still waiting.'
            : 'The access could not be given. Check the choices and try again.'),
      );
      // A request someone else decided is no longer what this dialog shows.
      if (request && dlpErrorCode(error) === 'ALREADY_DECIDED') {
        onCreated();
        onOpenChange(false);
      }
    } finally {
      setSaving(false);
    }
  };
  const heading = request ? 'Approve access request' : 'Give access to hidden values';

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={heading}
      description='The person or group will be able to see hidden values in the place you pick. They still need to be able to open that place. Every value they see is recorded in the reveal log.'
      className='w-full max-w-md'
    >
      {/* The Dialog's own title and description are for screen readers only: show them here. */}
      <div className='flex flex-col gap-4 p-6'>
        <div className='flex flex-col gap-1.5'>
          <h2 className='text-base font-semibold text-foreground'>{heading}</h2>
          <p className='text-sm text-muted-foreground'>
            {request
              ? 'The place and type below are what was asked for. You can widen either before you approve.'
              : 'The person or group will be able to see hidden values in the place you pick.'}{' '}
            They still need to be able to open that place. Every value they see is recorded in the
            reveal log.
          </p>
        </div>
        {request && (
          <div className='flex flex-col gap-1 rounded-md border border-border bg-muted/40 p-3'>
            <span className='text-sm font-medium text-foreground'>
              {names.userName(request.requesterId)}
            </span>
            <span className='text-sm text-muted-foreground'>Reason: {request.reason}</span>
          </div>
        )}
        {!request && (
          <div className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium text-foreground'>Give access to</span>
            <Select
              value={subjectType}
              onValueChange={(value): void => {
                setSubjectType(value as SubjectType);
                setSubjectId('');
              }}
            >
              <SelectTrigger className='w-full' aria-label='Person or user group'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='USER'>A person</SelectItem>
                <SelectItem value='GROUP'>A user group</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        {request ? null : subjectType === 'USER' ? (
          <div className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium text-foreground'>Person</span>
            <div className='rounded border border-input'>
              <SearchUserV2
                options={userOptions}
                selectedUsers={selectedUser}
                searchQuery={userQuery}
                onSearchChange={setUserQuery}
                // Single choice: the picker appends, so keep only the latest pick. Removing the
                // pill empties the list, which clears the choice.
                onSelect={(picked): void => setSubjectId(picked[picked.length - 1]?.id ?? '')}
                isOpen={userPickerOpen}
                setIsOpen={setUserPickerOpen}
              />
            </div>
          </div>
        ) : (
          <SearchUserGroups
            label='User group'
            placeholder='Search user groups'
            selectedGroups={names.groups.filter(group => group.id === subjectId)}
            onGroupsChange={(picked): void => setSubjectId(picked[picked.length - 1]?.id ?? '')}
          />
        )}

        <div className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium text-foreground'>Where</span>
          <Select
            value={scopeType}
            onValueChange={(value): void => {
              setScopeType(value as DlpGrantScopeType);
              setScopeId('');
            }}
          >
            <SelectTrigger className='w-full' aria-label='Where the access applies'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {scopes.map(scope => (
                <SelectItem key={scope} value={scope}>
                  {scope === 'CONVERSATION' ? 'This thread only' : SCOPE_LABELS[scope]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {scopeType !== 'WORKSPACE' && scopeType !== 'CONVERSATION' && (
          <Picker
            key={scopeType}
            label={SCOPE_LABELS[scopeType]}
            placeholder={`Search ${SCOPE_LABELS[scopeType].toLowerCase()}s`}
            options={scopeOptions[scopeType]}
            selectedId={scopeId}
            onSelect={setScopeId}
          />
        )}

        {coverage && (
          <p
            role='note'
            className='rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-foreground'
          >
            {coverage}
          </p>
        )}

        <div className='flex flex-col gap-1.5'>
          <span className='text-sm font-medium text-foreground'>Type of value</span>
          <Select
            value={piiType}
            onValueChange={(value): void => setPiiType(value as DlpGrantPiiType)}
          >
            <SelectTrigger className='w-full' aria-label='Type of value'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DLP_GRANT_PII_TYPES.map(type => (
                <SelectItem key={type} value={type}>
                  {piiTypeLabel(type)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className='flex flex-col gap-1.5'>
          <label htmlFor={untilId} className='text-sm font-medium text-foreground'>
            Until <span className='font-normal text-muted-foreground'>(optional)</span>
          </label>
          <Input
            id={untilId}
            type='date'
            min={todayAsDay()}
            value={untilDay}
            onChange={(event): void => setUntilDay(event.target.value)}
          />
          <p className='text-xs text-muted-foreground'>
            The access ends at the end of this day. Leave it empty to keep the access until someone
            revokes it.
          </p>
        </div>

        <div className='flex justify-end gap-2 pt-1'>
          <Button variant='outline' size='sm' onClick={(): void => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size='sm' disabled={!canSave} loading={saving} onClick={(): void => void save()}>
            {request ? 'Approve' : 'Give access'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
