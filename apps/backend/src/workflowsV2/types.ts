import type {} from '@xyne/workflow-sdk';
export type XyneCtx = {
  userId: string;
  workspaceId: string;
};

/**
 * What a list may show the caller. `userId` with `unrestricted: false` narrows workflows and
 * folders to the ones the user holds a role on or that are public (sdk_resource_permissions);
 * `unrestricted` is an app's bot user, which keeps the workspace-wide view it always had —
 * its routes are already gated by the app attachment check (assertTriggerableWorkflow).
 */
export type XyneFilter = {
  workspaceId: string;
  /** The caller: owner scope for what is theirs alone (trigger drafts). */
  userId: string;
  unrestricted: boolean;
};

export type XyneResourceAttrs = {
  workspaceId: string;
  createdByUserId?: string;
  /** Visible to everyone in the workspace, as a viewer. Read off the row; never taken from a request. */
  isPublic?: boolean;
  /**
   * On a workflow's own record only: its id. The SDK hands a credential lookup a workflow's
   * attributes alone outside step execution (activation, webhooks, trigger hooks, builder options),
   * so this is how persistence.resolveCredential knows which workflow is asking. Read off the row.
   */
  workflowId?: string;
};

declare module '@xyne/workflow-sdk' {
  interface Register {
    attributes: {
      workflow: XyneResourceAttrs;
      folder: XyneResourceAttrs;
      credential: XyneResourceAttrs;
      template: XyneResourceAttrs;
    };
    authContext: XyneCtx;
    /** Who acted, as each audit-trail entry records it. */
    auditActor: { userId: string };
  }
}
