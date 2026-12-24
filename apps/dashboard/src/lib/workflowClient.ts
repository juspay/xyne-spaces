import { createWorkflowClient } from '@xyne/workflow-ui';
import { API_BASE_URL } from '../config';
import { workflowFetch } from './workflowFetch';

/**
 * HTTP client for the workflows surface, mounted at `/api/workflows-v2`.
 *
 * `-v2` is historical: `/api/workflows` was the retired in-house engine's mount;
 * this is the `@xyne/workflow-sdk` one.
 *
 * The SDK client takes a fetch function. It is given `workflowFetch`, which runs each call through
 * `apiInstance` (apiFetch), so workflow calls behave like every other dashboard API call: the
 * session cookie, request encryption, response decryption, session refresh.
 *
 * (xyne-search never hits this: it mounts the client on a relative `/v2` behind a vite
 * proxy, which is same-origin and so sends cookies by default.)
 */
export const workflowClient = createWorkflowClient({
  baseUrl: `${API_BASE_URL}/workflows-v2`,
  getHeaders: () => ({}),
  fetch: workflowFetch,
});
