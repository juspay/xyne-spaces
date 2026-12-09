import { asSystem } from './base';
import { configSyncService } from '@/services/configSyncService';

/**
 * Boot-time defaults (model, tools, user groups and resources) for every workspace. Runs once at
 * server start, before any request or job, so there is no tenant context. It lists every
 * workspace, the default model's userDefinedId is unique across workspaces, and Resource is global.
 */
export function ensureDefaultModelAndToolsForEveryWorkspace(): Promise<void> {
  return asSystem(
    ['Workspace', 'Model', 'Tool', 'Resource', 'UserGroup', 'UserGroupMapping'],
    'server start: default model, tools, groups and resources for every workspace; no tenant context exists yet, the default model is unique across workspaces and Resource is global',
    () => configSyncService.ensureDefaultModelAndTools(),
  );
}
