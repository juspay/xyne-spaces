import { z } from 'zod';
import { db } from '@/database/client';
import { ContractError } from '@/framework/api';

/** Body of the "start OAuth" call for desks connected by a provider redirect (Instagram, Facebook). */
export const oauthDeskStartSchema = z.object({
  name: z.string().trim().min(1).max(120),
  projectId: z.string().min(1),
  boardId: z.string().min(1).optional(),
  assigneeUserGroupId: z.preprocess(v => (typeof v === 'string' ? v.trim() || undefined : undefined), z.string().min(1).optional()),
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'public', 'private']).default('PUBLIC'),
  platform: z.enum(['web', 'electron']).default('web'),
});

/**
 * Add-account and reconnect take only a platform. Reject a bad one here: otherwise it fails the
 * OAuth state check after the user has gone through the whole provider login. Throws the 400.
 */
export function parseOAuthPlatform(body: { platform?: unknown } | undefined): 'web' | 'electron' {
  const parsed = oauthDeskStartSchema.shape.platform.safeParse(body?.platform);
  if (!parsed.success) throw new ContractError(400, { error: 'platform must be "web" or "electron"' });
  return parsed.data;
}

/** Checks the chosen project/board/group exist and the channel name is free; throws the refusal (404 / 409). */
export async function validateOAuthDeskSetup(
  input: z.infer<typeof oauthDeskStartSchema>,
  workspaceId: string,
): Promise<void> {
  const [project, board, group, duplicateChannel] = await Promise.all([
    db.project.findFirst({
      where: { id: input.projectId, workspaceId },
      select: { id: true },
    }),
    input.boardId
      ? db.board.findFirst({
          where: { id: input.boardId, projectId: input.projectId, workspaceId },
          select: { id: true },
        })
      : null,
    input.assigneeUserGroupId
      ? db.userGroup.findFirst({
          where: { id: input.assigneeUserGroupId, workspaceId, isActive: true },
          select: { id: true },
        })
      : null,
    db.channel.findFirst({
      where: { workspaceId, name: input.name },
      select: { id: true },
    }),
  ]);

  if (!project) throw new ContractError(404, { error: 'Project not found' });
  if (input.boardId && !board) throw new ContractError(404, { error: 'Board not found' });
  if (input.assigneeUserGroupId && !group) throw new ContractError(404, { error: 'Assignee group not found' });
  if (duplicateChannel) throw new ContractError(409, { error: 'A channel with this display name already exists' });
}
