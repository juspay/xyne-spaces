import type { SystemCommandName } from '@xyne/shared';
import { openWorkflowPicker } from '@/services/workflowChat/adapters/spaces/spacesChatHandlers';
import type { CommandPlace } from '@/services/workflowChat/core/types';

type RunSystemCommand = (
  person: { userId: string; workspaceId: string },
  place: CommandPlace
) => Promise<void>;

const HANDLERS: Record<SystemCommandName, RunSystemCommand> = {
  workflow: openWorkflowPicker,
};

const handlerByName = new Map<string, RunSystemCommand>(Object.entries(HANDLERS));

export const findSystemCommand = (name: string): RunSystemCommand | undefined =>
  handlerByName.get(name);
