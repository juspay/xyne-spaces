// A workspace id path segment, as opposed to a top-level page such as /workspaces or /invite.
const WORKSPACE_ID_SEGMENT = /^[a-z0-9-]{20,}$/i;

/**
 * The workspace an API request is scoped to (its x-workspace-id), or undefined outside one.
 * Main routes are /:workspaceId/...; standalone /newWindow/* windows carry it as a query
 * param, then fall back to the user's lastActiveWorkspaceId.
 */
export function requestWorkspaceId(
  location: { pathname: string; search: string },
  getUserEmail: () => string | null,
): string | undefined {
  const firstPathSegment = location.pathname.match(/^\/([^/]+)/)?.[1];
  let workspaceId: string | undefined = firstPathSegment;
  if (firstPathSegment === 'newWindow') {
    const userEmail = getUserEmail();
    workspaceId =
      new URLSearchParams(location.search).get('workspaceId') ||
      (userEmail
        ? localStorage.getItem(`lastActiveWorkspaceId_${userEmail}`) || undefined
        : undefined);
  }
  return workspaceId && WORKSPACE_ID_SEGMENT.test(workspaceId) ? workspaceId : undefined;
}
