
import { ensureFolderPathTx, createTx, editTx, moveTx, recordVersionTx } from '@/bypassAcl/transactions/SdlcWikiPageStore';
import {
  SDLC_HUB_ITEM_FLAT_RELATION,
  SDLC_HUB_ITEM_RELATION,
  SDLC_MEMBERSHIP_RELATION,
  SDLC_WIKI_FOLDER,
  type SdlcWikiPageAction,
  type WriteSdlcWikiPageInput,
} from '@xyne/shared';
import { type UnreadableString } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { AppError } from '@/middleware/errorHandler';
import { vespaQueue } from '@/queues/vespaQueue';
import { convertMarkdownToBlockNote } from '@/services/canvasService';
import { logger } from '@/utils/logger';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { commitThenWriteCanvas, readCanvasMarkdown, writeCanvasThenCommit } from '../sdlcCanvasSync';
import { ensureHubWikiFolder, ensureRepositoryWikiFolder } from '../hubFolders';
import { mutateMarkdownSection } from '@xyne/shared/canvas/markdownSection';
import { isSdlcHubAdmin } from '../sdlcChannelMembership';
import type { Db } from '@/database/db';

export interface WikiScopeInput {
  workspaceId: string;
  actorUserId: string;
  channelId: string;
  repoId?: string;
}

export interface WikiScope {
  workspaceId: string;
  actorUserId: string;
  channelId: string;
  projectId: string;
  folderId: string;
}

export interface WikiPageEntry {
  canvasId: string;
  /** The canvas title, sealed. */
  title: UnreadableString;
  folderPath: string;
  archived: boolean;
  lastCommitSha: string | null;
  updatedAt: string;
}

export type PageAction<T extends SdlcWikiPageAction['action']> = Extract<SdlcWikiPageAction, { action: T }>;

function splitFolderPath(folderPath: string | undefined): string[] {
  return (folderPath ?? '')
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);
}

export function versionName(action: string, commitSha: string | undefined): string {
  return commitSha ? `Wiki ${commitSha.slice(0, 12)}: ${action}` : `Wiki: ${action}`;
}

export class SdlcWikiPageStore {
  constructor(readonly prisma: Db = DatabaseClient.getInstance()) {}

  async listPages(input: WikiScopeInput & { includeArchived?: boolean }): Promise<WikiPageEntry[]> {
    return this.pagesIn(await this.scope(input, true), input.includeArchived ?? false);
  }

  private async pagesIn(scope: WikiScope, includeArchived: boolean): Promise<WikiPageEntry[]> {
    const tree = await this.tree(scope);
    const canvases = await this.prisma.canvas.findMany({
      where: { id: { in: [...tree.canvasParents.keys()] }, channelId: scope.channelId },
      select: {
        id: true,
        title: true,
        updatedAt: true,
        sdlcArtifact: { select: { artifactStatus: true, generationCommit: true } },
      },
    });
    return canvases
      .map((canvas) => ({
        canvasId: canvas.id,
        title: canvas.title,
        folderPath: tree.folderPath(tree.canvasParents.get(canvas.id)!),
        archived: canvas.sdlcArtifact?.artifactStatus === 'ARCHIVED',
        lastCommitSha: canvas.sdlcArtifact?.generationCommit ?? null,
        updatedAt: canvas.updatedAt.toISOString(),
      }))
      .filter((page) => includeArchived || !page.archived)
      // By folder; titles are sealed, so pages within a folder keep a stable order by id.
      .sort((left, right) =>
        left.folderPath.localeCompare(right.folderPath) || left.canvasId.localeCompare(right.canvasId)
      );
  }

  async write(input: WriteSdlcWikiPageInput): Promise<WikiPageEntry> {
    await this.requireWriter(input);
    const scope = await this.scope(input);
    const { page } = input;
    switch (page.action) {
      case 'create':
        return this.create(scope, page, input.generationCommit);
      case 'update':
      case 'replace_section':
      case 'insert_section':
      case 'remove_section':
        return this.edit(scope, page, input.generationCommit);
      case 'move':
        return this.move(scope, page);
    }
  }

  private async requireWriter(input: Pick<WriteSdlcWikiPageInput, 'channelId' | 'actorUserId' | 'repoId' | 'generationCommit'>): Promise<void> {
    if (
      !(await this.isGenerationRun(input))
      && !(await isSdlcHubAdmin(this.prisma, { userId: input.actorUserId }, input.channelId))
    ) {
      throw new AppError('Only hub admins can edit the Wiki', 403);
    }
  }

  /** A Wiki page's text edited as a canvas (/canvas/claw): the rule of `write`, then the page in that scope. */
  async requireWritablePage(input: WikiScopeInput & { generationCommit?: string }, canvasId: string) {
    await this.requireWriter(input);
    const scope = await this.scope(input);
    return { scope, page: await this.requirePage(scope, canvasId) };
  }

  /** Wiki generation ran as a workflow V2 run, which this build no longer has: no write is one. */
  isGenerationRun(
    _input: Pick<WriteSdlcWikiPageInput, 'channelId' | 'actorUserId' | 'repoId' | 'generationCommit'>,
  ): Promise<boolean> {
    return Promise.resolve(false);
  }

  /** A public hub's Wiki is readable by the workspace; writing still needs membership. */
  private async scope(input: WikiScopeInput, read = false): Promise<WikiScope> {
    const member = { participants: { some: { userId: input.actorUserId } } };
    const channel = await this.prisma.channel.findFirst({
      where: {
        id: input.channelId,
        workspaceId: input.workspaceId,
        type: 'SDLC',
        ...(read ? { OR: [{ visibility: 'PUBLIC' }, member] } : member),
      },
      select: { projectId: true },
    });
    if (!channel?.projectId) throw new AppError('SDLC hub not found', 404);
    const actor = { workspaceId: input.workspaceId, userId: input.actorUserId };
    let folderId: string;
    if (input.repoId) {
      const [membership, repo] = await Promise.all([
        this.prisma.sdlcEntityLink.findFirst({
          where: {
            channelId: input.channelId,
            sourceType: 'CHANNEL',
            targetType: 'REPOSITORY',
            targetId: input.repoId,
            relationType: SDLC_MEMBERSHIP_RELATION,
          },
          select: { id: true },
        }),
        this.prisma.repo.findFirst({
          where: { id: input.repoId, workspaceId: input.workspaceId },
          select: { id: true, name: true },
        }),
      ]);
      if (!membership || !repo) {
        throw new AppError('This repository is not part of that SDLC hub', 404);
      }
      folderId = await ensureRepositoryWikiFolder(this.prisma, actor, input.channelId, repo);
    } else {
      folderId = await ensureHubWikiFolder(this.prisma, actor, input.channelId);
    }
    return {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      channelId: input.channelId,
      projectId: channel.projectId,
      folderId,
    };
  }

  private async tree(scope: WikiScope) {
    const descendants = await this.prisma.sdlcEntityLink.findMany({
      where: {
        channelId: scope.channelId,
        sourceType: 'FOLDER',
        sourceId: scope.folderId,
        relationType: SDLC_HUB_ITEM_FLAT_RELATION,
      },
      select: { targetId: true },
    });
    const placements = descendants.length
      ? await this.prisma.sdlcEntityLink.findMany({
          where: {
            channelId: scope.channelId,
            relationType: SDLC_HUB_ITEM_RELATION,
            targetId: { in: descendants.map((edge) => edge.targetId) },
          },
          select: { sourceId: true, targetType: true, targetId: true },
        })
      : [];
    const folderParents = new Map<string, string>();
    const canvasParents = new Map<string, string>();
    for (const edge of placements) {
      (edge.targetType === 'FOLDER' ? folderParents : canvasParents).set(edge.targetId, edge.sourceId);
    }
    const folders = folderParents.size
      ? await this.prisma.sdlcFolder.findMany({
          where: { id: { in: [...folderParents.keys()] } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(folders.map((folder) => [folder.id, folder.name]));
    const folderPath = (folderId: string): string => {
      const segments: string[] = [];
      for (let id = folderId; id !== scope.folderId && segments.length < 64; ) {
        const name = names.get(id);
        const parent = folderParents.get(id);
        if (!name || !parent) break;
        segments.unshift(name);
        id = parent;
      }
      return segments.join('/');
    };
    return { folderParents, canvasParents, names, folderPath };
  }

  private async ensureFolderPath(scope: WikiScope, folderPath: string | undefined): Promise<string> {
    const actor = { workspaceId: scope.workspaceId, userId: scope.actorUserId };
    let parentId = scope.folderId;
    for (const name of splitFolderPath(folderPath)) {
      const parent = parentId;
      parentId = await ensureFolderPathTx(this, parent, name, scope, actor);
    }
    return parentId;
  }

  private async wikiTypeFolderId(scope: WikiScope): Promise<string> {
    const folder = await this.prisma.canvasFolder.upsert({
      where: {
        projectId_channelId_name: {
          projectId: scope.projectId,
          channelId: scope.channelId,
          name: SDLC_WIKI_FOLDER,
        },
      },
      create: {
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        channelId: scope.channelId,
        name: SDLC_WIKI_FOLDER,
        createdBy: scope.actorUserId,
      },
      update: {},
      select: { id: true },
    });
    return folder.id;
  }

  private async requirePage(scope: WikiScope, canvasId: string) {
    const placement = await this.prisma.sdlcEntityLink.findFirst({
      where: {
        channelId: scope.channelId,
        sourceType: 'FOLDER',
        sourceId: scope.folderId,
        targetType: 'CANVAS',
        targetId: canvasId,
        relationType: SDLC_HUB_ITEM_FLAT_RELATION,
      },
      select: { id: true },
    });
    const canvas = placement
      ? await this.prisma.canvas.findFirst({
          where: { id: canvasId, channelId: scope.channelId },
          select: { id: true, title: true, content: true, createdBy: true },
        })
      : null;
    if (!canvas) throw new AppError('Wiki page not found in this scope', 404);
    return canvas;
  }

  private async create(
    scope: WikiScope,
    page: PageAction<'create'>,
    commitSha: string | undefined
  ): Promise<WikiPageEntry> {
    const [parentId, typeFolderId] = await Promise.all([
      this.ensureFolderPath(scope, page.folderPath),
      this.wikiTypeFolderId(scope),
    ]);
    const content = await convertMarkdownToBlockNote(page.markdown);
    const actor = { workspaceId: scope.workspaceId, userId: scope.actorUserId };
    const { artifact: canvasId, written } = await commitThenWriteCanvas(
      () => createTx(this, scope, page, typeFolderId, commitSha, actor, parentId),
      content,
    );
    await recordVersionTx(this, scope, canvasId, page.markdown, written, commitSha);
    this.index(scope, canvasId);
    return this.entry(scope, canvasId);
  }

  private async edit(
    scope: WikiScope,
    page: PageAction<'update' | 'replace_section' | 'insert_section' | 'remove_section'>,
    commitSha: string | undefined
  ): Promise<WikiPageEntry> {
    const existing = await this.requirePage(scope, page.canvasId);
    let markdown: string;
    if (page.action === 'update') {
      markdown = page.markdown;
    } else {
      const current = await readCanvasMarkdown(existing);
      try {
        markdown = mutateMarkdownSection({
          markdown: current,
          action: page.action,
          heading: page.heading,
          ...(page.action === 'remove_section' ? {} : { sectionMarkdown: page.markdown }),
        });
      } catch (error) {
        throw new AppError((error as Error).message, (error as { status: number }).status);
      }
    }
    const content = await convertMarkdownToBlockNote(markdown);
    await writeCanvasThenCommit(
      existing.id,
      content,
      (written) => editTx(this, existing, page, written.content, written.baseRev, scope, markdown, commitSha),
    );
    this.index(scope, existing.id);
    return this.entry(scope, existing.id);
  }

  private async move(scope: WikiScope, page: PageAction<'move'>): Promise<WikiPageEntry> {
    const existing = await this.requirePage(scope, page.canvasId);
    const parentId = await this.ensureFolderPath(scope, page.folderPath);
    await moveTx(this, scope, existing, parentId, page);
    return this.entry(scope, existing.id);
  }

  private async entry(scope: WikiScope, canvasId: string): Promise<WikiPageEntry> {
    const page = (await this.pagesIn(scope, true)).find((candidate) => candidate.canvasId === canvasId);
    if (!page) throw new AppError('Wiki page not found in this scope', 404);
    return page;
  }

  private index(scope: WikiScope, canvasId: string): void {
    void vespaQueue
      .addJob({
        schema: fileSchema,
        jobType: 'feed',
        docId: canvasId,
        userId: scope.actorUserId,
        workspaceId: scope.workspaceId,
        app: SubApp.CANVAS,
      })
      .catch((error) => {
        logger.warn('[SDLC] failed to enqueue wiki page indexing', {
          canvasId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

export const sdlcWikiPageStore = new SdlcWikiPageStore();
