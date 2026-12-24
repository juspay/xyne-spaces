import { route } from '../../../core/api-route.js';
import { workflows } from './workflows.js';
import { executions } from './executions.js';
import { workflowsV2Analytics, workflowsV2Credentials, workflowsV2Maintenance, workflowsV2Schema, workflowsV2Webhooks } from './settings.js';
import { workflowsV2Sharing } from './sharing.js';

/**
 * `/workflows-v2`: the workflow builder and runs (@xyne/workflow-sdk's routes, typed here; the
 * backend runs the package's own handler for each). Session login, except the providers' webhooks.
 * Key order is the mount order; no two groups share a path prefix.
 */
export const workflowsV2 = route('/workflows-v2', {
  workflows,
  executions,
  analytics: workflowsV2Analytics,
  schema: workflowsV2Schema,
  credentials: workflowsV2Credentials,
  maintenance: workflowsV2Maintenance,
  webhooks: workflowsV2Webhooks,
  sharing: workflowsV2Sharing,
});
