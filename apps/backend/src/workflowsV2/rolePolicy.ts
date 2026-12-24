/**
 * What a role held on an SDK workflow, folder or credential allows — the one table the authorizer answers
 * every per-resource question from. Mirrors xyne-search's rolePolicy.ts.
 *
 * owner and editor resolve to the same actions: the only thing an owner could do beyond an
 * editor is transfer ownership, which is not an action. viewer is read-only. A public resource
 * gives every workspace member viewer. Go-live approval is not a role's: it comes
 * with WORKFLOWS ADMIN (workspace owners and admins), see authorizer.ts.
 *
 * Kept free of database imports so it can be read by anything that holds a role.
 */
import type { Action } from '@xyne/workflow-sdk';
import {
  CONTAINER_ACTIONS,
  CREDENTIAL_ACTIONS,
  EXECUTION_ACTIONS,
  FOLDER_ACTIONS,
  WORKFLOW_ACTIONS,
} from '@xyne/workflow-sdk';

/** Stored as TEXT in sdk_resource_permissions.role (no Postgres enum, see validate-no-new-enums.sh). */
export const WorkflowResourceRole = {
  Owner: 'owner',
  Editor: 'editor',
  Viewer: 'viewer',
} as const;
export type WorkflowResourceRole = (typeof WorkflowResourceRole)[keyof typeof WorkflowResourceRole];

/**
 * Stored as TEXT in sdk_resource_permissions.resourceType. A credential's resourceId is
 * credentialPermissionId (permissions.ts): its name is unique only inside a workspace.
 */
export const WorkflowResourceType = {
  Workflow: 'workflow',
  Folder: 'folder',
  Credential: 'credential',
} as const;
export type WorkflowResourceType = (typeof WorkflowResourceType)[keyof typeof WorkflowResourceType];

/** What a share may grant. Owner is set once, at creation; there is no transfer yet. */
export const SHAREABLE_ROLES: readonly WorkflowResourceRole[] = [
  WorkflowResourceRole.Editor,
  WorkflowResourceRole.Viewer,
];

export const isWorkflowResourceRole = (value: unknown): value is WorkflowResourceRole =>
  typeof value === 'string' && (Object.values(WorkflowResourceRole) as string[]).includes(value);

/** Everything on a workflow but go-live approval, which is WORKFLOWS ADMIN's (authorizer.ts). */
const WORKFLOW_FULL: readonly Action[] = WORKFLOW_ACTIONS.filter((a) => a !== 'workflow:approve');
const WORKFLOW_VIEW: readonly Action[] = ['workflow:read', 'execution:read'];
const FOLDER_FULL: readonly Action[] = [...FOLDER_ACTIONS, ...CONTAINER_ACTIONS];
const FOLDER_VIEW: readonly Action[] = ['folder:read'];
const CREDENTIAL_FULL: readonly Action[] = CREDENTIAL_ACTIONS;
const CREDENTIAL_VIEW: readonly Action[] = ['credential:read'];
const EXECUTION_FULL: readonly Action[] = EXECUTION_ACTIONS;
const EXECUTION_VIEW: readonly Action[] = ['execution:read'];

/**
 * The role that applies: an explicit grant wins; otherwise public makes the caller a viewer;
 * otherwise none.
 */
export const effectiveRole = (
  granted: WorkflowResourceRole | undefined,
  isPublic: boolean | undefined
): WorkflowResourceRole | null => granted ?? (isPublic ? WorkflowResourceRole.Viewer : null);

export const workflowActionsFor = (role: WorkflowResourceRole | null): readonly Action[] =>
  role === null ? [] : role === WorkflowResourceRole.Viewer ? WORKFLOW_VIEW : WORKFLOW_FULL;

export const folderActionsFor = (role: WorkflowResourceRole | null): readonly Action[] =>
  role === null ? [] : role === WorkflowResourceRole.Viewer ? FOLDER_VIEW : FOLDER_FULL;

/** Owners and editors use and manage a credential (edit, revoke, share); a viewer may only use it in a workflow. */
export const credentialActionsFor = (role: WorkflowResourceRole | null): readonly Action[] =>
  role === null ? [] : role === WorkflowResourceRole.Viewer ? CREDENTIAL_VIEW : CREDENTIAL_FULL;

/** A run, and a gate parked on it, take their access from the run's workflow. */
export const executionActionsFor = (role: WorkflowResourceRole | null): readonly Action[] =>
  role === null ? [] : role === WorkflowResourceRole.Viewer ? EXECUTION_VIEW : EXECUTION_FULL;
