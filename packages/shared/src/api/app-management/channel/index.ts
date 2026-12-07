import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { CommandAccessibility, CommandType } from '../../../zero/types.js';

const dateish = z.union([z.date(), z.string()]);
/** An app's slash command. Also answered by /app-management/:appId/commands and /app-management/channel/:channelId/commands: keep the copies alike. */
const appCommand = z.object({
  id: z.string(),
  appId: z.string(),
  /** The tenant the command belongs to: the stored row has it, and main has always answered it. */
  workspaceId: z.string().optional(),
  commandName: z.string(),
  description: z.string(),
  commandType: z.nativeEnum(CommandType),
  commandAccessibility: z.nativeEnum(CommandAccessibility),
  isForThread: z.boolean().nullable().optional(),
  isForChat: z.boolean().nullable().optional(),
  createdAt: dateish,
  updatedAt: dateish,
});

// ─── A channel's commands for the dashboard (/app-management/channel/...), user login ────────────

/** `/app-management/channel`. Key order is the mount order. */
export const channel = route('/channel', {
  /** Commands or shortcuts available in a channel. An unknown `commandAccessibility` is ignored, as before. */
  commands: {
    method: 'GET',
    path: '/:channelId/commands',
    params: z.object({ channelId: z.string().min(1).trim() }),
    query: z.object({ commandType: z.nativeEnum(CommandType), commandAccessibility: z.string().optional() }),
    response: z.array(appCommand.extend({ appName: z.string().optional() })),
  },
});
