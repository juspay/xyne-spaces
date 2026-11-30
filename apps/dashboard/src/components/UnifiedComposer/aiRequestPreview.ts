import type { Editor } from '@tiptap/react';
import { cleanEditorText } from '../Composer/Composer.utils';
import {
  EMPTY_COMPOSER_CONTEXT,
  toStreamOverrides,
  type ComposerContext,
} from '../AIScreen/composerContext';
import type { ComposerProject, ComposerWorkspaceMode } from './ComposerContextPickers';
import { RUNTIME_MODE_LABELS, type RuntimeMode } from './ComposerPermissionPicker';
import type { ThinkingLevel } from '../Composer/Composer.types';
import type { ContextSelections } from '../Chat/XyneAISidebar/components/ContextPickerPanel';
import type { UserTag } from '../Chat/XyneAISidebar/utils/XyneAITypes';
import type { ComposerFileAttachment } from '../Composer/useComposerAttachments';

/**
 * How each local CLI would run a permission mode, per T3 Code's adapters
 * (ClaudeAdapterV2 → --permission-mode, CodexAdapterV2 → approval + sandbox).
 */
export function runtimeModeForClis(mode: RuntimeMode): Record<string, string> {
  switch (mode) {
    case 'approval-required':
      return {
        claudeCode: '--permission-mode default',
        codex: 'approval_policy=untrusted, sandbox_mode=read-only',
      };
    case 'auto-accept-edits':
      return {
        claudeCode: '--permission-mode acceptEdits',
        codex: 'approval_policy=on-request, sandbox_mode=workspace-write',
      };
    case 'auto':
      return {
        claudeCode: '--permission-mode auto',
        codex: 'approval_policy=on-request (auto reviewer), sandbox_mode=workspace-write',
      };
    default:
      return {
        claudeCode: '--permission-mode bypassPermissions',
        codex: 'approvals off, sandbox_mode=danger-full-access',
      };
  }
}

export interface AiRequestPreview {
  /** What useXyneAIStream.submitQuery would put on the wire for a new v2 chat. */
  request: Record<string, unknown>;
  /** Our composer's choices the AI request has no field for yet. */
  notSent: Record<string, unknown>;
}

/** The message text exactly as the AI composer reads it (one newline between blocks). */
export function composerText(editor: Editor): string {
  return cleanEditorText(editor.getText({ blockSeparator: '\n' })).trim();
}

/**
 * Runs our composer's state through the AI composer's own pipeline:
 * ComposerContext (what AIComposer.buildContext makes) → toStreamOverrides →
 * the fields submitQuery sends. Nothing here is a copy of that logic, so the
 * preview stays true as it changes.
 */
export function buildAiRequestPreview({
  text,
  project,
  workspace,
  branch,
  runtimeMode,
  model = null,
  modelProvider = null,
  thinkingLevel = null,
  fast = false,
  selections = null,
  agentSlug = null,
  extras = {},
  userTags = {},
  attachments = [],
}: {
  text: string;
  project: ComposerProject | null;
  workspace: ComposerWorkspaceMode;
  branch: string;
  runtimeMode: RuntimeMode;
  /** Pinned model id, or null for the agent's default. */
  model?: string | null;
  modelProvider?: ComposerContext['modelProvider'];
  thinkingLevel?: ThinkingLevel | null;
  fast?: boolean;
  /** What the "@" menu attached, as the AI composer keeps it. */
  selections?: ContextSelections | null;
  /** The agent picked; null is Ask AI. */
  agentSlug?: string | null;
  /** The "+" menu's knowledge scopes, search / canvas switches and sandbox. */
  extras?: Partial<
    Pick<
      ComposerContext,
      | 'collections'
      | 'folderScopes'
      | 'fileScopes'
      | 'webSearchEnabled'
      | 'deepResearchEnabled'
      | 'createCanvasEnabled'
      | 'sandboxMode'
    >
  >;
  /** People mentioned inline. */
  userTags?: Record<string, UserTag>;
  /** Files from the device. */
  attachments?: readonly ComposerFileAttachment[];
}): AiRequestPreview {
  const context: ComposerContext = {
    ...EMPTY_COMPOSER_CONTEXT,
    ...(selections
      ? {
          channels: selections.channels,
          tickets: selections.tickets,
          canvases: selections.canvases,
          transcripts: selections.transcripts,
          recordings: selections.recordings,
          messages: selections.messages ?? [],
          people: selections.people ?? [],
          sharedFiles: selections.sharedFiles ?? [],
          apps: selections.apps ?? [],
        }
      : {}),
    ...extras,
    userTags,
    // The picked project rides as a local folder, with the branch as its metadata.
    localFolders: project ? [{ path: project.path, name: project.name, branch }] : [],
    model,
    modelProvider,
    thinkingLevel,
    fast,
  };
  const ov = toStreamOverrides(context);

  const request: Record<string, unknown> = {
    agentSlug: agentSlug ?? 'ask-ai',
    query: text,
    displayQuery: text,
    channelIds: ov.channelIds,
    ticketIds: ov.ticketIds,
    canvasIds: ov.canvasIds,
    callIds: ov.callIds,
    attachedContext: ov.attachedContext,
    webSearchEnabled: ov.webSearchEnabled,
    deepResearchEnabled: ov.deepResearchEnabled,
    createCanvasEnabled: ov.createCanvasEnabled,
    instant: ov.instant,
    researchContext: ov.researchContext,
    ...(ov.model ? { model: ov.model } : {}),
    ...(ov.model && ov.modelProvider ? { modelProvider: ov.modelProvider } : {}),
    ...(ov.thinkingLevel ? { thinkingLevel: ov.thinkingLevel } : {}),
    ...(ov.speed ? { speed: ov.speed } : {}),
    ...(ov.sandboxMode && ov.sandboxMode !== 'remote' ? { sandboxMode: ov.sandboxMode } : {}),
    version: 'v2',
    // Passed to submitQuery beside the overrides; files go as base64 (shown by size here).
    ...(Object.keys(userTags).length > 0 ? { userTags } : {}),
    ...(attachments.length > 0
      ? {
          attachments: attachments.map(a => ({
            filename: a.filename,
            mimeType: a.mimeType,
            size: a.size,
            data: `<${a.data.length} base64 chars>`,
          })),
        }
      : {}),
  };

  return {
    request,
    notSent: {
      workspace: workspace === 'worktree' ? 'New worktree' : 'Current checkout',
      runtimeMode,
      permissions: RUNTIME_MODE_LABELS[runtimeMode].label,
      // What the desktop app would pass each CLI, if the mode were sent.
      cliFlags: runtimeModeForClis(runtimeMode),
    },
  };
}
