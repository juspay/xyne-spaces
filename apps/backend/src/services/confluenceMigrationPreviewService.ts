import type { ConfluenceSectionMapping } from '@/services/confluence/confluenceImportService';
import { CanvasVisibility } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { confluencePageValue } from '@xyne/transform';
import {
  ConfluenceClient,
  confluencePageOfRecord,
  type ConfluenceContentRestrictions,
  type ConfluenceUser,
} from '@/services/confluence/confluenceClient';
import { resolveConfluenceCanvasVisibility, type ConfluenceRestrictionDecision } from '@/services/confluence/contentRestrictions';
import { migrationGatewayEnabled } from '@/services/migrationGateway';
import {
  buildConfluencePageTree,
  countChildrenByParentId,
  getConfluenceTopLevelSections,
} from '@/services/confluence/pageTree';
import { DatabaseClient } from '@/database/client';

export interface ConfluenceMigrationPreviewInput {
  spaceKey: string;
  targetProjectId?: string;
  targetChannelId?: string;
  targetChannelName?: string;
  workspaceId?: string;
  sectionMappings?: Record<string, ConfluenceSectionMapping>;
}

/**
 * Page and section titles are as `canvases.title` stores them (ciphertext through the migration
 * gateway), answered as `unreadableString()`; people, ids and counts are readable.
 */
export type ConfluenceMigrationPreviewResult = {
  spaceKey: string;
  spaceName: string;
  totalPages: number;
  leafPages: number;
  containerPages: number;
  containerPagesWithContent: number;
  expectedCanvasPages: number;
  rootPages: Array<{ id: string; title: UnreadableString; childPages: number }>;
  sections: Array<{
    id: string;
    title: UnreadableString;
    childPages: number;
    destination: ConfluenceSectionMapping;
  }>;
  targetProject: { id: string; name: string; code: string | null } | null;
  targetChannel: { id: string; name: string; projectId: string | null } | null;
  projectChannels: Array<{ id: string; name: string }>;
  visibilitySummary: {
    publicCanvases: number;
    privateCanvases: number;
    readRestrictedPages: number;
    unknownRestrictionPages: number;
  };
  pageAuthorSamples: Array<{
    id: string;
    title: UnreadableString;
    isLeafPage: boolean;
    xyneVisibility: CanvasVisibility | null;
    hasReadRestriction: boolean | null;
    restrictionStatus: 'checked' | 'unknown' | null;
    createdDate: string | null;
    createdBy: ConfluencePreviewUser | null;
    lastUpdatedAt: string | null;
    lastUpdatedBy: ConfluencePreviewUser | null;
  }>;
  suggestedConfig: {
    spaceKey: string;
    projectId?: string;
    projectName: string;
    defaultDestination: 'channelFolder';
    sectionMappings?: Record<string, ConfluenceSectionMapping>;
  };
  warnings: string[];
};

interface ConfluencePreviewUser {
  accountId: string | null;
  email: string | null;
  displayName: string | null;
  publicName: string | null;
  username: string | null;
  userKey: string | null;
}

const db = DatabaseClient.getInstance();

class ConfluenceMigrationPreviewService {
  private client?: ConfluenceClient;

  constructor(client?: ConfluenceClient) {
    this.client = client;
  }

  private getClient(): ConfluenceClient {
    if (!this.client) {
      this.client = ConfluenceClient.fromEnv();
    }
    return this.client;
  }

  async preview(input: ConfluenceMigrationPreviewInput): Promise<ConfluenceMigrationPreviewResult> {
    const spaceKey = input.spaceKey.trim();
    if (!input.workspaceId) {
      throw new Error('workspaceId is required to preview a Confluence import');
    }
    const warnings: string[] = [];
    const client = this.getClient();
    const contentRestrictionCache = new Map<string, Promise<ConfluenceContentRestrictions>>();

    const [space, records] = await Promise.all([
      client.readSpace(spaceKey),
      client.readPageRecords(spaceKey, input.workspaceId),
    ]);
    const recordById = new Map(records.map(record => [record.id, record]));
    const pages = records.map(confluencePageOfRecord);

    const tree = buildConfluencePageTree(pages);
    const nodeById = tree.nodeById;
    const childCountByParentId = countChildrenByParentId(nodeById);
    const leafPages = [...nodeById.values()].filter(node => !node.isVirtual && node.children.length === 0).length;
    const containerPages = pages.length - leafPages;
    const roots = tree.roots;
    const realImportNodes = [...nodeById.values()].filter(node => {
      if (node.isVirtual) return false;
      if (node.children.length === 0) return true;
      return recordById.get(node.page.id)?.hasMeaningfulContent === true;
    });
    const containerPagesWithContent = realImportNodes.filter(node => node.children.length > 0).length;
    const expectedCanvasPages = realImportNodes.length;
    const restrictionDecisionByPageId = new Map<string, ConfluenceRestrictionDecision>();

    if (roots.length === 0 && pages.length > 0) {
      warnings.push('No root page could be detected from Confluence ancestors; using all pages as top-level sections.');
    }
    if (roots.length > 1) {
      warnings.push(`Space has ${roots.length} root pages. Preview treats each root as a top-level section.`);
    }

    const sections = getConfluenceTopLevelSections(roots, childCountByParentId);
    await this.mapWithConcurrency(realImportNodes, 8, async (node) => {
      const decision = await resolveConfluenceCanvasVisibility(
        node.page,
        contentId => this.fetchContentRestrictionsCached(contentId, contentRestrictionCache),
      );
      restrictionDecisionByPageId.set(node.page.id, decision);
      if (decision.status === 'unknown') {
        warnings.push(
          `Could not determine Confluence read restrictions for page ${node.page.id}; execute will migrate it as PRIVATE. ${decision.error || ''}`.trim(),
        );
      }
    });

    const visibilitySummary = [...restrictionDecisionByPageId.values()].reduce(
      (acc, decision) => {
        if (decision.visibility === CanvasVisibility.PUBLIC) acc.publicCanvases += 1;
        if (decision.visibility === CanvasVisibility.PRIVATE) acc.privateCanvases += 1;
        if (decision.hasReadRestriction === true) acc.readRestrictedPages += 1;
        if (decision.status === 'unknown') acc.unknownRestrictionPages += 1;
        return acc;
      },
      { publicCanvases: 0, privateCanvases: 0, readRestrictedPages: 0, unknownRestrictionPages: 0 },
    );
    let targetProject: ConfluenceMigrationPreviewResult['targetProject'] = null;
    let targetChannel: ConfluenceMigrationPreviewResult['targetChannel'] = null;
    let projectChannels: ConfluenceMigrationPreviewResult['projectChannels'] = [];
    let targetProjectId = input.targetProjectId;

    if (input.targetChannelId || input.targetChannelName) {
      if (!input.workspaceId) {
        throw new Error('workspaceId is required when resolving a target channel');
      }

      targetChannel = await this.resolveTargetChannel({
        channelId: input.targetChannelId,
        channelName: input.targetChannelName,
        workspaceId: input.workspaceId,
      });
      targetProjectId = targetChannel.projectId ?? undefined;
    }

    if (targetProjectId) {
      const project = await db.project.findUnique({
        where: { id: targetProjectId },
        select: { id: true, name: true, code: true },
      });
      if (!project) {
        throw new Error(`Target project ${targetProjectId} not found`);
      }
      targetProject = project;

      projectChannels = await db.channel.findMany({
        where: { projectId: targetProjectId, isArchived: false },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      });
    }

    const channelIds = new Set(projectChannels.map(channel => channel.id));
    const sectionMappings = input.sectionMappings || {};
    // A mapping names its section by id, or by title while titles are readable (gateway off):
    // through the gateway a title is ciphertext, which can't be compared.
    const titlesReadable = !migrationGatewayEnabled();
    const mappingKeyOf = (section: { id: string; title: string }): string | undefined =>
      section.id in sectionMappings ? section.id : titlesReadable && section.title in sectionMappings ? section.title : undefined;
    const matchedKeys = new Set(sections.map(mappingKeyOf).filter((key): key is string => key !== undefined));
    for (const [sectionKey, mapping] of Object.entries(sectionMappings)) {
      if (!matchedKeys.has(sectionKey)) {
        warnings.push(`Section mapping "${sectionKey}" does not match a detected top-level section${titlesReadable ? '' : ' id'}.`);
      }
      if (mapping.type === 'channel' && mapping.channelId && targetProjectId && !channelIds.has(mapping.channelId)) {
        warnings.push(`Mapped channel ${mapping.channelId} for "${sectionKey}" was not found in target project.`);
      }
    }

    const suggestedMappings: Record<string, ConfluenceSectionMapping> = {};
    for (const section of sections) {
      const key = mappingKeyOf(section);
      if (key) suggestedMappings[key] = sectionMappings[key]!;
    }

    return {
      spaceKey: space.key,
      spaceName: space.name,
      totalPages: pages.length,
      leafPages,
      containerPages,
      containerPagesWithContent,
      expectedCanvasPages,
      rootPages: roots.map(root => ({
        id: root.page.id,
        title: UnreadableString.make(root.page.title),
        childPages: childCountByParentId.get(root.page.id) || 0,
      })),
      sections: sections.map(section => {
        const key = mappingKeyOf(section);
        return {
          ...section,
          title: UnreadableString.make(section.title),
          destination: (key && suggestedMappings[key]) || { type: section.childPages > 0 ? 'channelFolder' : 'channel' },
        };
      }),
      targetProject,
      targetChannel,
      projectChannels,
      visibilitySummary,
      pageAuthorSamples: records.slice(0, 25).map(page => ({
        id: page.id,
        title: UnreadableString.make(page.values[confluencePageValue.title] ?? ''),
        isLeafPage: nodeById.get(page.id)?.children.length === 0,
        xyneVisibility: restrictionDecisionByPageId.get(page.id)?.visibility || null,
        hasReadRestriction: restrictionDecisionByPageId.get(page.id)?.hasReadRestriction ?? null,
        restrictionStatus: restrictionDecisionByPageId.get(page.id)?.status || null,
        createdDate: page.history?.createdDate || null,
        createdBy: this.toPreviewUser(page.history?.createdBy ?? undefined),
        lastUpdatedAt: page.history?.lastUpdated?.when || page.version.when || null,
        lastUpdatedBy: this.toPreviewUser(page.history?.lastUpdated?.by ?? undefined),
      })),
      suggestedConfig: {
        spaceKey: space.key,
        ...(targetProjectId ? { projectId: targetProjectId } : {}),
        projectName: space.name,
        defaultDestination: 'channelFolder',
        ...(Object.keys(suggestedMappings).length > 0 ? { sectionMappings: suggestedMappings } : {}),
      },
      warnings,
    };
  }

  private async resolveTargetChannel(input: {
    channelId?: string;
    channelName?: string;
    workspaceId: string;
  }): Promise<{ id: string; name: string; projectId: string | null }> {
    if (input.channelId) {
      const channel = await db.channel.findFirst({
        where: {
          id: input.channelId,
          workspaceId: input.workspaceId,
          isArchived: false,
        },
        select: { id: true, name: true, projectId: true },
      });

      if (!channel) {
        throw new Error(`Target channel ${input.channelId} not found`);
      }

      return channel;
    }

    const channelName = input.channelName?.trim();
    if (!channelName) {
      throw new Error('targetChannelId or targetChannelName is required');
    }

    const channels = await db.channel.findMany({
      where: {
        workspaceId: input.workspaceId,
        name: { equals: channelName, mode: 'insensitive' },
        isArchived: false,
      },
      select: { id: true, name: true, projectId: true },
      take: 2,
    });

    if (channels.length === 0) {
      throw new Error(`Target channel "${channelName}" not found`);
    }
    if (channels.length > 1) {
      throw new Error(`Target channel "${channelName}" matched multiple channels; select the channel from the UI`);
    }

    return channels[0]!;
  }

  private fetchContentRestrictionsCached(
    contentId: string,
    contentRestrictionCache: Map<string, Promise<ConfluenceContentRestrictions>>,
  ): Promise<ConfluenceContentRestrictions> {
    const cached = contentRestrictionCache.get(contentId);
    if (cached) return cached;

    const promise = this.getClient().readContentRestrictions(contentId);
    contentRestrictionCache.set(contentId, promise);
    return promise;
  }

  private async mapWithConcurrency<T>(
    items: T[],
    concurrency: number,
    mapper: (item: T) => Promise<void>,
  ): Promise<void> {
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      for (;;) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        const item = items[currentIndex];
        if (!item) return;
        await mapper(item);
      }
    });
    await Promise.all(workers);
  }

  private toPreviewUser(user?: ConfluenceUser): ConfluencePreviewUser | null {
    if (!user) return null;

    return {
      accountId: user.accountId || null,
      email: user.email || user.emailAddress || null,
      displayName: user.displayName || null,
      publicName: user.publicName || null,
      username: user.username || null,
      userKey: user.userKey || null,
    };
  }
}

export const confluenceMigrationPreviewService = new ConfluenceMigrationPreviewService();
