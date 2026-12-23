/**
 * Where the sandbox pages are: inside the Admin Panel (`/:workspaceId/ai/admin/…`), so the sidebar
 * marks Admin while one is open. The paths are the routes' (under `/:workspaceId/ai`), the URLs whole.
 */
export const SANDBOX_REQUEST_NEW_PATH = 'admin/sandbox/request/new';
export const SANDBOX_PROFILE_EDIT_PATH = 'admin/sandbox/profile/:key/edit';

const aiBase = (workspaceId: string | undefined): string =>
  `${workspaceId ? `/${workspaceId}` : ''}/ai`;

/** The Admin Panel's Sandbox tab: both pages go back to it, sent or cancelled. */
export const adminSandboxTabUrl = (workspaceId: string | undefined): string =>
  `${aiBase(workspaceId)}/admin?tab=sandbox`;

/** The form that asks for a new sandbox environment. */
export const sandboxRequestNewUrl = (workspaceId: string | undefined): string =>
  `${aiBase(workspaceId)}/${SANDBOX_REQUEST_NEW_PATH}`;

/** The page that asks for a change of the profile `key`. */
export const sandboxProfileEditUrl = (workspaceId: string | undefined, key: string): string =>
  `${aiBase(workspaceId)}/${SANDBOX_PROFILE_EDIT_PATH.replace(':key', encodeURIComponent(key))}`;
