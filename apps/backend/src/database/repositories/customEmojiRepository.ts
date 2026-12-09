import { DatabaseClient } from '../client';
import { currentWorkspaceId } from '@/database/tenant/context';
import { CustomEmoji } from '@prisma/client';
import type { DbUser } from '@/database/db';

export interface CreateCustomEmojiInput {
  id?: string;
  name: string;
  url: string;
  createdBy: string;
}

/**
 * CustomEmoji type with included relations
 */
export type CustomEmojiWithRelations = CustomEmoji & {
  creator: Pick<DbUser, 'id' | 'name' | 'email' | 'picture'> | null;
};

export class CustomEmojiRepository {
  private db = DatabaseClient.getInstance();

  async create(data: CreateCustomEmojiInput): Promise<CustomEmojiWithRelations> {
    // Not creator.workspaceId — that is only the user's HOME workspace, so a multi-workspace
    // user adding an emoji elsewhere would file it in the wrong tenant.
    const workspaceId = currentWorkspaceId();
    if (!workspaceId) {
      throw new Error('workspaceId required: no tenant context');
    }

    const creator = await this.db.user.findUniqueOrThrow({
      where: { id: data.createdBy },
      select: { id: true, name: true, email: true, picture: true },
    });

    const emoji = await this.db.customEmoji.create({
      data: {
        ...(data.id && { id: data.id }),
        name: data.name,
        url: data.url,
        workspaceId,
        createdBy: data.createdBy,
      },
    });

    return { ...emoji, creator };
  }

  async findAll(): Promise<CustomEmojiWithRelations[]> {
    const emojis = await this.db.customEmoji.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Manually fetch creator data for all emojis
    const creatorIds = emojis.map(e => e.createdBy);

    const creators =
      creatorIds.length > 0
        ? await this.db.user.findMany({
            where: { id: { in: creatorIds } },
            select: { id: true, name: true, email: true, picture: true },
          })
        : [];

    const creatorMap = new Map(creators.map(c => [c.id, c]));

    return emojis.map(emoji => ({
      ...emoji,
      creator: creatorMap.get(emoji.createdBy) || null,
    }));
  }

  async findById(id: string): Promise<CustomEmojiWithRelations | null> {
    const emoji = await this.db.customEmoji.findUnique({
      where: { id },
    });

    if (!emoji) return null;

    // Manually fetch creator data
    const creator = await this.db.user.findUnique({
      where: { id: emoji.createdBy },
      select: { id: true, name: true, email: true, picture: true },
    });

    return { ...emoji, creator };
  }

  async findByName(name: string): Promise<CustomEmoji | null> {
    const workspaceId = currentWorkspaceId();
    if (!workspaceId) return null;
    return await this.db.customEmoji.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
    });
  }

  async findManyByNames(
    names: string[],
    select: { id: true; name: true } = { id: true, name: true }
  ): Promise<Array<{ id: string; name: string }>> {
    if (!names.length) return [];
    return await this.db.customEmoji.findMany({
      where: { name: { in: names } },
      select,
    });
  }

  async delete(id: string): Promise<CustomEmoji> {
    return await this.db.customEmoji.delete({
      where: { id },
    });
  }
}