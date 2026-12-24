import type { ReactNode } from 'react';
import type {
  MessageAttachment,
  ReactArtifactManifest,
} from '../../Chat/XyneAISidebar/utils/XyneAITypes';
import type { ArtifactDataRequirement } from './artifactData.constants';
import type { ActionGateRef } from './artifactActionGate';

/** Full project as emitted by the `create-react-artifact` tool, stored as the
 *  attachment's bytes. Mirrors ReactArtifactPayload in xyne-claw-shared. */
export interface ReactArtifactPayload {
  version: number;
  title: string;
  entry: string;
  template: 'react-ts';
  files: Array<{ path: string; content: string }>;
  dependencies: Record<string, string>;
  dataRequirements: ArtifactDataRequirement[];
  /** Declared by the agent when the app calls useXyneMutate. Drives the header
   *  badge only — it grants nothing, since there is no mutation allowlist. */
  writes?: boolean;
  /** Declared when the app calls useXyneAgent. Drives the header badge only. */
  invokesAgents?: boolean;
  /** Agents the app prefers. A narrowing hint: the viewer's own access decides
   *  what actually runs, so this can never grant anything. */
  agents?: string[];
}

/**
 * An artifact as the UI addresses it. `attachmentId` is only usable once the
 * attachment has been persisted — during the run that produced it the id is a
 * client-side placeholder and the bytes arrive inline as `inlineData` instead.
 */
export interface ReactArtifactRef {
  attachmentId: string;
  manifest: ReactArtifactManifest;
  /** Base64 payload present only on the live (just-generated) path. */
  inlineData?: string;
  /** Set once the artifact has been saved, so the header can show its state. */
  savedAppId?: string;
  /** The exact build this turn produced. A thread's app moves on with each
   *  generation, so a card must pin its own version or scrolling back would
   *  show history saying one thing and rendering another. */
  versionId?: string;
}

/**
 * A saved app addressed by its own id rather than by the chat attachment it came
 * from. This is how a published app reaches someone who was never in the
 * originating conversation.
 */
export interface SavedArtifactRef {
  savedAppId: string;
  /** Owners may request a specific build; non-owners always get the pinned one. */
  versionId?: string;
  manifest: ReactArtifactManifest;
}

import type { XyneAppContext } from './artifactData.constants';

export interface ReactArtifactViewProps {
  artifact: ReactArtifactRef;
  /**
   * Where this app is open, handed to the app itself so it can lay itself out
   * for the rail, the Inbox, a channel tab or the Agent Hub. Defaults to the
   * `chat` surface — an artifact rendered inline in a conversation.
   */
  hostContext?: XyneAppContext;
  /** Fill the available height (side panel) instead of the fixed inline height. */
  fill?: boolean;
  /** Shows an expand affordance when the artifact can also open full-screen. */
  onExpand?: (artifact: ReactArtifactRef) => void;
  /** Accessible name for the expand control — it opens the pane for a saved
   *  app and a dialog for anything else, and the label should say which. */
  expandLabel?: string;
  /** Shows a close affordance; set when rendered inside the full-screen dialog. */
  onClose?: () => void;
  /**
   * Replaces the header's title span. Lets a host own that side of the single
   * header row — the App Creation pane puts the app icon, the app's own title
   * and the version dropdown here, rather than stacking a second header above
   * this one. Note the app's title and `payload.title` can legitimately differ:
   * an app keeps its v1 title while a later build may rename itself.
   */
  titleSlot?: ReactNode;
  /**
   * Drops the payload title from the header entirely.
   *
   * For hosts that already name the app above this row — a bar (toolbar, Inbox,
   * channel tab) renders ArtifactAppHost's own header with the app's name,
   * visibility and publish control, so repeating `payload.title` here reads as
   * the same app titled twice. Distinct from `titleSlot`, which REPLACES the
   * title; this removes it and leaves the actions in place.
   */
  hideTitle?: boolean;
  /**
   * Contents of the Settings tab. Supplied by the caller rather than built
   * here: settings are properties of the APP (its icon, later its name and
   * visibility), which this view knows nothing about — it renders a payload.
   * The tab appears only when a caller passes one.
   */
  settingsSlot?: ReactNode;
  headerActions?: ReactNode;
  /** Shows a save affordance. Omitted when already saved or behind the flag. */
  onSave?: (artifact: ReactArtifactRef) => void;
  /** Drives the save button's appearance without the view owning the request. */
  saveState?: 'idle' | 'saving' | 'saved';
  /**
   * Run as a full-window overlay or a floating widget: no header, no boot or
   * error covers (the shell draws its own), and for an overlay a transparent
   * frame. `hostContext` should carry the same surface.
   */
  surfaceMode?: 'overlay' | 'widget';
  /** Surface mode only: called once the app has painted, or when it fails. */
  onSurfaceHealth?: (state: 'ready' | 'failed') => void;
  actionGateRef?: ActionGateRef;
}

/** Narrow an attachment to an artifact ref, or null when it isn't one. */
export function toArtifactRef(attachment: MessageAttachment): ReactArtifactRef | null {
  const manifest = attachment.metadata?.reactArtifact;
  if (!manifest || !attachment.id) return null;
  return {
    attachmentId: attachment.id,
    manifest,
    ...(attachment.data ? { inlineData: attachment.data } : {}),
    // Present for anything generated since session-scoping: the artifact is a
    // version of the conversation's app, not a standalone attachment.
    ...(manifest.appId ? { savedAppId: manifest.appId } : {}),
    ...(manifest.versionId ? { versionId: manifest.versionId } : {}),
  };
}
