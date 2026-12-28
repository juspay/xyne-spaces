import { ReactElement, useState, useMemo, useRef } from 'react';
import { useZero } from '../../../hooks/useZero';
import { v4 as uuidv4 } from 'uuid';
import { toast } from 'sonner';
import { X, Search, ChevronDown, Check, UserCheck, UserX } from 'lucide-react';
import { Button } from '../../ui/Button/Button';
import Dialog from '../../ui/Dialog/Dialog';
import Input from '../../ui/Input/Input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { queries } from '../../../zero/queries';
import { mutators } from '../../../zero/mutators';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { useUser } from '../../../hooks/useUsers';
import { usePermissions } from '../../../hooks/usePermissions';
import { useAuth } from '../../../hooks/useAuth';
import { AccessType, UserStatus, WorkspaceRole } from '@xyne/shared';
import Avatar from '../../ui/Avatar/Avatar';
import { userActivationApi } from '../../../api/userActivationApi';
import { usePlatform } from '../../../hooks/usePlatform';
import { cn } from '../../../utils/classNames';

interface ResourceAccessModalProps {
  userId: string | null;
  isOpen: boolean;
  onClose: () => void;
}

interface Resource {
  id: string;
  name: string;
  description: string | null;
}

interface ResourceAccess {
  id: string;
  userId: string | null;
  resourceId: string;
  accessType: AccessType;
}

type AccessLevel = AccessType | 'NONE';

const accessTypeOptions: Array<{ label: string; value: AccessLevel }> = [
  { label: 'No Access', value: 'NONE' },
  { label: 'Read', value: AccessType.READ },
  { label: 'Write', value: AccessType.WRITE },
  { label: 'Admin', value: AccessType.ADMIN },
];

const UNUSED_RESOURCE_NAMES = new Set([
  'TOOLS',
  'MODELS',
  'AGENT-TOOLS-MAPPINGS',
  'CHANNELS',
  'CANVASES',
  'PROJECTS',
  'DASHBOARDS',
  'PRODUCT-INSIGHTS',
  'HEALTH',
  'AUTH',
  'KNOWLEDGE-BASE',
]);

const RESOURCE_LABELS: Record<string, { label: string; description: string }> = {
  AGENTS: { label: 'Agents', description: 'Open the Agents page. Needs Admin.' },
  ANALYTICS: {
    label: 'Analytics',
    description: 'Usage dashboards and the audit log. Needs Admin.',
  },
  AUTOMATIONS: {
    label: 'Automation approvals',
    description: "Approve, reject and turn off other people's automations. Needs Admin.",
  },
  'CLEAR-QUEUE': {
    label: 'Background job queues',
    description: 'Check and empty background job queues. Needs Admin.',
  },
  'CONFLUENCE-MIGRATION': {
    label: 'Confluence import',
    description: 'Bring pages in from Confluence. Not in use right now.',
  },
  DATA_SOURCES: {
    label: 'Dashboard data sources',
    description: 'Connect data to custom dashboards. Not in use right now.',
  },
  FORMS: {
    label: 'Forms',
    description: 'Write edits forms made by other people. Admin opens the Forms page.',
  },
  LISTPROJECTS: {
    label: 'Project administration',
    description: 'Manage every project, board and stage. Needs Admin.',
  },
  MEMORY: {
    label: 'AI memory cleanup',
    description: 'Delete what the AI has remembered for the workspace. Needs Admin.',
  },
  ORGANIZATIONS: {
    label: 'All organisations',
    description: 'Open the All organisations page. Needs Admin.',
  },
  'RELEASE-MANAGER': {
    label: 'Releases',
    description: 'Edit release settings and run commit analysis.',
  },
  ROLES: { label: 'Roles', description: 'Create roles and choose who has them. Needs Admin.' },
  SCRIBE: {
    label: 'Call administration',
    description: "Manage everyone's calls and approve summary templates. Needs Admin.",
  },
  SDLC: { label: 'SDLC', description: 'Open and work in SDLC hubs.' },
  SUPPORT: {
    label: 'Support desk',
    description: 'Read desk tickets and emails. Write lets them reply.',
  },
  'TEAM-INTELLIGENCE-DASHBOARD': {
    label: 'Team Intelligence',
    description: 'Open the Team Intelligence dashboard. Not in use right now.',
  },
  'TICKET-MIGRATION': {
    label: 'Ticket import',
    description: 'Import Jira tickets, copy board setups and run data backfills. Needs Admin.',
  },
  'TICKET-REPORTS': {
    label: 'Ticket reports',
    description: 'Open the Ticket reports page. Needs Write.',
  },
  TICKETS: {
    label: 'Tickets',
    description: 'Open boards and tickets. Creating tickets needs Write.',
  },
  'USER-GROUPS': {
    label: 'User groups',
    description: 'Manage every group and its members. Needs Admin.',
  },
  'USER-MANAGEMENT': {
    label: 'User management API',
    description: 'Read and change users and groups through the API.',
  },
  USER_ACTIVITY: {
    label: 'Activity event names',
    description: 'Rename or hide events in activity reports. Needs Admin.',
  },
  USERS: {
    label: 'Members and access',
    description: 'Open Members. Workspace admins also need it to edit access. Needs Admin.',
  },
  VESPA: {
    label: 'Search reindexing',
    description: 'Rebuild the search index. Not in use right now.',
  },
  WORKFLOWS: {
    label: 'Workflows',
    description: 'Open the Workflows page. The sidebar link needs Admin.',
  },
  WORKSPACE: {
    label: 'Workspace settings',
    description: 'Write creates workspaces. Admin opens the workspace settings pages.',
  },
  'XYNE-APPS': {
    label: 'Apps',
    description: 'Create and manage apps. Installing them needs Admin.',
  },
};

const getResourceLabel = (resource: Resource): string =>
  RESOURCE_LABELS[resource.name]?.label ?? resource.name;

const getResourceDescription = (resource: Resource): string | null =>
  RESOURCE_LABELS[resource.name]?.description ?? resource.description;

const toSearchKey = (text: string): string => text.toLowerCase().replace(/[\s_-]/g, '');

const isRenamed = (resource: Resource): boolean =>
  toSearchKey(getResourceLabel(resource)) !== toSearchKey(resource.name);

export const ResourceAccessModal = ({
  userId,
  isOpen,
  onClose,
}: ResourceAccessModalProps): ReactElement => {
  const zero = useZero();
  const selectedUser = useUser(userId ?? '');
  const { isMobile } = usePlatform();
  // Fetch all resources
  const [resources] = useCachedQuery(queries.getAllResources());

  // Fetch user's current access for all resources
  const [userAccess] = useCachedQuery(queries.getResourceAccessForUser({ userId: userId ?? '' }));

  // Workspace admins/owners can edit every resource; everyone else can only edit resources
  // they hold WRITE or ADMIN on (see editableResourceNames below).
  const { user } = useAuth();
  const isWorkspaceAdminOrOwner =
    (user?.role as WorkspaceRole) === WorkspaceRole.ADMIN ||
    (user?.role as WorkspaceRole) === WorkspaceRole.OWNER;

  // The current (viewing) user's own permissions. A resource row is only editable when the
  // viewer holds WRITE or ADMIN on that resource; otherwise the dropdown is disabled and
  // shows a "no access" label, since the viewer can't meaningfully see/manage it.
  const viewerPermissions = usePermissions();
  const editableResourceNames = useMemo(() => {
    const names = new Set<string>();
    for (const permission of viewerPermissions) {
      if (
        permission.accessType === AccessType.WRITE ||
        permission.accessType === AccessType.ADMIN
      ) {
        names.add(permission.resourceName);
      }
    }
    return names;
  }, [viewerPermissions]);

  const [changes, setChanges] = useState<Record<string, AccessLevel>>({});
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [onlyGranted, setOnlyGranted] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // State for user activation/deactivation
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [pendingAction, setPendingAction] = useState<'activate' | 'deactivate' | null>(null);
  const [activationLoading, setActivationLoading] = useState(false);

  // Get user info from XState
  const userName = selectedUser?.name ?? '';
  const userEmail = selectedUser?.email ?? '';

  const savedAccess = useMemo(() => {
    const saved: Record<string, AccessLevel> = {};
    for (const access of (userAccess || []) as ResourceAccess[]) {
      saved[access.resourceId] ??= access.accessType;
    }
    return saved;
  }, [userAccess]);

  const getSavedLevel = (resourceId: string): AccessLevel => savedAccess[resourceId] ?? 'NONE';
  const getLevel = (resourceId: string): AccessLevel =>
    changes[resourceId] ?? getSavedLevel(resourceId);
  const isChanged = (resourceId: string): boolean =>
    getLevel(resourceId) !== getSavedLevel(resourceId);
  const canEdit = (resource: Resource): boolean =>
    isWorkspaceAdminOrOwner || editableResourceNames.has(resource.name);

  const changedCount = Object.keys(changes).filter(isChanged).length;
  const hasChanges = changedCount > 0;

  // Filter resources based on search
  const filteredResources = useMemo(() => {
    if (!resources) return [];
    const visibleResources = resources
      .filter((resource: Resource) => !UNUSED_RESOURCE_NAMES.has(resource.name))
      .sort((a: Resource, b: Resource) => getResourceLabel(a).localeCompare(getResourceLabel(b)));
    if (!searchTerm.trim()) return visibleResources;
    const searchLower = searchTerm.trim().toLowerCase();
    const searchKey = toSearchKey(searchTerm);
    return visibleResources.filter(
      (resource: Resource) =>
        getResourceLabel(resource).toLowerCase().includes(searchLower) ||
        getResourceDescription(resource)?.toLowerCase().includes(searchLower) ||
        (searchKey && toSearchKey(resource.name).includes(searchKey)),
    );
  }, [resources, searchTerm]);

  const shownResources = onlyGranted
    ? filteredResources.filter(
        (resource: Resource) =>
          canEdit(resource) && (getSavedLevel(resource.id) !== 'NONE' || isChanged(resource.id)),
      )
    : filteredResources;

  const handleAccessChange = (resourceId: string, newAccess: AccessLevel): void => {
    setChanges(prev => {
      const next = { ...prev };
      if (newAccess === getSavedLevel(resourceId)) delete next[resourceId];
      else next[resourceId] = newAccess;
      return next;
    });
  };

  const handleSave = async (): Promise<void> => {
    if (!userId) return;

    setLoading(true);
    try {
      const timestamp = Date.now();

      // Collect all changes
      const grants: Array<{
        id: string;
        userId: string;
        resourceId: string;
        accessType: AccessType;
      }> = [];
      const revokeIds: string[] = [];
      const updates: Array<{ id: string; accessType: AccessType }> = [];

      for (const resource of (resources || []) as Resource[]) {
        const resourceId = resource.id;
        const newAccess = getLevel(resourceId);
        const currentAccess = (userAccess || []).find(
          (a: ResourceAccess) => a.resourceId === resourceId,
        );

        // If access changed
        if (newAccess === 'NONE' && currentAccess) {
          revokeIds.push(currentAccess.id);
        } else if (newAccess !== 'NONE' && !currentAccess) {
          grants.push({
            id: uuidv4(),
            userId,
            resourceId,
            accessType: newAccess,
          });
        } else if (
          newAccess !== 'NONE' &&
          currentAccess &&
          newAccess !== currentAccess.accessType
        ) {
          updates.push({
            id: currentAccess.id,
            accessType: newAccess,
          });
        }
      }

      // Execute bulk operations
      if (revokeIds.length > 0) {
        const result = zero.mutate(mutators.resourceAccess.revoke({ ids: revokeIds }));
        const res = await result.server;
        if (res.type === 'error') {
          toast.error('Revoke Failed', {
            description: `Failed to revoke access: ${res.error.message}`,
            duration: 5000,
          });
          setLoading(false);
          return;
        }
      }

      if (grants.length > 0) {
        const result = zero.mutate(mutators.resourceAccess.grant({ grants, timestamp }));
        const res = await result.server;
        if (res.type === 'error') {
          toast.error('Grant Failed', {
            description: `Failed to grant access: ${res.error.message}`,
            duration: 5000,
          });
          setLoading(false);
          return;
        }
      }

      if (updates.length > 0) {
        const result = zero.mutate(mutators.resourceAccess.update({ updates, timestamp }));
        const res = await result.server;
        if (res.type === 'error') {
          toast.error('Update Failed', {
            description: `Failed to update access: ${res.error.message}`,
            duration: 5000,
          });
          setLoading(false);
          return;
        }
      }

      toast.success('Access Updated', {
        description: 'Resource access has been successfully updated',
        duration: 3000,
      });
      onClose();
    } catch (error) {
      toast.error('Error', {
        description: error instanceof Error ? error.message : 'Failed to update access',
        duration: 5000,
      });
    } finally {
      setLoading(false);
    }
  };

  // Handlers for user activation/deactivation
  const handleActivateClick = (): void => {
    setPendingAction('activate');
    setShowConfirmDialog(true);
  };

  const handleDeactivateClick = (): void => {
    setPendingAction('deactivate');
    setShowConfirmDialog(true);
  };

  const handleConfirmAction = async (): Promise<void> => {
    if (!userId || !pendingAction) return;

    setActivationLoading(true);
    try {
      if (pendingAction === 'activate') {
        const result = await userActivationApi.activateUser(userId);
        if (result.failed.length > 0) {
          toast.error('Activation Failed', {
            description: result.failed[0]?.error || 'Unknown error',
            duration: 5000,
          });
        } else {
          toast.success('User Activated', {
            description: `${userName} has been activated successfully`,
            duration: 3000,
          });
        }
      } else {
        const result = await userActivationApi.deactivateUser(userId);
        if (result.failed.length > 0) {
          toast.error('Deactivation Failed', {
            description: result.failed[0]?.error || 'Unknown error',
            duration: 5000,
          });
        } else if (result.userIdsWithUnrevokedCertificates?.length) {
          toast.warning('User Deactivated, Certificate Not Revoked Yet', {
            description: `${userName}'s device certificate may still be valid. It is normally revoked automatically within about 10 minutes.`,
            duration: 8000,
          });
        } else {
          toast.success('User Deactivated', {
            description: `${userName} has been deactivated successfully`,
            duration: 3000,
          });
        }
      }
      setShowConfirmDialog(false);
    } catch (error) {
      toast.error('Error', {
        description: error instanceof Error ? error.message : `Failed to ${pendingAction} user`,
        duration: 5000,
      });
    } finally {
      setActivationLoading(false);
    }
  };

  const handleCancelAction = (): void => {
    setShowConfirmDialog(false);
  };

  if (!isOpen || !userId) return <>;</>;

  const keepOpenWithChanges = (event: Event): void => {
    if (hasChanges || loading) event.preventDefault();
  };

  return (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      title={`Manage access for ${userName}`}
      mobileVariant='dialog'
      className='flex h-[800px] max-h-[90vh] max-w-2xl flex-col overflow-hidden rounded-xl'
      onOpenAutoFocus={event => {
        event.preventDefault();
        if (isMobile) (event.currentTarget as HTMLElement).focus();
        else searchRef.current?.focus();
      }}
      onEscapeKeyDown={keepOpenWithChanges}
      onInteractOutside={keepOpenWithChanges}
    >
      {/* Header */}
      <div className='flex items-center gap-3 px-6 pt-5 pb-4'>
        <Avatar userId={userId} size='md' />
        <div className='min-w-0 flex-1'>
          <h2 className='truncate text-base font-semibold text-foreground'>Manage access</h2>
          <p className='truncate text-sm text-muted-foreground'>
            {userName} · {userEmail}
          </p>
        </div>
        {!isWorkspaceAdminOrOwner ? null : selectedUser?.status === UserStatus.INACTIVE ? (
          <Button
            variant='outline'
            size='default'
            onClick={handleActivateClick}
            disabled={activationLoading}
            data-track-category='USER_ACTIVATION'
            data-track-name='ActivateUserButton'
          >
            <UserCheck />
            Activate
          </Button>
        ) : (
          <Button
            variant='outline'
            size='default'
            onClick={handleDeactivateClick}
            disabled={activationLoading}
            className='text-destructive hover:bg-destructive/10 hover:text-destructive'
            data-track-category='USER_ACTIVATION'
            data-track-name='DeactivateUserButton'
          >
            <UserX />
            Deactivate
          </Button>
        )}
        <Button
          variant='ghost'
          size='icon'
          onClick={onClose}
          className='-mr-2 text-muted-foreground'
          aria-label='Close'
          data-track-category='RESOURCE_ACCESS'
          data-track-name='CloseResourceAccessModal'
        >
          <X />
        </Button>
      </div>

      {/* Search Bar */}
      <div className='flex items-center gap-3 border-b border-border px-6 pb-4'>
        <div className='relative min-w-0 flex-1'>
          <Search className='absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground pointer-events-none z-10' />
          <Input
            ref={searchRef}
            type='text'
            placeholder='Search by new or old name'
            aria-label='Search permissions'
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className='pl-9 text-sm'
          />
        </div>
        <Button
          size='lg'
          variant='outline'
          onClick={() => setOnlyGranted(prev => !prev)}
          aria-pressed={onlyGranted}
          className={cn(
            'font-normal',
            onlyGranted
              ? 'border-primary bg-primary/10 hover:bg-primary/10'
              : 'text-muted-foreground',
          )}
          data-track-category='RESOURCE_ACCESS'
          data-track-name='FILTER_GRANTED_RESOURCES'
        >
          <Check className={cn(!onlyGranted && 'opacity-30')} />
          Has access
        </Button>
      </div>

      {/* Resources List */}
      <div className='flex-1 overflow-y-auto overscroll-contain'>
        {shownResources.length === 0 ? (
          <p className='px-6 py-12 text-center text-sm text-muted-foreground'>
            {searchTerm.trim()
              ? `No permissions found for "${searchTerm.trim()}"`
              : 'No permissions to show'}
          </p>
        ) : (
          <div className='divide-y divide-border'>
            {shownResources.map((resource: Resource) => {
              const label = getResourceLabel(resource);
              const description = getResourceDescription(resource);
              const level = getLevel(resource.id);
              const levelLabel = accessTypeOptions.find(option => option.value === level)?.label;
              return (
                <div
                  key={resource.id}
                  className='flex items-center justify-between gap-4 px-6 py-3 transition-colors hover:bg-muted/50'
                >
                  <div className='min-w-0 flex-1'>
                    <span className='text-sm font-medium text-foreground'>{label}</span>
                    {isRenamed(resource) && (
                      <span className='ml-2 text-xs text-muted-foreground'>
                        Previously {resource.name}
                      </span>
                    )}
                    {description && (
                      <p
                        className='mt-0.5 truncate text-xs text-muted-foreground'
                        title={description}
                      >
                        {description}
                      </p>
                    )}
                  </div>
                  <div className='relative w-32 shrink-0'>
                    {isChanged(resource.id) && (
                      <span
                        className='absolute top-1/2 -left-4 size-1.5 -translate-y-1/2 rounded-full bg-primary'
                        title='Not saved yet'
                      />
                    )}
                    {canEdit(resource) ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant='outline'
                            size='default'
                            className={cn(
                              'w-full justify-between text-xs',
                              level === 'NONE' && 'font-normal text-muted-foreground',
                            )}
                            aria-label={`${label}: ${levelLabel}${isChanged(resource.id) ? ', not saved yet' : ''}`}
                            disabled={loading}
                          >
                            <span className='truncate'>{levelLabel}</span>
                            <ChevronDown className='size-3 opacity-50' />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align='end' className='w-32'>
                          {accessTypeOptions.map(option => (
                            <DropdownMenuItem
                              key={option.value}
                              onClick={() => handleAccessChange(resource.id, option.value)}
                              data-track-category='RESOURCE_ACCESS'
                              data-track-name='SET_RESOURCE_ACCESS'
                              className='text-xs'
                            >
                              <span className='flex-1'>{option.label}</span>
                              {level === option.value && <Check className='size-3' />}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <p
                        className='px-3 text-xs text-muted-foreground'
                        title="You don't have access to manage this resource"
                      >
                        Permission Denied
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className='flex items-center justify-end gap-3 border-t border-border px-6 py-4'>
        <p className='mr-auto text-sm text-muted-foreground tabular-nums' aria-live='polite'>
          {hasChanges && `${changedCount} unsaved ${changedCount === 1 ? 'change' : 'changes'}`}
        </p>
        <Button
          variant='outline'
          size='lg'
          onClick={onClose}
          data-track-category='RESOURCE_ACCESS'
          data-track-name='CANCEL_RESOURCE_ACCESS'
          disabled={loading}
        >
          Cancel
        </Button>
        <Button
          size='lg'
          onClick={() => void handleSave()}
          data-track-category='RESOURCE_ACCESS'
          data-track-name='SAVE_RESOURCE_ACCESS'
          trackId='save_resource_access'
          disabled={loading || !hasChanges}
        >
          {loading ? 'Saving...' : 'Save Changes'}
        </Button>
      </div>

      {/* Confirmation Dialog */}
      <Dialog
        open={showConfirmDialog}
        onOpenChange={open => !open && !activationLoading && handleCancelAction()}
        title={pendingAction === 'activate' ? 'Activate User?' : 'Deactivate User?'}
        mobileVariant='dialog'
        className='max-w-sm rounded-xl p-6'
      >
        <h3 className='text-lg font-semibold text-foreground mb-2'>
          {pendingAction === 'activate' ? 'Activate User?' : 'Deactivate User?'}
        </h3>
        <p className='text-sm text-muted-foreground mb-6'>
          Are you sure you want to {pendingAction} <strong>{userName}</strong>?
          {pendingAction === 'deactivate' && ' They will lose access to the workspace.'}
        </p>
        <div className='flex gap-3 justify-end'>
          <Button
            size='lg'
            variant='outline'
            onClick={handleCancelAction}
            data-track-category='USER_ACTIVATION'
            data-track-name='CANCEL_ACTIVATION_ACTION'
            disabled={activationLoading}
          >
            Cancel
          </Button>
          <Button
            size='lg'
            variant={pendingAction === 'activate' ? 'default' : 'destructive'}
            onClick={() => void handleConfirmAction()}
            data-track-category='USER_ACTIVATION'
            data-track-name='CONFIRM_ACTIVATION_ACTION'
            trackId={pendingAction === 'activate' ? 'activate_user' : 'deactivate_user'}
            disabled={activationLoading}
          >
            {activationLoading
              ? 'Processing...'
              : pendingAction === 'activate'
                ? 'Activate'
                : 'Deactivate'}
          </Button>
        </div>
      </Dialog>
    </Dialog>
  );
};
