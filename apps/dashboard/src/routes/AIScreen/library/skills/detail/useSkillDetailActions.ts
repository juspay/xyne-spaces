import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { useClawUserId, useIsAgentAdmin } from '@/hooks/useIsAgentAdmin';
import {
  deleteSkill,
  getSkillShareRequest,
  replaceSkillFiles,
  submitSkillRequest,
  updateSkill,
} from '@/services/claw/clawSkillsService';
import { ClawApiError, clawErrorText } from '@/services/claw/clawRequest';
import type { Skill } from '@/services/claw/clawSkillsTypes';

export interface SkillDetailActions {
  /** The owner of a personal skill, or an admin on a global one. */
  canEdit: boolean;
  isAgentAdmin: boolean;
  /** The viewer owns this personal skill, so they can ask an admin to make it global. */
  canRequestGlobal: boolean;
  /** A request is waiting on an admin. */
  requested: boolean;
  /** The last request was declined; `note` is the reviewer's reason, if given. */
  declined: { note: string | null } | null;
  busy: { toggling: boolean; deleting: boolean; uploading: boolean; requesting: boolean };
  libraryPath: string;
  toggleEnabled: (next: boolean) => Promise<void>;
  saveContent: (content: string) => Promise<void>;
  saveDetails: (patch: { name: string; description: string }) => Promise<boolean>;
  requestGlobal: () => Promise<void>;
  uploadFiles: (
    files: Array<{ relativePath: string; content: string; contentType?: string }>,
  ) => Promise<void>;
  remove: () => Promise<void>;
}

/** Why the viewer can't change this skill. */
export const skillLockNote = (skill: Skill): string =>
  skill.scope === 'global'
    ? 'Only an admin can change a skill the whole org uses. Its owner can ask an agent to propose a change.'
    : 'Only the person who created this skill, or an admin, can change it.';

export function useSkillDetailActions(
  skill: Skill | undefined,
  /** Where to go once the skill is deleted, in place of the library. A hub page passes its own close. */
  onRemoved?: () => void,
): SkillDetailActions {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const { data: isAgentAdmin = false } = useIsAgentAdmin();

  const [toggling, setToggling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [requested, setRequested] = useState(false);

  const userId = user?.id;
  const clawUserId = useClawUserId();
  const libraryPath = workspaceId ? `/${workspaceId}/ai/library` : '/ai/library';
  const canEdit = Boolean(
    skill && userId && (skill.scope === 'global' ? isAgentAdmin : skill.ownerUserId === clawUserId),
  );

  const canRequestGlobal = Boolean(
    skill && userId && skill.scope !== 'global' && skill.ownerUserId === clawUserId,
  );

  const { data: shareRequest } = useQuery({
    queryKey: ['claw-skill-share-request', skill?.slug, userId],
    queryFn: () => getSkillShareRequest(skill!.slug, userId!),
    enabled: canRequestGlobal,
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['claw-skills'] });
    if (skill) void queryClient.invalidateQueries({ queryKey: ['claw-skill-files', skill.slug] });
  };

  const toggleEnabled = async (next: boolean): Promise<void> => {
    if (!skill || !userId || toggling) return;
    setToggling(true);
    try {
      await updateSkill(skill.slug, { enabled: next }, userId);
      refresh();
      toast.success(
        next ? `${skill.label || skill.name} enabled` : `${skill.label || skill.name} disabled`,
      );
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not update this skill'));
    } finally {
      setToggling(false);
    }
  };

  const saveContent = async (content: string): Promise<void> => {
    if (!skill || !userId || uploading) return;
    setUploading(true);
    try {
      await updateSkill(skill.slug, { content }, userId);
      refresh();
      toast.success('Instructions updated');
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not update the instructions'));
    } finally {
      setUploading(false);
    }
  };

  const saveDetails = async (patch: { name: string; description: string }): Promise<boolean> => {
    if (!skill || !userId || uploading) return false;
    setUploading(true);
    try {
      await updateSkill(skill.slug, patch, userId);
      refresh();
      toast.success('Skill details updated');
      return true;
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not update the skill details'));
      return false;
    } finally {
      setUploading(false);
    }
  };

  const requestGlobal = async (): Promise<void> => {
    if (!skill || !userId || requesting) return;
    setRequesting(true);
    try {
      await submitSkillRequest(skill.slug, userId);
      setRequested(true);
      void queryClient.invalidateQueries({ queryKey: ['claw-skill-share-request', skill.slug] });
      toast.success('Sent to an admin for approval');
    } catch (err) {
      if (err instanceof ClawApiError && err.status === 409) setRequested(true);
      else toast.error(clawErrorText(err, 'Could not send the request'));
    } finally {
      setRequesting(false);
    }
  };

  const uploadFiles = async (
    files: Array<{ relativePath: string; content: string; contentType?: string }>,
  ): Promise<void> => {
    if (!skill || !userId || uploading) return;
    setUploading(true);
    try {
      await replaceSkillFiles(skill.slug, files, userId);
      refresh();
      toast.success(files.length === 1 ? '1 file uploaded' : `${files.length} files uploaded`);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not upload those files'));
    } finally {
      setUploading(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!skill || !userId || deleting) return;
    setDeleting(true);
    try {
      await deleteSkill(skill.slug, userId);
      refresh();
      // A hub lists the skill as linked until its own data is read again.
      void queryClient.invalidateQueries({ queryKey: ['sdlc-hub-knowledge'] });
      toast.success(`${skill.label || skill.name} deleted`);
      if (onRemoved) onRemoved();
      else void navigate(`${libraryPath}?tab=skills`);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not delete this skill'));
      setDeleting(false);
    }
  };

  return {
    canEdit,
    isAgentAdmin,
    canRequestGlobal,
    requested: requested || shareRequest?.status === 'pending',
    declined:
      !requested && shareRequest?.status === 'rejected'
        ? { note: shareRequest.note ?? null }
        : null,
    busy: { toggling, deleting, uploading, requesting },
    libraryPath,
    toggleEnabled,
    saveContent,
    saveDetails,
    requestGlobal,
    uploadFiles,
    remove,
  };
}
