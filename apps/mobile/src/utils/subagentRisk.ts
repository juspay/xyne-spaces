import type { Integration } from '@/src/services/claw/clawToolsTypes';

export type SubagentRiskLevel = 'read' | 'write' | 'unknown' | 'destructive';

export const SUBAGENT_RISK_LABEL: Record<SubagentRiskLevel, string> = {
  read: 'Readable',
  write: 'Writeable',
  unknown: 'Access unknown',
  destructive: 'Destructive',
};

const RISK_RANK: Record<SubagentRiskLevel, number> = {
  read: 0,
  write: 1,
  unknown: 2,
  destructive: 3,
};

const normalize = (value: string): string => value.trim().toLowerCase().replace(/[_-]+/g, '');

export const riskForIntegration = (integration: Integration | undefined): SubagentRiskLevel => {
  if (!integration) return 'unknown';
  const tools = [...(integration.readTools ?? []), ...(integration.writeTools ?? [])];
  // No tools listed says nothing about what it can do: never "Readable".
  if (tools.length === 0) return 'unknown';
  let highest: SubagentRiskLevel = (integration.writeTools ?? []).length > 0 ? 'write' : 'read';
  for (const tool of tools) {
    if (RISK_RANK[tool.riskLevel] > RISK_RANK[highest]) {
      highest = tool.riskLevel;
    }
  }
  return highest;
};

export const findIntegrationForServerType = (
  serverType: string | undefined,
  integrations: Integration[] | undefined,
): Integration | undefined => {
  if (!serverType || !integrations?.length) return undefined;
  const needle = normalize(serverType);
  // Exact names only: a server whose name merely contains another's must not take its access level.
  return integrations.find(
    ({ slug, label }) => normalize(slug) === needle || normalize(label) === needle,
  );
};

export const riskForSubagent = (
  serverType: string | undefined,
  integrations: Integration[] | undefined,
): SubagentRiskLevel => riskForIntegration(findIntegrationForServerType(serverType, integrations));

export const integrationLabelForServerType = (
  serverType: string | undefined,
  integrations: Integration[] | undefined,
): string => {
  const integration = findIntegrationForServerType(serverType, integrations);
  if (integration?.label) return integration.label;
  if (!serverType) return '';
  return serverType.replace(/[-_]/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
};
