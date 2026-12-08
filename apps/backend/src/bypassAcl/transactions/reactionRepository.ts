import { transaction } from '../base';
import { ReactionRepository, ReactionData } from '@/database/repositories/reactionRepository';

export function addReactionTx(self: ReactionRepository, data: ReactionData, workspaceId: string) {
  return transaction(['Reaction', 'ReactionCount'], 'addReaction: reaction insert and count upsert must commit atomically; tx is not ACL-wrapped', self.db, async (tx) => {
    // Insert the reaction (will fail if already exists due to unique constraint)
    await tx.reaction.create({
      data: {
        messageId: data.messageId,
        workspaceId,
        userId: data.userId,
        emojiName: data.emojiName,
      },
    });

    // Update or create the reaction count
    await tx.reactionCount.upsert({
      where: {
        messageId_emojiName: {
          messageId: data.messageId,
          emojiName: data.emojiName,
        },
      },
      update: {
        count: {
          increment: 1,
        },
      },
      create: {
        messageId: data.messageId,
        workspaceId,
        emojiName: data.emojiName,
        count: 1,
      },
    });
  });
}
