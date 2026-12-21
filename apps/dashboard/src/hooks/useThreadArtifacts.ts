import { useEffect, useRef } from 'react';
import { useShowChannelAgentThreads } from './useShowChannelAgentThreads';
import { useQueryClient } from '@tanstack/react-query';
import { artifactWorkspaceTab } from '../components/AIScreen/Workspace/artifactKinds';
import { useConversationArtifacts } from '../components/AIScreen/Workspace/useConversationArtifacts';
import {
  conversationArtifactsQueryKey,
  subscribeToPanelFocus,
  subscribeToThreadPreference,
  type ConversationArtifact,
  type PanelFocusTarget,
  type ThreadPreference,
} from '../services/XyneAI/XyneAIArtifactsService';
import {
  announceNewThreadArtifact,
  announceThreadBrowser,
  closeThreadPanel,
  requestThreadPanel,
  sendThreadPanelCommand,
  setThreadArtifactCount,
  setThreadArtifactsLoadFailed,
} from './useThreadArtifactsPane';

const NO_ARTIFACTS: readonly ConversationArtifact[] = [];
const MAX_REMEMBERED_COMMANDS = 50;
const APPLIED_COMMANDS_KEY = 'xyne:panel-commands-applied-at';
const MAX_SAVED_CONVERSATIONS = 100;

interface AppliedCommands {
  ids: Set<string>;
  latestAt: number;
  savedAt: number;
}

const appliedCommands = new Map<string, AppliedCommands>();

function readSavedCommandTimes(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(APPLIED_COMMANDS_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const times: Record<string, number> = {};
    for (const [conversationId, at] of Object.entries(parsed)) {
      if (typeof at === 'number' && Number.isFinite(at)) {
        times[conversationId] = at;
      }
    }
    return times;
  } catch {
    return {};
  }
}

function saveCommandTime(conversationId: string, at: number): void {
  try {
    const times = readSavedCommandTimes();
    times[conversationId] = at;
    const kept = Object.entries(times)
      .sort(([, a], [, b]) => b - a)
      .slice(0, MAX_SAVED_CONVERSATIONS);
    window.localStorage.setItem(APPLIED_COMMANDS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    return;
  }
}

function appliedFor(conversationId: string): AppliedCommands {
  const known = appliedCommands.get(conversationId);
  if (known) {
    return known;
  }
  const savedAt = readSavedCommandTimes()[conversationId] ?? 0;
  return { ids: new Set<string>(), latestAt: savedAt, savedAt };
}

function takeCommand(conversationId: string, command: { id: string; at: number }): boolean {
  const applied = appliedFor(conversationId);
  if (
    applied.ids.has(command.id) ||
    command.at < applied.latestAt ||
    command.at <= applied.savedAt
  ) {
    return false;
  }
  applied.ids.add(command.id);
  if (applied.ids.size > MAX_REMEMBERED_COMMANDS) {
    const oldest = applied.ids.values().next().value;
    if (oldest !== undefined) applied.ids.delete(oldest);
  }
  applied.latestAt = command.at;
  appliedCommands.set(conversationId, applied);
  saveCommandTime(conversationId, command.at);
  return true;
}

export function openPanelFocus(
  conversationId: string,
  target: PanelFocusTarget,
  command: { id: string; at: number },
): boolean {
  if (!takeCommand(conversationId, command)) {
    return false;
  }
  if ('closePanel' in target) {
    closeThreadPanel(conversationId);
    return true;
  }
  if ('browser' in target) {
    announceThreadBrowser(conversationId);
  } else if ('artifact' in target) {
    announceNewThreadArtifact(
      conversationId,
      target.artifact.id,
      artifactWorkspaceTab(target.artifact.kind),
    );
  } else if (!('panel' in target)) {
    sendThreadPanelCommand(conversationId, target);
  }
  requestThreadPanel(conversationId);
  return true;
}

function newestCreated(
  artifacts: readonly ConversationArtifact[],
  known: ReadonlySet<string>,
): ConversationArtifact | null {
  let newest: ConversationArtifact | null = null;
  for (const artifact of artifacts) {
    if (known.has(artifact.id) || artifact.kind === 'UPLOAD') {
      continue;
    }
    if (!newest || Date.parse(artifact.createdAt) > Date.parse(newest.createdAt)) {
      newest = artifact;
    }
  }
  return newest;
}

const APPLIED_PREFERENCE_KEY = 'xyne:agent-thread-preference-at';

function readAppliedPreferenceAt(): number {
  try {
    return Number(window.localStorage.getItem(APPLIED_PREFERENCE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function takeThreadPreference(preference: ThreadPreference): boolean {
  if (preference.at <= readAppliedPreferenceAt()) {
    return false;
  }
  try {
    window.localStorage.setItem(APPLIED_PREFERENCE_KEY, String(preference.at));
  } catch {
    return false;
  }
  return true;
}

export function useThreadArtifacts(
  conversationId: string | null | undefined,
  lastAgentActivityAt: number | null | undefined,
): void {
  const queryClient = useQueryClient();
  const agentActivityAt = lastAgentActivityAt ?? null;
  const watchedId = conversationId && agentActivityAt !== null ? conversationId : null;
  const { artifacts, isLoading, isError } = useConversationArtifacts(watchedId);
  const seenActivity = useRef<{ conversationId: string; at: number } | null>(null);
  const knownArtifacts = useRef<{ conversationId: string; ids: ReadonlySet<string> } | null>(null);
  const { showChannelAgentThreads, setShowChannelAgentThreads } = useShowChannelAgentThreads();
  const sidebarPreference = useRef({ showChannelAgentThreads, setShowChannelAgentThreads });
  sidebarPreference.current = { showChannelAgentThreads, setShowChannelAgentThreads };

  useEffect(() => {
    if (!watchedId) {
      return;
    }
    return subscribeToThreadPreference(preference => {
      if (!takeThreadPreference(preference)) {
        return;
      }
      const sidebar = sidebarPreference.current;
      if (sidebar.showChannelAgentThreads !== preference.showChannelAgentThreads) {
        sidebar.setShowChannelAgentThreads(preference.showChannelAgentThreads);
      }
    });
  }, [watchedId]);

  useEffect(() => {
    if (!watchedId) {
      return;
    }
    return subscribeToPanelFocus((focusedId, target, command) => {
      if (focusedId === watchedId) {
        openPanelFocus(focusedId, target, command);
      }
    });
  }, [watchedId]);

  useEffect(() => {
    if (!watchedId || agentActivityAt === null) {
      seenActivity.current = null;
      return;
    }
    const seen = seenActivity.current;
    seenActivity.current = { conversationId: watchedId, at: agentActivityAt };
    if (seen?.conversationId === watchedId && seen.at !== agentActivityAt) {
      void queryClient.invalidateQueries({ queryKey: conversationArtifactsQueryKey(watchedId) });
    }
  }, [watchedId, agentActivityAt, queryClient]);

  useEffect(() => {
    if (!conversationId || isLoading) {
      return;
    }
    if (watchedId && isError && artifacts.length === 0) {
      setThreadArtifactsLoadFailed(conversationId);
      return;
    }
    setThreadArtifactCount(conversationId, watchedId ? artifacts.length : 0);
  }, [conversationId, watchedId, artifacts.length, isLoading, isError]);

  useEffect(() => {
    if (!conversationId) {
      knownArtifacts.current = null;
      return;
    }
    if (watchedId && (isLoading || (isError && artifacts.length === 0))) {
      return;
    }
    const current = watchedId ? artifacts : NO_ARTIFACTS;
    const known = knownArtifacts.current;
    knownArtifacts.current = {
      conversationId,
      ids: new Set(current.map(artifact => artifact.id)),
    };
    if (known?.conversationId !== conversationId) {
      return;
    }
    const created = newestCreated(current, known.ids);
    if (created) {
      announceNewThreadArtifact(conversationId, created.id, artifactWorkspaceTab(created.kind));
    }
  }, [conversationId, watchedId, artifacts, isLoading, isError]);
}
