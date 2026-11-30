/**
 *
 * Human explanation of this file :
 *
 * One import point for everything that sends something back TO Spaces —
 * posting the agent's reply, updating the "working..." indicator, uploading
 * files. The implementations live in the neighbouring files; this just
 * re-exports them so the rest of the code has a single place to import
 * delivery from, matching how the other surfaces are laid out.
 *
 */

export { postAgentMessage, type AgentPostIdentity, type AgentPostMessageInput } from "./post-message.js";
export {
  preDispatchSessionKey,
  isSpacesProgressDeliverable,
  emitAgentProgressWorking,
  emitAgentProgressDone,
  type AgentProgressTarget,
} from "./agent-progress.js";
export {
  withSpaces5xxRetry,
  spacesAppFetch,
  spacesAppFetchGet,
  spacesAppFetchMultipart,
  emitAgentWorkingSignal,
} from "./client.js";
