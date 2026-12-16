import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from '@/utils/toast';
import { Invitation, UserStatus, WorkspaceRole } from '@xyne/shared';
import { useUsers } from './useUsers';
import { useCachedQuery } from './useCachedQuery';
import { queries } from '../zero/queries';
import { apiInstance } from '../services/clients/apiClient';
import { extractEmail, extractName, splitGuestEntries } from '../utils/participantUtils';

export type InviteEntryStatus =
  | 'ready'
  | 'invalid'
  | 'sending'
  | 'sent'
  | 'pending'
  | 'member'
  | 'invited'
  | 'failed';

export interface InviteEntry {
  id: string;
  email: string;
  label: string;
  status: InviteEntryStatus;
  error?: string | undefined;
}

export interface InviteResult {
  email: string;
  error?: string;
  pending?: boolean;
}

export type InviteSummary = Record<'sent' | 'pending' | 'member' | 'invited' | 'failed', number>;

export const MAX_INVITES_PER_BATCH = 100;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CONCURRENT_INVITES = 5;
const SENDABLE_STATUSES = new Set<InviteEntryStatus>(['ready', 'failed']);
const SETTLED_STATUSES = new Set<InviteEntryStatus>(['sent', 'pending', 'member', 'invited']);
const SETTLE_DELAY_MS = 900;

const normalizeEmail = (part: string): string =>
  extractEmail(part)
    .replace(/^(mailto:|')+/, '')
    .replace(/[.,;:!?']+$/, '');

const mergeEntries = (entries: InviteEntry[], raw: string): InviteEntry[] => {
  const next = [...entries];
  const seen = new Set(entries.map(entry => entry.id));
  for (const part of raw.includes('@') ? splitGuestEntries(raw) : [raw]) {
    const email = normalizeEmail(part);
    const isValid = EMAIL_PATTERN.test(email);
    const id = isValid ? email : part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    next.push({
      id,
      email: isValid ? email : '',
      label: isValid ? (extractName(part) ?? email) : id,
      status: isValid ? 'ready' : 'invalid',
    });
  }
  return next;
};

const getOutcome = (result: InviteResult): InviteEntryStatus => {
  if (!result.error) return result.pending ? 'pending' : 'sent';
  if (/already a (non-guest )?member|already has guest access/i.test(result.error)) {
    return 'member';
  }
  if (/already exists/i.test(result.error)) return 'invited';
  return 'failed';
};

export const getSummaryText = (summary: InviteSummary, onlyEmail?: string): string => {
  if (onlyEmail && summary.sent === 1) return `Invited ${onlyEmail}`;
  const total = Object.values(summary).reduce((sum, count) => sum + count, 0);
  if (summary.sent === total) return total === 1 ? 'Invitation sent' : `All ${total} invited`;
  return [
    summary.sent && `${summary.sent} invited`,
    summary.pending && `${summary.pending} awaiting admin approval`,
    summary.member && `${summary.member} already in the workspace`,
    summary.invited && `${summary.invited} already invited`,
    summary.failed && `${summary.failed} failed`,
  ]
    .filter(Boolean)
    .join(' · ');
};

const getInviteErrorMessage = (error: unknown): string => {
  if (axios.isAxiosError<{ error?: string; message?: string }>(error)) {
    return (
      error.response?.data?.error ??
      error.response?.data?.message ??
      error.message ??
      'Failed to send invitation'
    );
  }

  return error instanceof Error ? error.message : 'Failed to send invitation';
};

export const sendInvitations = async (
  emails: string[],
  role: WorkspaceRole,
  workspaceId: string,
  entity?: { entityId: string; entityType: string },
  onResult?: (result: InviteResult) => void,
): Promise<InviteResult[]> => {
  const queue = [...emails];
  const results: InviteResult[] = [];
  const worker = async (): Promise<void> => {
    for (let email = queue.shift(); email; email = queue.shift()) {
      let result: InviteResult;
      try {
        const response = await apiInstance.post<{ pendingApproval?: boolean }>('/invitations', {
          email,
          role,
          workspaceId,
          ...(role === WorkspaceRole.GUEST && entity ? entity : {}),
        });
        result = { email, pending: response.data?.pendingApproval === true };
      } catch (error) {
        result = { email, error: getInviteErrorMessage(error) };
      }
      results.push(result);
      onResult?.(result);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_INVITES, emails.length) }, worker),
  );
  return results;
};

interface UseBulkInviteOptions {
  workspaceId: string | undefined;
  entity?: { entityId: string; entityType: string } | undefined;
  enabled: boolean;
}

export const useBulkInvite = ({ workspaceId, entity, enabled }: UseBulkInviteOptions) => {
  const workspaceUsers = useUsers();
  const [allInvitations] = useCachedQuery(queries.getAllInvitations({}), { enabled });
  const inputRef = useRef<HTMLInputElement>(null);
  const undoToastRef = useRef<string | number | null>(null);
  const [entries, setEntries] = useState<InviteEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<{
    counts: InviteSummary;
    onlyEmail?: string | undefined;
  } | null>(null);
  const [isInviting, setIsInviting] = useState(false);

  const entityId = entity?.entityId;
  const entityType = entity?.entityType;

  const memberEmails = useMemo(
    () =>
      new Set(
        workspaceUsers
          .filter(
            workspaceUser =>
              workspaceUser.status === UserStatus.ACTIVE &&
              workspaceUser.email &&
              (!entityId || workspaceUser.role !== WorkspaceRole.GUEST),
          )
          .map(workspaceUser => workspaceUser.email.toLowerCase()),
      ),
    [workspaceUsers, entityId],
  );

  const pendingInviteEmails = useMemo(() => {
    const now = Date.now();
    return new Set(
      (allInvitations ?? [])
        .filter(
          (invitation: Invitation) =>
            invitation.workspaceId === workspaceId &&
            (invitation.entityId ?? '') === (entityId ?? '') &&
            !invitation.acceptedAt &&
            (!invitation.expiredAt || invitation.expiredAt > now),
        )
        .map((invitation: Invitation) => invitation.email.toLowerCase()),
    );
  }, [allInvitations, workspaceId, entityId]);

  const statusOf = useCallback(
    (entry: InviteEntry): InviteEntryStatus => {
      if (entry.status !== 'ready') return entry.status;
      if (memberEmails.has(entry.email)) return 'member';
      if (pendingInviteEmails.has(entry.email)) return 'invited';
      return 'ready';
    },
    [memberEmails, pendingInviteEmails],
  );

  const sendableCount = entries.filter(entry => SENDABLE_STATUSES.has(statusOf(entry))).length;
  const batchCount = Math.min(sendableCount, MAX_INVITES_PER_BATCH);
  const invalidCount = entries.filter(entry => entry.status === 'invalid').length;
  const alreadyCount = entries.filter(
    entry => entry.status === 'ready' && statusOf(entry) !== 'ready',
  ).length;
  const onlyRetries = sendableCount > 0 && entries.every(entry => statusOf(entry) !== 'ready');
  const isFinished = !!summary && !invalidCount && !sendableCount;
  const failureReasons = Array.from(
    entries
      .filter(entry => entry.status === 'failed' && entry.error)
      .reduce(
        (reasons, entry) =>
          reasons.set(entry.error ?? '', (reasons.get(entry.error ?? '') ?? 0) + 1),
        new Map<string, number>(),
      ),
  ).slice(0, 2);

  const commitDraft = (): void => {
    if (!draft.trim()) return;
    setSummary(null);
    setEntries(previous => mergeEntries(previous, draft));
    setDraft('');
  };

  const sendableEmails = (): string[] =>
    (draft.trim() ? mergeEntries(entries, draft) : entries)
      .filter(entry => SENDABLE_STATUSES.has(statusOf(entry)))
      .slice(0, MAX_INVITES_PER_BATCH)
      .map(entry => entry.email);

  const submit = async (
    role: WorkspaceRole,
  ): Promise<{ counts: InviteSummary; remaining: number } | null> => {
    if (!workspaceId) return null;
    const all = draft.trim() ? mergeEntries(entries, draft) : entries;
    setDraft('');
    const targets = all
      .filter(entry => SENDABLE_STATUSES.has(statusOf(entry)))
      .slice(0, MAX_INVITES_PER_BATCH);
    const skipped = all.filter(entry => entry.status === 'ready' && statusOf(entry) !== 'ready');

    if (!targets.length) {
      setEntries(all);
      inputRef.current?.focus();
      return null;
    }

    const targetIds = new Set(targets.map(entry => entry.id));
    setEntries(
      all.map(entry => {
        if (targetIds.has(entry.id)) return { ...entry, status: 'sending', error: undefined };
        if (entry.status === 'ready') return { ...entry, status: statusOf(entry) };
        return entry;
      }),
    );
    setSummary(null);
    setProgress({ done: 0, total: targets.length });
    setIsInviting(true);
    try {
      const results = await sendInvitations(
        targets.map(entry => entry.email),
        role,
        workspaceId,
        entityId && entityType ? { entityId, entityType } : undefined,
        result => {
          const outcome = getOutcome(result);
          setEntries(previous =>
            previous.map(entry =>
              entry.email === result.email && entry.status === 'sending'
                ? {
                    ...entry,
                    status: outcome,
                    error: outcome === 'failed' ? result.error : undefined,
                  }
                : entry,
            ),
          );
          setProgress(previous => previous && { ...previous, done: previous.done + 1 });
        },
      );

      const counts: InviteSummary = { sent: 0, pending: 0, member: 0, invited: 0, failed: 0 };
      for (const result of results) {
        counts[getOutcome(result) as keyof InviteSummary] += 1;
      }
      for (const entry of skipped) {
        counts[statusOf(entry) as keyof InviteSummary] += 1;
      }
      setSummary({
        counts,
        onlyEmail: targets.length === 1 && !skipped.length ? targets[0]?.email : undefined,
      });
      window.setTimeout(() => {
        setEntries(previous => previous.filter(entry => !SETTLED_STATUSES.has(entry.status)));
      }, SETTLE_DELAY_MS);
      const remaining =
        all.filter(entry => SENDABLE_STATUSES.has(statusOf(entry))).length - targets.length;
      return { counts, remaining };
    } finally {
      setIsInviting(false);
      setProgress(null);
    }
  };

  const addEntries = (raw: string): void => {
    setSummary(null);
    setEntries(previous => mergeEntries(previous, raw));
  };

  const removeEntry = (id: string): void => {
    setEntries(previous => previous.filter(entry => entry.id !== id));
  };

  const clearAll = (): void => {
    const cleared = entries.filter(
      entry => !SETTLED_STATUSES.has(entry.status) && entry.status !== 'sending',
    );
    setEntries([]);
    setDraft('');
    setSummary(null);
    inputRef.current?.focus();
    undoToastRef.current = toast(
      `Cleared ${cleared.length} ${cleared.length === 1 ? 'email' : 'emails'}`,
      {
        action: {
          label: 'Undo',
          onClick: () =>
            setEntries(current => {
              const currentIds = new Set(current.map(entry => entry.id));
              return [...cleared.filter(entry => !currentIds.has(entry.id)), ...current];
            }),
        },
      },
    );
  };

  useEffect(
    () => () => {
      if (undoToastRef.current !== null) toast.dismiss(undoToastRef.current);
    },
    [],
  );

  return {
    entries,
    draft,
    setDraft,
    statusOf,
    addEntries,
    removeEntry,
    clearAll,
    commitDraft,
    sendableEmails,
    submit,
    isInviting,
    progress,
    summary,
    failureReasons,
    sendableCount,
    batchCount,
    invalidCount,
    alreadyCount,
    onlyRetries,
    isFinished,
    inputRef,
  };
};

export type BulkInvite = ReturnType<typeof useBulkInvite>;

export const getInviteButtonLabel = (invite: BulkInvite, idleLabel: string): string => {
  if (invite.isInviting && invite.progress) {
    return invite.progress.total === 1
      ? 'Inviting...'
      : `Inviting ${invite.progress.done} of ${invite.progress.total}...`;
  }
  if (invite.batchCount > 0) {
    if (invite.onlyRetries) return `Retry ${invite.batchCount}`;
    return `Invite ${invite.batchCount} ${invite.batchCount === 1 ? 'person' : 'people'}`;
  }
  return idleLabel;
};
