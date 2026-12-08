import { appActionActionedTemplate } from '@xyne/spec';
import { db } from '@/database/client';
import { messageMetadataService } from '@/services/messageMetadataService';
import { withWorkspaceScope } from '@/database/tenant/context';
import { composeSafe } from '@/services/encryption/sealedBuilder';

/**
 * Move an app action from appActions[] to actioned[] in message frontmatter.
 * Updates the message content in the database.
 *
 * The content is sealed, so the frontmatter rewrite runs as a compose template
 * (markAppActionActioned in @xyne/shared). It gives back the content unchanged when there is no
 * frontmatter, the action is not found, or it is reusable; `current` turns that into
 * `unchanged`, and nothing is written.
 */
export async function updateAppActionStatus(
  messageId: string,
  actionId: string,
): Promise<void> {
  const message = await db.message.findUnique({
    where: { messageId },
    select: { content: true, conversationId: true, workspaceId: true },
  });

  if (!message) {
    throw new Error(`Message ${messageId} not found`);
  }

  const updated = await composeSafe(
    {
      template: appActionActionedTemplate,
      inputs: { content: message.content, actionId, actionedAt: new Date().toISOString() },
      current: message.content,
    },
    { workspaceId: message.workspaceId },
  );
  if (updated.unchanged) return;

  // Rewrites the bot's own message, which the acting user did not author.
  await withWorkspaceScope(() =>
    db.message.update({
      where: { messageId },
      data: { content: updated.value, edited: true },
    }),
  );

  // Sync to conversations.initial_message_md so Zero picks up the change
  await messageMetadataService.syncInitialMessageMd(message.conversationId);
}
