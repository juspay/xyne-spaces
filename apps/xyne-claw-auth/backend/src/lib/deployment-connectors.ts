/**
 * Connectors the deployment configures (mcp/extra-connectors.ts), per org. Their credentials come
 * from the deployment's settings and nothing else: a saved row only says that a person, an agent or
 * an org uses the connector. In an org it isn't configured for, such a connector is off: not listed,
 * not connectable, no credentials.
 */
import { EXTRA_CONNECTORS } from "../mcp/extra-connectors.js";
import { badRequest } from "./http.js";

/** Whether the deployment, not a person, configures this connector (in any org). */
export function isDeploymentConnector(serverType: string): boolean {
  return EXTRA_CONNECTORS.envCredentials(serverType, null) !== undefined;
}

/** Whether it is one the deployment configures, and not for `orgId`. */
export function isOffInOrg(serverType: string, orgId: string | null | undefined): boolean {
  return EXTRA_CONNECTORS.envCredentials(serverType, orgId) === null;
}

/** The connectors every agent of `orgId` has without connecting (while their catalog row is enabled). */
export function alwaysOnTypes(orgId: string | null | undefined): string[] {
  return EXTRA_CONNECTORS.globalConnectors.filter((c) => c.available(orgId)).map((c) => c.serverType);
}

export const notConfiguredMessage = (name: string): string => `${name} isn't configured in this deployment`;

export function assertConfiguredInOrg(server: { type: string; name: string }, orgId: string | null | undefined): void {
  if (isOffInOrg(server.type, orgId)) throw badRequest(notConfiguredMessage(server.name));
}
