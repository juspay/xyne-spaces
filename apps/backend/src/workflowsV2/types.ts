import type {} from '@xyne/workflow-sdk';
export type XyneCtx = {
  userId: string;
  workspaceId: string;
};

export type XyneFilter = {
  workspaceId: string;
  /** The caller: owner scope for what is theirs alone (trigger drafts). */
  userId: string;
};

export type XyneResourceAttrs = {
  workspaceId: string;
  createdByUserId?: string;
};

declare module '@xyne/workflow-sdk' {
  interface Register {
    attributes: {
      workflow: XyneResourceAttrs;
      folder: XyneResourceAttrs;
      credential: XyneResourceAttrs;
    };
    authContext: XyneCtx;
    /** Who acted, as each audit-trail entry records it. */
    auditActor: { userId: string };
  }
}
