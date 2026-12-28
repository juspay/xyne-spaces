import { type AnyRouteContract, type RouteTable, route } from '../../../core/api-route.js';
import { workflows } from './workflows.js';
import { executions } from './executions.js';
import { workflowsV2Analytics, workflowsV2Credentials, workflowsV2Maintenance, workflowsV2Schema, workflowsV2Webhooks } from './settings.js';
import { workflowsV2Sharing } from './sharing.js';

/** `T`'s contracts without their schemas' types. */
type Twins<T> = { readonly [K in keyof T]: T[K] extends AnyRouteContract ? AnyRouteContract : Twins<T[K]> };

/**
 * The same contracts, typed without their schemas: a second copy of them in the API's type takes
 * it past what the compiler will write out (TS7056). The backend gives each twin its route's own
 * controller, so nothing reads a twin's types.
 */
const twins = <T extends RouteTable>(table: T): Twins<T> => table as Twins<T>;

/**
 * `/workflows-v2`: the workflow builder and runs (@xyne/workflow-sdk's routes, typed here; the
 * backend runs the package's own handler for each). Session login, except the providers' webhooks.
 * Key order is the mount order; no two groups share a path prefix.
 */
export const workflowsV2 = route('/workflows-v2', {
  /**
   * Claw's workflow tools (`/claw/...`): the same contracts as below, for the routes the tools call.
   * App login, for a Claw agent only (the backend's access check): Claw calls its copy as the run's
   * user (`/internal/claw/user/workflows-v2/...`), or, where there is no door (client encryption
   * off), the agent calls with its own token and acts as its bot user. Nothing that approves,
   * activates, deactivates or deletes a workflow, or that changes a credential.
   */
  claw: route(
    '/claw',
    twins({
      workflows: {
        list: workflows.list,
        counts: workflows.counts,
        validate: workflows.validate,
        get: workflows.get,
        create: workflows.create,
        update: workflows.update,
        trigger: workflows.trigger,
        listFolders: workflows.listFolders,
        createFolder: workflows.createFolder,
        updateFolder: workflows.updateFolder,
      },
      executions: {
        listExecutions: executions.listExecutions,
        getExecution: executions.getExecution,
        rerunExecution: executions.rerunExecution,
        cancelExecution: executions.cancelExecution,
        converse: executions.converse,
      },
      analytics: workflowsV2Analytics,
      schema: workflowsV2Schema,
      credentials: { list: workflowsV2Credentials.list, create: workflowsV2Credentials.create },
    }),
  ),
  workflows,
  executions,
  analytics: workflowsV2Analytics,
  schema: workflowsV2Schema,
  credentials: workflowsV2Credentials,
  maintenance: workflowsV2Maintenance,
  webhooks: workflowsV2Webhooks,
  sharing: workflowsV2Sharing,
});
