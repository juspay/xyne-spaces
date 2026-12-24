import { Agent, type Dispatcher, EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { proxyConfigured } from "xyne-claw-shared/mcp/outbound";

const DEFAULT_CONNECTIONS_PER_ORIGIN = 256;

function connectionsPerOrigin(): number {
  const configured = Number(process.env["XYNE_CLAW_HTTP_CONNECTIONS_PER_ORIGIN"]);
  return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_CONNECTIONS_PER_ORIGIN;
}

const newDispatcher = (opts: Agent.Options): Dispatcher => (proxyConfigured() ? new EnvHttpProxyAgent(opts) : new Agent(opts));

let slow: Dispatcher | undefined;

/**
 * For calls whose signal is their only deadline, like an MCP tool call that may take ten
 * minutes to answer: undici's own wait for a reply's headers ends at five.
 */
export function slowReplyDispatcher(): Dispatcher {
  return (slow ??= newDispatcher({ connections: connectionsPerOrigin(), headersTimeout: 0 }));
}

export function installGlobalHttpDispatcher(): number {
  const connections = connectionsPerOrigin();
  // Replacing the global dispatcher drops Node's NODE_USE_ENV_PROXY handling, so when an egress proxy is configured
  // keep honouring HTTP(S)_PROXY / NO_PROXY; otherwise every fetch (LLM calls included) would try to go direct.
  setGlobalDispatcher(newDispatcher({ connections }));
  return connections;
}
