import { clawApiRequest } from './clawRequest';
import {
  contentTarget,
  handleTarget,
  removedFileTexts,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import {
  clawAdminRequest,
  clawTextDeleteSignature,
  sealedClawCreate,
  withSealedClawTexts,
  type ClawHandle,
} from './clawDevice';
import type { Skill, SkillFileMeta } from './clawSkillsTypes';

/**
 * All skills the given user can see (their own + global). `userId` is the
 * internal Spaces user id (useAuth().user.id), which the backend uses to scope
 * personal skills. Mirrors claw-auth's listSkills.
 */
export function listSkills(userId: string): Promise<Skill[]> {
  return clawApiRequest<Skill[]>(`/skills?userId=${encodeURIComponent(userId)}`);
}

export interface CreateSkillPayload {
  slug: string;
  name?: string;
  description?: string;
  content: string;
  source?: string;
}

/** Creates a personal skill (`POST /skills`). Mirrors claw-auth's createSkill. */
export async function createSkill(payload: CreateSkillPayload, userId: string): Promise<Skill> {
  return clawApiRequest<Skill>('/skills', {
    method: 'POST',
    userId,
    body: JSON.stringify(await sealedClawCreate(payload, { content: ['skill-body', {}] })),
  });
}

/**
 * The file bundle for a directory-style skill (metadata only — file contents are
 * not fetched here). Mirrors claw-auth's listSkillFiles.
 */
export function listSkillFiles(slug: string): Promise<SkillFileMeta[]> {
  return clawApiRequest<SkillFileMeta[]>(`/skills/${encodeURIComponent(slug)}/files`);
}

/** One file with its body. A binary file's `content` is base64, with contentType application/octet-stream. */
export interface SkillFileContent extends SkillFileMeta {
  readonly content: string;
}

/** One sibling file of a skill, with its content (`GET /skills/{slug}/files/{fileId}`). */
export function getSkillFile(slug: string, fileId: string): Promise<SkillFileContent> {
  return clawApiRequest<SkillFileContent>(
    `/skills/${encodeURIComponent(slug)}/files/${encodeURIComponent(fileId)}`,
  );
}

/**
 * Patches a skill (`PUT /skills/{slug}`). Send only changed fields. Requires
 * edit permission server-side (throws {@link ClawApiError} 403 otherwise). An agent admin changing
 * another person's skill that everyone uses approves it with their passkey, as with its files.
 */
export async function updateSkill(
  skill: ClawHandle,
  payload: { name?: string; description?: string; content?: string; enabled?: boolean },
  userId: string,
): Promise<Skill> {
  const { slug } = skill;
  const { name, description, content, enabled } = await withSealedClawTexts(payload, {
    content: ['skill-body', { skillSlug: slug }],
  });
  // In the order claw-auth reads them, for the target.
  const body = { name, description, content, enabled };
  const toggles = Object.keys(payload).length === 1 && payload.enabled !== undefined;
  const change = toggles ? `turn ${payload.enabled ? 'on' : 'off'}` : 'change';
  return clawAdminRequest<Skill>(
    userId,
    {
      role: 'agent-admin',
      action: 'skill-edit',
      target: `${handleTarget(skill)} ${await contentTarget(body)}`,
      words: `${change} the skill ${slug}, which everyone can use`,
    },
    `/skills/${encodeURIComponent(slug)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
}

/** Deletes a skill. An agent admin deleting another person's approves it with their passkey. */
export async function deleteSkill(skill: ClawHandle, userId: string): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'skill-delete',
      target: handleTarget(skill),
      words: `delete the skill ${skill.slug}`,
    },
    `/skills/${encodeURIComponent(skill.slug)}`,
    { method: 'DELETE' },
  );
}

/**
 * Replaces the entire file bundle for a skill (`PUT /skills/{slug}/files`). All
 * existing files are replaced. `SKILL.md` is not sent here — it lives on the
 * skill's `content`.
 */
export async function replaceSkillFiles(
  skill: ClawHandle,
  files: Array<{ relativePath: string; content: string; contentType?: string }>,
  userId: string,
): Promise<void> {
  const { slug } = skill;
  // Every file is a stored text, sealed here: a binary one as its base64.
  const sealed = await Promise.all(
    files.map(file =>
      withSealedClawTexts(file, {
        content: [
          'skill-file',
          { skillFile: { skillSlug: slug, relativePath: file.relativePath } },
        ],
      }),
    ),
  );
  const removed = removedFileTexts(await listSkillFiles(slug), files);
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'skill-files',
      target: `${handleTarget(skill)} ${await contentTarget(sealed)}`,
      words: `replace the files of the skill ${slug}, which everyone can use`,
    },
    `/skills/${encodeURIComponent(slug)}/files`,
    async () => {
      const deleteSignature = removed.length ? await clawTextDeleteSignature(removed) : undefined;
      return { method: 'PUT', body: JSON.stringify({ files: sealed, deleteSignature }) };
    },
  );
}

/** Requests that a personal skill be promoted to global (routed to an admin). */
export function submitSkillRequest(slug: string, userId: string): Promise<void> {
  return clawApiRequest<void>(`/skills/${encodeURIComponent(slug)}/request`, {
    method: 'POST',
    userId,
  });
}

export interface SkillShareRequest {
  status: 'pending' | 'approved' | 'rejected';
  note?: string | null;
  createdAt: string;
}

/** The owner's latest share request for a skill, or null when none was made. */
export function getSkillShareRequest(
  slug: string,
  userId: string,
): Promise<SkillShareRequest | null> {
  return clawApiRequest<SkillShareRequest | null>(`/skills/${encodeURIComponent(slug)}/request`, {
    userId,
  });
}

/**
 * Whether the given user is an agent admin (runs the org's agents). Resolves to `false`
 * on any error so a failed check degrades to the least-privileged state.
 */
export async function checkIsAgentAdmin(userId: string): Promise<boolean> {
  try {
    const data = await clawApiRequest<{ isAgentAdmin?: boolean }>(
      `/admin/roles/check/${encodeURIComponent(userId)}`,
      { userId },
    );
    return data.isAgentAdmin === true;
  } catch {
    return false;
  }
}

export interface SkillSearchResult {
  source: string;
  skillId: string;
  name: string;
  installs: number;
}

export interface ImportPreviewSkill {
  path: string;
  name: string;
  description: string;
  fileCount: number;
  sizeBytes: number;
  error?: string;
  slugTaken: boolean;
  slugValid: boolean;
  alreadyImported: boolean;
}

export interface ImportPreview {
  owner: string;
  repo: string;
  sha: string;
  skills: ImportPreviewSkill[];
  /** The skill a skills.sh link pointed at. */
  skill?: string;
}

/** skills.sh search via claw-auth. Empty on any failure. */
export function searchSkillSources(q: string, userId: string): Promise<SkillSearchResult[]> {
  return clawApiRequest<SkillSearchResult[]>(`/skills/import/search?q=${encodeURIComponent(q)}`, {
    userId,
  });
}

/** The top skills on skills.sh, via claw-auth (read off its homepage, cached an hour). Empty on any failure. */
export function topSkillSources(userId: string): Promise<SkillSearchResult[]> {
  return clawApiRequest<SkillSearchResult[]>('/skills/import/top', { userId });
}

/** Skills found in a public GitHub repo link, checked against the import limits. */
export function previewSkillImport(url: string, userId: string): Promise<ImportPreview> {
  return clawApiRequest<ImportPreview>('/skills/import/preview', {
    method: 'POST',
    userId,
    body: JSON.stringify({ url }),
  });
}

/** Imports the picked skills at the previewed commit as personal skills. */
export function importSkills(
  payload: { url: string; sha: string; skills: Array<{ path: string; slug: string }> },
  userId: string,
): Promise<{ imported: Skill[]; failed: Array<{ path: string; error: string }> }> {
  return clawApiRequest('/skills/import', {
    method: 'POST',
    userId,
    body: JSON.stringify(payload),
  });
}
