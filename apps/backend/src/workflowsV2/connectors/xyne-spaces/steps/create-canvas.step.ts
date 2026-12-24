import type { FieldOptionsContext, FieldOptionsPage } from '@xyne/workflow-sdk';
import { BaseActionStep, variableRef, withOptions } from '@xyne/workflow-sdk';
import { derive, UnreadableString } from '@xyne/spec';
import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { CanvasRole, CanvasVisibility } from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod/v3';
import { config as appConfig } from '@/config/env';
import { db } from '@/database/client';
import { readRowFacts } from '@/database/readFacts';
import { buildWorkspaceCanvasUrl, convertMarkdownToBlockNote } from '@/services/canvasService';
import { keyNewCanvas, writeCanvasContent } from '@/utils/canvasContentWriter';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { logger } from '@/utils/logger';
import type { XyneCtx } from '@/workflowsV2/types';
import { channelOptions, noOptions, optionsQuery } from '../options';
import { actorOf, workflowIdOf, workspaceOf } from '../context';
import { channelIssues } from '../validation';
import { sealedText, sealedTextField } from '../../../encryption/sealedInput';
import { holdsEmbeddedSealed } from '../../../encryption/embeddedSealed';
import { isStorageCiphertext, storedOf } from '../../../encryption/workflowTransit';
import type { Checked, ConfigIssue } from '../validation';

const CreateCanvasConfigSchema = z.object({
  // Canvas.title is sealed, so the worker stores it without reading it. So is the body when it
  // holds a run's sealed text: the encryption service builds the canvas blocks from it
  // (canvasContentWriter, template `canvasMarkdownEdit`). A body the author typed is built here, as before.
  title: sealedTextField(),
  content: sealedTextField(z.string()).describe('The canvas body, in markdown'),
  channelId: withOptions(variableRef(z.string())).optional().describe('Channel the canvas belongs to'),
});
type CreateCanvasConfig = z.infer<typeof CreateCanvasConfigSchema>;

const CreateCanvasOutputSchema = z.object({
  canvasId: z.string(),
  canvasUrl: z.string(),
  /** The title: plain text, or the sealed text as it is stored, which a later step carries sealed. */
  title: z.string().optional(),
});
type CreateCanvasOutput = z.infer<typeof CreateCanvasOutputSchema>;

/**
 * Whether the canvas title is blank once trimmed, as the title's schema required before it was
 * sealed: plain text is already trimmed; sealed text is asked of the encryption service (the
 * `textIsEmpty` fact), never read here.
 */
async function isBlankTitle(title: UnreadableString | string, workspaceId: string): Promise<boolean> {
  if (typeof title === 'string') return title === '';
  const facts = await readRowFacts('Canvas', { title }, { title: { textIsEmpty: derive.textIsEmpty } }, workspaceId);
  return facts.title?.textIsEmpty !== false;
}

/** A sealed title as the output carries it: the ciphertext it holds (never read here). */
function storedTitle(title: UnreadableString): { title?: string } {
  const stored = storedOf(title);
  return stored === null ? {} : { title: stored };
}

export class CreateCanvasStep extends BaseActionStep<typeof CreateCanvasConfigSchema, CreateCanvasOutput> {
  readonly type = 'CREATE_CANVAS';
  readonly configSchema = CreateCanvasConfigSchema;
  readonly outputSchema = CreateCanvasOutputSchema;
  readonly name = 'Create a canvas';
  readonly description = 'Creates a canvas from markdown content.';
  readonly category = 'canvas';
  readonly icon = 'FileText';

  override getOptions(
    ctx: FieldOptionsContext<CreateCanvasConfig, Record<string, unknown>, XyneCtx>,
  ): Promise<FieldOptionsPage> {
    return ctx.field === 'channelId' ? channelOptions(optionsQuery(ctx)) : Promise.resolve(noOptions);
  }

  override validateConfig(ctx: Checked<{ channelId?: string }>): Promise<ConfigIssue[]> {
    return channelIssues(ctx, 'channelId', ctx.known.channelId);
  }

  async execute(config: CreateCanvasConfig, ctx: StepExecutionContext): Promise<CreateCanvasOutput> {
    const workspaceId = workspaceOf(ctx, this.type);
    const createdBy = await actorOf(ctx, this.type);
    const title = await sealedText(config.title, { workspaceId, field: 'title', trim: true });
    if (await isBlankTitle(title, workspaceId)) throw new Error('CREATE_CANVAS: the title is empty');
    // The author's own text is plain; text with a run's sealed value in it is made one sealed value, never read here.
    const content: unknown = config.content ?? '';
    const plainBody = typeof content === 'string' && !isStorageCiphertext(content) && !holdsEmbeddedSealed(content);
    // A canvas without a content key stores its body readable, so sealed text has nowhere to go.
    if (!plainBody && !appConfig.ysweet.contentEncryption) {
      throw new Error('CREATE_CANVAS: the content holds encrypted text, and canvas content encryption is off in this deployment');
    }
    const sealedBody = plainBody ? null : await sealedText(content, { workspaceId, field: 'content' });
    if (sealedBody !== null && !(sealedBody instanceof UnreadableString)) throw new Error('CREATE_CANVAS: the content could not be sealed');
    const markdown = plainBody ? content : '';
    const channelId = typeof config.channelId === 'string' && config.channelId.trim() ? config.channelId.trim() : null;

    if (channelId) {
      const channel = await db.channel.findFirst({ where: { id: channelId, workspaceId }, select: { id: true } });
      if (!channel) throw new Error(`Channel ${channelId} not found`);
    }

    const blocks = sealedBody ? [] : await convertMarkdownToBlockNote(markdown);
    if (markdown.trim() && blocks.length === 0) throw new Error('The content could not be turned into canvas blocks');

    const canvasId = uuidv4();
    const now = new Date();
    await db.canvas.create({
      data: {
        id: canvasId,
        title,
        workspaceId,
        content: [],
        isCollaborative: true,
        createdBy,
        visibility: CanvasVisibility.PUBLIC,
        isTemplate: false,
        lastEditedBy: createdBy,
        lastEditedAt: now,
        createdAt: now,
        updatedAt: now,
        channelId,
        metadata: { source: 'workflow', workflowId: workflowIdOf(ctx) },
      },
    });
    await db.canvasParticipant.create({
      data: { id: uuidv4(), canvasId, workspaceId, userId: createdBy, role: CanvasRole.OWNER, joinedAt: now, updatedAt: now },
    });

    await keyNewCanvas(canvasId, { workspaceId });
    if (!(await writeCanvasContent(canvasId, sealedBody ?? blocks))) {
      await db.canvas
        .update({ where: { id: canvasId }, data: { isArchived: true } })
        .catch((err) => logger.error(`[CREATE_CANVAS] Archiving canvas ${canvasId} after a failed sync failed:`, err));
      throw new Error(`Saving canvas ${canvasId} to Y-Sweet failed`);
    }

    vespaQueue
      .addJob({ schema: fileSchema, docId: canvasId, jobType: 'feed', userId: createdBy, app: SubApp.CANVAS, workspaceId })
      .catch((err) => logger.error(`[CREATE_CANVAS] Queuing search indexing for canvas ${canvasId} failed:`, err));

    return {
      canvasId,
      canvasUrl: buildWorkspaceCanvasUrl(workspaceId, canvasId),
      ...(typeof title === 'string' ? { title } : storedTitle(title)),
    };
  }
}
