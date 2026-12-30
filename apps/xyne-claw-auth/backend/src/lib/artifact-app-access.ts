export const APP_VISIBILITY_WORKSPACE = "WORKSPACE";

export interface AppAccessFields {
  ownerUserId: string;
  workspaceId: string;
  visibility: string;
  isArchived: boolean;
}

export function canOpenApp(app: AppAccessFields, requesterId: string, requesterWorkspaceId: string | null): boolean {
  if (app.isArchived) return false;
  if (app.ownerUserId === requesterId) return true;
  return (
    requesterWorkspaceId !== null &&
    requesterWorkspaceId === app.workspaceId &&
    app.visibility === APP_VISIBILITY_WORKSPACE
  );
}
