import { route } from "../../../core/api-route.js";
import { z } from "zod";

// ─── Workflow, folder and credential sharing (/workflows-v2/sharing/...). Session ───────────────
// Who holds a role on one SDK workflow, folder or credential, and whether everyone in the workspace
// may view (for a credential: use) it. The host's own routes, not the package's: the package defines
// the `workflow:share` / `folder:share` actions but no route that shares. Reading needs the resource
// to be visible to the caller; changing anything needs the share action on it (`credential:manage`
// for a credential, which is named by its name).
//
// Refusals are `{ error }`: 400 (a request that breaks its contract, an unknown role), 403 (no share
// action), 404 (the resource or the user is not in the caller's workspace, or not visible).

/** Which kind of resource: a workflow, a folder or a credential. */
export const sharedResourceType = z.enum([
  "workflows",
  "folders",
  "credentials",
]);

/** A role held on a workflow, folder or credential. `owner` is its creator; a share grants editor or viewer. */
export const workflowResourceRole = z.enum(["owner", "editor", "viewer"]);

/** What a share may grant. */
export const shareableWorkflowResourceRole = z.enum(["editor", "viewer"]);

/** One person's role on the resource. */
export const workflowResourceGrant = z.object({
  userId: z.string(),
  role: workflowResourceRole,
  email: z.string(),
  name: z.string(),
  picture: z.string().nullable(),
});

const resourceParams = z.object({
  resourceType: sharedResourceType,
  id: z.string(),
});

export const workflowsV2Sharing = route("/sharing", {
  /**
   * Everyone with a role on the resource, whether it is public, and whether the caller may change
   * either (the share action). 404 when the caller cannot see it.
   */
  get: {
    method: "GET",
    path: "/:resourceType/:id",
    params: resourceParams,
    response: z.object({
      grants: z.array(workflowResourceGrant),
      isPublic: z.boolean(),
      canShare: z.boolean(),
    }),
  },
  /** Give a workspace member a role (or change theirs), by email. 403 without the share action; 404 for someone outside the workspace. */
  grant: {
    method: "POST",
    path: "/:resourceType/:id/grants",
    params: resourceParams,
    body: z.object({ email: z.string(), role: shareableWorkflowResourceRole }),
    response: z.object({
      userId: z.string(),
      role: shareableWorkflowResourceRole,
    }),
  },
  /** Take a member's role away. The owner's cannot be taken. 403 without the share action. */
  revoke: {
    method: "DELETE",
    path: "/:resourceType/:id/grants/:userId",
    params: z.object({
      resourceType: sharedResourceType,
      id: z.string(),
      userId: z.string(),
    }),
    response: z.object({ revoked: z.literal(true) }),
  },
  /** Make the resource visible to everyone in the workspace (as viewers), or stop. 403 without the share action. */
  setPublic: {
    method: "PUT",
    path: "/:resourceType/:id/public",
    params: resourceParams,
    body: z.object({ isPublic: z.boolean() }),
    response: z.object({ isPublic: z.boolean() }),
  },
  /**
   * The hosts a credential's secret may be sent to, and whether the caller may change them
   * (`credential:manage`). A request from a workflow to any other host is refused. 404 when the
   * caller cannot see the credential.
   */
  getCredentialHosts: {
    method: "GET",
    path: "/credentials/:id/hosts",
    params: z.object({ id: z.string() }),
    response: z.object({
      hosts: z.array(z.string()),
      canChange: z.boolean(),
      /** The secret fields to enter again to add a host; none when its hosts are not sealed. */
      secretFields: z.array(z.object({ key: z.string(), label: z.string() })),
    }),
  },
  /**
   * Replace a credential's hosts: names such as `api.example.com`, or `*.example.com` for any
   * subdomain; at most 20, none to send it nowhere. Answered as stored (lowercased, without
   * repeats). Fewer hosts keep the stored secret; a host it does not have needs `secrets`, its
   * secret fields (`secretFields` of the GET) as the user types them again: a stored secret is
   * never sent to a host it was not saved with. 400 for a host that is not a name, or a host added
   * without its secrets; 403 without `credential:manage`.
   */
  setCredentialHosts: {
    method: "PUT",
    path: "/credentials/:id/hosts",
    params: z.object({ id: z.string() }),
    body: z.object({
      hosts: z.array(z.string()).max(20),
      secrets: z.record(z.string(), z.string().max(10_000)).optional(),
    }),
    response: z.object({ hosts: z.array(z.string()) }),
  },
});
