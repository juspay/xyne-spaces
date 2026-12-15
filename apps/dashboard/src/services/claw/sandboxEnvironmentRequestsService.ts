// Sandbox environment requests: a Claw admin asks for an environment, a Claw
// admin approves it, and claw-auth then generates the deploy files and writes
// the profile a run reads. These calls go straight to claw-auth, like the other
// admin requests; approve and reject carry only the request's id.
import { CLAW_API_BASE, clawApiRequest } from './clawRequest';

const BASE = '/admin/sandbox-environment-requests';

export interface SandboxEnvironmentResources {
  requests: { cpu: string; memory: string; 'ephemeral-storage': string };
  limits: { cpu: string; memory: string; 'ephemeral-storage': string };
}

/** What the form may offer. Fixed by the platform; a person picks from it. */
export interface SandboxEnvironmentLists {
  images: Record<string, { label: string }>;
  diskSizes: string[];
  resourceSizes: Record<
    string,
    { label: string; sandbox: SandboxEnvironmentResources; builder: SandboxEnvironmentResources }
  >;
  warmCount: { min: number; max: number };
  packageManagerDomains: string[];
  /** Registries that only the builder reaches, while it fills the disk: a sandbox could publish to them. */
  builderDomains: string[];
  refusedInternetHosts: string[];
}

export interface SandboxEnvironmentOptions {
  /** null: requests are not set up on this deployment (see listProblems). */
  lists: SandboxEnvironmentLists | null;
  listProblems: string[];
  /** false: requests can be made and read, but files cannot be generated yet (see clusterProblems). */
  canGenerate: boolean;
  clusterProblems: string[];
}

export type SandboxEnvironmentStep =
  | { type: 'run'; label: string; cmd: string; cwd?: string }
  | { type: 'devserver'; name: string; cmd: string; cwd: string }
  | { type: 'services'; cmd: string }
  | { type: 'install'; packages: string[]; cmd?: string };

export interface SandboxEnvironmentFields {
  name: string;
  displayName: string;
  description: string;
  workspaceId: string;
  repos: Array<{ url: string; branch: string; folder?: string }>;
  steps: SandboxEnvironmentStep[];
  ports: Record<string, number>;
  sessionTimeoutMs?: number;
  idleTimeoutMs?: number;
  extraBuildCommands?: string;
  image: string;
  diskSize: string;
  resources: string;
  warmCount: number;
  env: Array<{ name: string; value: string }>;
  internet: { packageManagers: boolean; domains: string[] };
}

export interface SandboxEnvironmentPerson {
  id: string;
  name: string | null;
  email: string | null;
}

export type SandboxEnvironmentRequestStatus = 'pending' | 'approved' | 'rejected';

export interface SandboxEnvironmentRequest {
  id: string;
  name: string;
  workspaceId: string;
  status: SandboxEnvironmentRequestStatus;
  fields: SandboxEnvironmentFields;
  requestedBy: SandboxEnvironmentPerson;
  reviewedBy: SandboxEnvironmentPerson | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  proxyPort: number | null;
  filesFingerprint: string | null;
  files: Array<{ path: string; sha256: string; bytes: number }> | null;
  /**
   * When the builder's build note stops working (ISO time): after it, git-gateway lets the
   * environment's builder fetch nothing, so a rebuild fails. null when there is none.
   */
  buildNoteExpiresAt: string | null;
}

export interface SandboxEnvironmentFile {
  path: string;
  content: string;
  sha256: string;
}

/** The files a waiting request would give. Generated to look at; nothing is saved until approval. */
export type SandboxEnvironmentPreview =
  | { ok: true; fingerprint: string; files: SandboxEnvironmentFile[] }
  | { ok: false; problems: string[] };

export interface SandboxEnvironmentRequestDetail extends SandboxEnvironmentRequest {
  preview: SandboxEnvironmentPreview | null;
}

export const personLabel = (person: SandboxEnvironmentPerson): string =>
  person.name ?? person.email ?? person.id;

export function getSandboxEnvironmentOptions(userId: string): Promise<SandboxEnvironmentOptions> {
  return clawApiRequest<SandboxEnvironmentOptions>(`${BASE}/options`, { userId });
}

export function listSandboxEnvironmentRequests(
  userId: string,
  status?: SandboxEnvironmentRequestStatus,
): Promise<SandboxEnvironmentRequest[]> {
  return clawApiRequest<SandboxEnvironmentRequest[]>(status ? `${BASE}?status=${status}` : BASE, {
    userId,
  });
}

export function getSandboxEnvironmentRequest(
  userId: string,
  requestId: string,
): Promise<SandboxEnvironmentRequestDetail> {
  return clawApiRequest<SandboxEnvironmentRequestDetail>(
    `${BASE}/${encodeURIComponent(requestId)}`,
    { userId },
  );
}

export function submitSandboxEnvironmentRequest(
  userId: string,
  fields: SandboxEnvironmentFields,
): Promise<SandboxEnvironmentRequest> {
  return clawApiRequest<SandboxEnvironmentRequest>(BASE, {
    userId,
    method: 'POST',
    body: JSON.stringify({ fields }),
  });
}

/** By id only: claw-auth reads the settings from the saved request. */
export function approveSandboxEnvironmentRequest(
  userId: string,
  requestId: string,
): Promise<SandboxEnvironmentRequest> {
  return clawApiRequest<SandboxEnvironmentRequest>(
    `${BASE}/${encodeURIComponent(requestId)}/approve`,
    { userId, method: 'POST' },
  );
}

/**
 * A new build note for an approved environment's builder: same Job, same repositories, a new end.
 * By id only. Only the builder file changes; the person who applies the files replaces that one.
 */
export function renewSandboxEnvironmentBuildNote(
  userId: string,
  requestId: string,
): Promise<SandboxEnvironmentRequest & { previousBuildNoteExpiresAt: string }> {
  return clawApiRequest<SandboxEnvironmentRequest & { previousBuildNoteExpiresAt: string }>(
    `${BASE}/${encodeURIComponent(requestId)}/renew-build-note`,
    { userId, method: 'POST' },
  );
}

export function rejectSandboxEnvironmentRequest(
  userId: string,
  requestId: string,
  note?: string,
): Promise<SandboxEnvironmentRequest> {
  return clawApiRequest<SandboxEnvironmentRequest>(
    `${BASE}/${encodeURIComponent(requestId)}/reject`,
    { userId, method: 'POST', body: JSON.stringify(note ? { note } : {}) },
  );
}

/** Where the browser downloads an approved request's files from, as one tar file. */
export const sandboxEnvironmentFilesUrl = (requestId: string): string =>
  `${CLAW_API_BASE}/api/v1${BASE}/${encodeURIComponent(requestId)}/files.tar`;

export interface SandboxEnvironmentFileVerdict {
  file: string;
  /** same: as approved · changed: other content · missing: not picked · unknown: not a file of the approved set */
  status: 'same' | 'changed' | 'missing' | 'unknown';
}

export interface SandboxEnvironmentFileCheck {
  ok: boolean;
  fingerprint: string | null;
  files: SandboxEnvironmentFileVerdict[];
}

/**
 * The files of one environment out of a picked folder of the deploy repo, where every environment's
 * files lie side by side: those under an approved file's name, and any other that carries the
 * environment's label, so that a file somebody added to the environment is seen as well.
 */
export async function environmentFilesIn(
  picked: readonly File[],
  environment: string,
  approvedPaths: readonly string[],
): Promise<File[]> {
  const approved = new Set(approvedPaths.map(path => path.slice(path.lastIndexOf('/') + 1)));
  const label = new RegExp(
    `^\\s*["']?xyne\\.ai/generated-environment["']?:\\s*["']?${environment}["']?\\s*$`,
    'm',
  );
  const yaml = picked.filter(file => file.name.endsWith('.yaml'));
  const ours = await Promise.all(
    yaml.map(async file => approved.has(file.name) || label.test(await file.text())),
  );
  return yaml.filter((_, index) => ours[index]);
}

/** Are these the files that were approved? Sends each file's name and SHA-256, never its content. */
export function verifySandboxEnvironmentFiles(
  userId: string,
  requestId: string,
  files: Array<{ path: string; sha256: string }>,
): Promise<SandboxEnvironmentFileCheck> {
  return clawApiRequest<SandboxEnvironmentFileCheck>(
    `${BASE}/${encodeURIComponent(requestId)}/verify`,
    { userId, method: 'POST', body: JSON.stringify({ files }) },
  );
}
