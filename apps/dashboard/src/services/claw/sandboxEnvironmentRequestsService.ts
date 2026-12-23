// Sandbox environment requests: an org admin asks for an environment, another
// admin of the org approves it, and claw-auth then generates the deploy files and writes
// the profile a run reads. These calls go straight to claw-auth, like the other
// admin requests. Reject carries only the request's id; an approval has two
// steps (approveSandboxEnvironmentRequest).
//
// The only keys a request takes are git org tokens: one for each git org of its
// repositories that the Claw org has none for (claw-auth says which). Each is encrypted here for
// the git gateway, with a key that is part of this dashboard's build, and the box
// is signed by this browser's device for this request and org. Nothing between
// here and the gateway can open it, so its form is checked here, before that.
//
// What is asked for is signed by this browser's device too, all of it
// (xyne-claw-shared sandbox-env/asks.ts). The data plane takes an approval only
// of exactly that, and only with this person as the one who asked.
//
// A change of an existing profile that needs no new machine files goes the same
// way (submitSandboxProfileEdit): nothing else writes a profile.
//
// Approving a request, downloading its files and copying an org's token for the
// git gateway each ask for the admin's passkey, for that action on that target,
// as switching an MCP connector does. claw-auth hands the passkey on, and the
// data plane checks it in the call that acts, for the same action names and
// targets (xyne-claw-shared sandbox-env/passkey-actions.ts).
//
// So does every read of the Claw org's list of git tokens (which git orgs have
// one): its own passkey each time (sandbox-org-tokens-list on the Claw org), in
// its own header, asked from the click that needs the list: checking the
// repositories of a form, sending a request or change with a git org, a new
// token for an org, the token screen, a request's git orgs, and an approval
// (its second step; the first reads no list). A prompt that is closed sends
// nothing.
import axios from 'axios';
import {
  clawAdminPasskeyHeaders,
  clawOrgTokenBox,
  clawOrgTokensPasskeyHeaders,
  clawProofErrorText,
  clawSandboxAsk,
} from './clawDevice';
import { CLAW_API_BASE, ClawApiError, clawApiRequest, clawErrorText } from './clawRequest';
import { GIT_ORG_TOKEN_KEY } from './gitOrgTokenKey';
import {
  SANDBOX_ENV_APPROVE_ACTION,
  SANDBOX_ENV_DOWNLOAD_ACTION,
  SANDBOX_ENV_REJECT_ACTION,
  SANDBOX_ORG_TOKEN_COPY_ACTION,
  SANDBOX_ORG_TOKEN_REPLACE_ACTION,
  SANDBOX_PROFILE_EDIT_ACTION,
  sandboxEnvApproveTarget,
  sandboxEnvDownloadTarget,
  sandboxEnvRejectTarget,
  sandboxOrgTokenCopyTarget,
  sandboxOrgTokenReplaceTarget,
  sandboxProfileConfigHash,
  sandboxProfileEditTarget,
  type OrgTokenHashes,
  type SandboxEnvApproval,
  type SandboxEnvApprovalRepo,
  type SandboxEnvPasskeyAction,
  type SandboxProfileEdit,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions';
import {
  environmentAskHash,
  profileEditAskHash,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/asks';
import {
  environmentApproval,
  environmentFieldProblems,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import { holdsHiddenCharacter } from '../../../../../packages/xyne-claw-shared/src/sandbox-env/hidden-characters';
import {
  accessChanges,
  addedRepos,
  editedConfig,
  isAllowedChange,
  profileChanges,
  REPO_ACCESS_FIELD,
  type EnvironmentRepoAccess,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/profile-changes';
import {
  gatewayOrgsOf,
  isGatewayOrg,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/repo-orgs';
import {
  GITHUB_HOST,
  isOrgTokenBoxHash,
  orgTokenValueProblem,
  sandboxOrgTokenPath,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/org-tokens';
import { repoAddressProblem } from '../../../../../packages/xyne-claw-shared/src/tools/sandbox/repo-url';
import type { SandboxSetupStep } from '@xyne/shared';
import {
  canonicalJson,
  sha256Hex,
} from '../../../../../packages/xyne-claw-shared/src/mcp/canonical-json';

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

/** What a sandbox may do with a repository: 'r' fetch only (read only), 'rw' fetch and push (read and write). */
export type SandboxRepoAccess = SandboxEnvApprovalRepo['access'];

/** A repository's two accesses as the forms offer them, the least first: a new repository starts at read only. */
export const SANDBOX_REPO_ACCESS_OPTIONS: Array<{ value: SandboxRepoAccess; label: string }> = [
  { value: 'r', label: 'Read only' },
  { value: 'rw', label: 'Read and write' },
];

/**
 * A new repository row of either form: read only, until the person asking picks read and write for it. `push`: the
 * branches its sandboxes may push, for read and write only; empty means claw/* (the git gateway's default).
 */
export const NEW_SANDBOX_REPO: {
  url: string;
  branch: string;
  folder: string;
  access: SandboxRepoAccess;
  push: string[];
} = {
  url: '',
  branch: 'main',
  folder: '',
  access: 'r',
  push: [],
};

/** What a repository's branches are when none are named: the git gateway lets its sandboxes push claw/* only. */
export const DEFAULT_PUSH_TEXT = 'claw/* (default)';

/** Shown with each list of branches to push, in both forms. */
export const PUSH_BRANCHES_HINT =
  'Read and write only. Empty: claw/* only. A list replaces claw/*: add claw/* to it to keep it. A name ("dev") or a start with * ("fix/*"), at most 32; never *, main, master, a release* branch, this repository’s own branch, or a tag.';

/** A repository's branches as a list of names: the ones named, or claw/* when none are. */
export const pushText = (push: readonly string[] | undefined): string =>
  push && push.length > 0 ? push.join(', ') : DEFAULT_PUSH_TEXT;

/** A form row's branches as they are sent: only for read and write, and left out when none are named. */
export const sentPush = (
  access: SandboxRepoAccess,
  push: readonly string[],
): { push?: string[] } => (access === 'rw' && push.length > 0 ? { push: [...push] } : {});

export interface SandboxEnvironmentFields {
  name: string;
  displayName: string;
  description: string;
  workspaceId: string;
  /** `push`: on read and write only, the branches its sandboxes may push in place of claw/*; left out for claw/*. */
  repos: Array<{
    url: string;
    branch: string;
    folder?: string;
    access: SandboxRepoAccess;
    push?: string[];
  }>;
  steps: SandboxEnvironmentStep[];
  ports: Record<string, number>;
  sessionTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** Only with prebuildDisk: run once in the builder, in the main repository. */
  extraBuildCommands?: string;
  image: string;
  /**
   * true: a builder makes a disk with the public GitHub repositories on it, and each sandbox starts from it. Left out:
   * no disk; each sandbox clones every repository when it starts, and its install steps run there.
   */
  prebuildDisk?: boolean;
  /** Only with prebuildDisk: the disk's size. */
  diskSize?: string;
  resources: string;
  warmCount: number;
  env: Array<{ name: string; value: string }>;
  /** What its sandboxes reach besides git: the package sites the platform lets a workspace reach, or no site. */
  network: SandboxEnvApproval['settings']['network'];
  /** In a saved request only, put there by claw-auth: the git orgs whose token came with it (the request's `orgTokens`). */
  orgTokens?: OrgTokenHashes;
}

/**
 * A passkey refusal or cancel in plain words, else the usual claw error copy. A refusal with a reason code (claw-auth's
 * own, or the data plane's that it hands on) already says what to do, so it is shown as it is.
 */
export function sandboxAdminActionErrorText(error: unknown, fallback: string): string {
  if (isPasskeyCancelled(error)) return PASSKEY_CANCELLED_TEXT;
  const reason =
    error instanceof Error ? ('reason' in error ? String(error.reason) : error.message) : '';
  if (error instanceof ClawApiError && error.code) {
    return clawProofErrorText(error.code) ?? error.message;
  }
  return clawProofErrorText(reason) ?? clawErrorText(error, fallback);
}

/** Said when the person closes a passkey prompt: what it was for is not sent. */
export const PASSKEY_CANCELLED_TEXT = 'Passkey prompt cancelled. Nothing was changed.';

/** Whether `error` is a passkey prompt the person closed (device.ts says "passkey-cancelled"). */
export function isPasskeyCancelled(error: unknown): boolean {
  const reason =
    error instanceof Error ? ('reason' in error ? String(error.reason) : error.message) : '';
  return reason.trim() === 'passkey-cancelled';
}

export interface SandboxEnvironmentPerson {
  id: string;
  name: string | null;
  email: string | null;
}

export type SandboxEnvironmentRequestStatus = 'pending' | 'approved' | 'rejected';

export interface SandboxEnvironmentRequest {
  id: string;
  /**
   * org-token: a request that only replaces one git org's token; its name is the org. profile-edit: a change of an
   * existing profile; its name is the profile's key, and what it changes is in the detail's `edit`. Neither has `fields`.
   */
  kind: 'environment' | 'org-token' | 'profile-edit';
  name: string;
  /**
   * The git orgs whose token came with it, each with the hash of its encrypted box (never a token): what an approval is
   * for. Once approved, the git gateway needs each of them.
   */
  orgTokens: OrgTokenHashes;
  workspaceId: string;
  status: SandboxEnvironmentRequestStatus;
  fields: SandboxEnvironmentFields;
  requestedBy: SandboxEnvironmentPerson;
  /**
   * The signed-in admin asked for it (claw-auth compares its own ids). They may reject (withdraw) it, but another
   * admin of the org must approve it: claw-auth refuses their approval.
   */
  requestedByYou: boolean;
  reviewedBy: SandboxEnvironmentPerson | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  filesFingerprint: string | null;
  files: Array<{ path: string; sha256: string; bytes: number }> | null;
}

export interface SandboxEnvironmentFile {
  path: string;
  content: string;
  sha256: string;
}

/**
 * A repository the builder leaves off the disk: each sandbox clones it when it starts, through the git gateway. A
 * builder clones only public GitHub repositories, with no login. `repo`: its place on the signed list (host/path).
 */
export interface SandboxOffDiskRepo {
  /** Its place on the signed list: host/path. */
  repo: string;
  folder: string;
  /** not-github: on another git host, named by `repo`. private: GitHub shows it to nobody who is not signed in. unknown: GitHub did not say. */
  reason: 'not-github' | 'private' | 'unknown';
}

/** The files a waiting request would give. Generated to look at; nothing is saved until approval. */
export type SandboxEnvironmentPreview =
  | {
      ok: true;
      fingerprint: string;
      files: SandboxEnvironmentFile[];
      offDisk: SandboxOffDiskRepo[];
      /** Said when every repository is off the disk, so the builder puts none on it. Only to read: never a refusal. */
      emptyDisk: string | null;
    }
  | { ok: false; problems: string[] };

/**
 * A git org of a request's repositories, and the Claw org's token for it (another Claw org's never counts). has-token:
 * the gateway has one · new-token: comes with this request · missing: none, and this request brought none · taken: this request brought one, but another request's was
 * approved first · unknown: not known (the list was not read: no passkey for it yet, or no cluster values).
 */
export interface SandboxOrgState {
  org: string;
  state: 'has-token' | 'new-token' | 'taken' | 'missing' | 'unknown';
}

/**
 * What claw-auth points out about a waiting request. Only to read: nothing here stops an approval or changes it. A
 * person who asked and is not a member of the workspace (requester.place) is refused at approval all the same: claw-auth
 * lists that with the request's problems, which are drawn in red. The commands to look at twice are not in it: the
 * screen finds those itself.
 */
export interface SandboxApprovalWarnings {
  /** What the Claw org has not used yet. null: it could not be compared. */
  isNew: { orgs: string[]; image: boolean } | null;
  requester: {
    place: {
      member: boolean;
      role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'COMMUNITY_MEMBER' | null;
    } | null;
    otherPending: number | null;
    approvedBefore: number | null;
  };
  /** null: claw-auth knows no workspace with this id. */
  workspace: { name: string | null } | null;
}

export interface SandboxEnvironmentRequestDetail extends SandboxEnvironmentRequest {
  preview: SandboxEnvironmentPreview | null;
  orgs: SandboxOrgState[] | null;
  /**
   * The detail was read without the passkey for the org's list of git tokens: each of `orgs` is "unknown", and a
   * problem with a token is not known yet. readSandboxRequestOrgTokens reads it with one.
   */
  orgTokensUnread: boolean;
  warnings: SandboxApprovalWarnings | null;
  /** A waiting change of a profile. */
  edit: {
    /** Exactly what an approval would send; null when the saved request no longer reads. */
    proposal: SandboxProfileEdit | null;
    /** The profile as it is now; null when there is nothing to compare with. */
    before: Record<string, unknown> | null;
    workspaceId: string | null;
    /** Why it can't be approved. */
    problems: string[];
  } | null;
  /** An approval was cut short after it took effect: approving again only takes the request off the list. */
  alreadyApproved: boolean;
}

/** What approving a request sends the data plane, all of it; or the request, when it had taken effect already. */
type PreparedApproval =
  | { approval: SandboxEnvApproval }
  | { edit: SandboxProfileEdit }
  | { approved: SandboxEnvironmentRequest };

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

/** A request as the screen first shows it: its git orgs without the org's list of git tokens, which takes a passkey. */
export function getSandboxEnvironmentRequest(
  userId: string,
  requestId: string,
  headers: Record<string, string> = {},
): Promise<SandboxEnvironmentRequestDetail> {
  return clawApiRequest<SandboxEnvironmentRequestDetail>(
    `${BASE}/${encodeURIComponent(requestId)}`,
    { userId, headers },
  );
}

/**
 * A request again, with which of its git orgs already have a token: asks for the admin's passkey (from the click) for
 * one read of the org's list of git tokens.
 */
export async function readSandboxRequestOrgTokens(
  userId: string,
  requestId: string,
): Promise<SandboxEnvironmentRequestDetail> {
  return getSandboxEnvironmentRequest(userId, requestId, await orgTokensPasskey(userId));
}

/** The git orgs of some repositories, and an id for a new request. */
export interface SandboxOrgChoices {
  requestId: string;
  /**
   * The Claw org a token is typed for: part of what it is encrypted with. The data plane checks it, not this
   * browser: the typist must be an admin of that org, by its own list, and the same person of no other org.
   */
  clawOrg: string;
  orgs: SandboxOrgState[];
  /** The addresses on a git host that can't be used here, and why. */
  refused: Array<{ url: string; problem: string }>;
  /** The addresses a new environment's builder leaves off the disk, and what that means. Only to read: never a refusal. */
  offDisk: Array<{ url: string; warning: string }>;
  /** Said when none of these addresses would be on a new environment's disk, so it holds no repository. Only to read: never a refusal. */
  emptyDisk: string | null;
}

/**
 * Which git orgs these addresses belong to and which of them the Claw org needs a token for. An address that isn't one is left out.
 * `forEdit`: they are added to a profile, where none is on the disk, so nothing is said about the disk.
 */
export function getSandboxOrgs(
  userId: string,
  repos: string[],
  forEdit = false,
  headers: Record<string, string> = {},
): Promise<SandboxOrgChoices> {
  return clawApiRequest<SandboxOrgChoices>(`${BASE}/orgs`, {
    userId,
    method: 'POST',
    headers,
    body: JSON.stringify({ repos, forEdit }),
  });
}

/**
 * The header for one read of the Claw org's list of git tokens: asks for the admin's passkey (from the click), for
 * sandbox-org-tokens-list on their Claw org. `clawOrg`: when it is known; else claw-auth says it (POST /orgs with no
 * address reads no list).
 */
async function orgTokensPasskey(userId: string, clawOrg?: string): Promise<Record<string, string>> {
  return clawOrgTokensPasskeyHeaders(clawOrg ?? (await getSandboxOrgs(userId, [])).clawOrg);
}

/** The addresses of a form as they are checked: each trimmed, empty ones left out. */
export const typedRepoUrls = (urls: readonly string[]): string[] =>
  urls.map(url => url.trim()).filter(Boolean);

/** The git orgs these addresses name, as the form reads them; an address that names none adds none. */
function orgsNamed(urls: readonly string[]): string[] {
  return [
    ...new Set(
      urls.flatMap(url => {
        try {
          return gatewayOrgsOf([url]);
        } catch {
          return [];
        }
      }),
    ),
  ];
}

/** Whether some of these addresses name a git org: then a form checks them (with the passkey) before it sends them. */
export const namesGitOrg = (urls: readonly string[]): boolean => orgsNamed(urls).length > 0;

/**
 * Why addresses that name no git org can't be used (a git host the gateway does not serve), as they are typed: claw-auth
 * reads no list of git tokens for them, so no passkey is asked. Only those addresses are sent; none is asked about when
 * there are none. The others are said by "Check repositories".
 */
export async function typedAddressRefusals(
  userId: string,
  urls: readonly string[],
  forEdit = false,
): Promise<SandboxOrgChoices['refused']> {
  const repos = typedRepoUrls(urls).filter(url => !namesGitOrg([url]));
  if (repos.length === 0) return [];
  return (await getSandboxOrgs(userId, repos, forEdit)).refused;
}

/** The git orgs of the addresses a form checked, and the addresses as they were checked. */
export interface CheckedSandboxOrgs extends SandboxOrgChoices {
  repos: string[];
}

/** Said when a form is sent with addresses that are not the ones it checked. */
export const CHECK_REPOSITORIES_TEXT =
  'Press Check repositories first: which git orgs need a token is checked with your passkey. Nothing was sent.';

/**
 * "Check repositories": which git orgs these addresses belong to, and which the Claw org needs a token for. Asks for the
 * admin's passkey (from the click) for the org's list of git tokens, unless no address names a git org.
 */
export async function checkSandboxOrgs(
  userId: string,
  urls: readonly string[],
  forEdit = false,
): Promise<CheckedSandboxOrgs> {
  const repos = typedRepoUrls(urls);
  const headers = orgsNamed(repos).length > 0 ? await orgTokensPasskey(userId) : {};
  return { ...(await getSandboxOrgs(userId, repos, forEdit, headers)), repos };
}

/**
 * What a form sends with, from its last check: a new request's id, and which orgs need a token. Refused when the
 * addresses that name a git org are not the ones checked. `headers`: the passkey for the org's list of git tokens, which
 * claw-auth reads again when the request has a git org (asked here, from the click).
 */
async function sendingWith(
  userId: string,
  urls: readonly string[],
  checked: CheckedSandboxOrgs | null,
): Promise<{ choices: SandboxOrgChoices; headers: () => Promise<Record<string, string>> }> {
  const repos = typedRepoUrls(urls);
  const named = orgsNamed(repos).length > 0;
  if (named && (!checked || !same(checked.repos, repos))) throw new Error(CHECK_REPOSITORIES_TEXT);
  // an id of its own for this request, and the Claw org; no list is read for it
  const { requestId, clawOrg } = await getSandboxOrgs(userId, []);
  return {
    choices: {
      requestId,
      clawOrg,
      orgs: named ? (checked?.orgs ?? []) : [],
      refused: [],
      offDisk: [],
      emptyDisk: null,
    },
    headers: async () => (named ? orgTokensPasskey(userId, clawOrg) : {}),
  };
}

/** Who makes tokens for an org, as its host calls it. */
export const sandboxOrgLabel = (org: string): string =>
  org.startsWith(`${GITHUB_HOST}/`) ? 'GitHub org' : 'Bitbucket project';

/** Said where a git org is new for the Claw org: to the person who asks, and to the admin who approves. */
export const NEW_GIT_ORG_TEXT =
  'Only your organization’s own token is ever used, never another organization’s: a private repository works only if that token has access to it.';

/** What a GitHub org's token must be. */
const GITHUB_TOKEN_TEXT =
  'For a GitHub org: make it from a bot account, limited to the repositories that sandboxes need, with read and write access to code only, and with an expiry date.';

/**
 * What a Bitbucket project's token must be: that project's own HTTP access token, which reaches that project only. A
 * personal token reaches every repository its person can. Nothing here can tell the two apart, so the admin checks it.
 */
const BITBUCKET_TOKEN_TEXT =
  'For a Bitbucket project: an HTTP access token of exactly that one project, never a personal token, which reaches every repository its person can. Give it read permission, or write if one of that project’s repositories is Read and write in any of your organization’s environments, and an expiry date. Nothing here can tell a project token from a personal one, so check it before you paste it.';

/** Said wherever a token is typed for these git orgs: what the token of each kind of org among them must be. */
export function orgTokenText(orgs: readonly string[]): string {
  const labels = new Set(orgs.map(sandboxOrgLabel));
  return [
    'One token per GitHub org or Bitbucket project, for your organization only.',
    ...(labels.has('GitHub org') ? [GITHUB_TOKEN_TEXT] : []),
    ...(labels.has('Bitbucket project') ? [BITBUCKET_TOKEN_TEXT] : []),
    'It is encrypted in this browser for the git gateway, the only place that can open it, and never shown again.',
  ].join(' ');
}

/** Shown in place of the token field when this dashboard's build has no key to encrypt one with. */
export const NO_ORG_TOKEN_KEY_TEXT =
  'A git token can’t be entered here: this dashboard was built without the git gateway’s public key (VITE_GIT_ORG_TOKEN_PUBLIC_KEY). Whoever runs this deployment has to add it.';

/** Whether a token can be typed at all. */
export const canTypeOrgTokens = GIT_ORG_TOKEN_KEY !== null;

/** Why a typed value can't be this org's token, or null. Never repeats the value. */
export function sandboxOrgTokenProblem(org: string, value: string): string | null {
  if (!canTypeOrgTokens) return NO_ORG_TOKEN_KEY_TEXT;
  if (!value.trim()) return `${org} needs a git token.`;
  const problem = orgTokenValueProblem(org, value.trim());
  return problem && `The token for ${org} ${problem}.`;
}

/** One org's token as claw-auth hands it on: encrypted for the git gateway, and signed by this browser's device. */
interface SentOrgToken {
  org: string;
  box: string;
  deviceSignature: string;
}

async function sealedOrgToken(
  { requestId, clawOrg }: Pick<SandboxOrgChoices, 'requestId' | 'clawOrg'>,
  environment: string | null,
  org: string,
  value: string,
): Promise<SentOrgToken> {
  const problem = sandboxOrgTokenProblem(org, value);
  if (problem || !GIT_ORG_TOKEN_KEY) throw new Error(problem ?? NO_ORG_TOKEN_KEY_TEXT);
  const path = sandboxOrgTokenPath(environment, requestId, org);
  return {
    org,
    ...(await clawOrgTokenBox(GIT_ORG_TOKEN_KEY, { path, clawOrg, org, token: value.trim() })),
  };
}

/** The typed token of each org that has none, encrypted for this request. A token for any other org stays in this browser. */
async function sealedOrgTokens(
  choices: SandboxOrgChoices,
  environment: string,
  tokens: Readonly<Record<string, string>>,
): Promise<{ sent: { orgTokens?: SentOrgToken[] }; hashes: OrgTokenHashes }> {
  const orgTokens: SentOrgToken[] = [];
  // one at a time: the first may ask to approve this browser
  for (const { org, state } of choices.orgs) {
    if (state !== 'missing') continue;
    orgTokens.push(await sealedOrgToken(choices, environment, org, tokens[org] ?? ''));
  }
  const hashes = await Promise.all(
    orgTokens.map(async ({ org, box }): Promise<[string, string]> => [org, await sha256Hex(box)]),
  );
  return { sent: orgTokens.length > 0 ? { orgTokens } : {}, hashes: Object.fromEntries(hashes) };
}

/**
 * Sends a request for review, signed as it will be saved. `tokens`: the git org tokens typed for it, by org. `checked`:
 * the form's last check of its repositories, which says which orgs need one; claw-auth checks it again, with the
 * admin's passkey for the org's list of git tokens (asked here, from the click).
 */
export async function submitSandboxEnvironmentRequest(
  userId: string,
  fields: SandboxEnvironmentFields,
  tokens: Readonly<Record<string, string>> = {},
  checked: CheckedSandboxOrgs | null = null,
): Promise<SandboxEnvironmentRequest> {
  // nothing can be signed for these; said as claw-auth says it, which names the field
  const addresses = fields.repos.flatMap(({ url }, index) => {
    const problem = repoAddressProblem(url);
    return problem
      ? [`repos.${index}.url: ${problem}; write the repository's plain clone address`]
      : [];
  });
  if (addresses.length > 0) throw new Error(addresses.join('\n'));
  const { choices, headers } = await sendingWith(
    userId,
    fields.repos.map(repo => repo.url),
    checked,
  );
  const { requestId } = choices;
  const { sent, hashes } = await sealedOrgTokens(choices, fields.name, tokens);
  const saved = { ...fields, ...(sent.orgTokens ? { orgTokens: hashes } : {}) };
  const hash = await environmentAskHash({ requestId, fields: saved });
  const ask = await clawSandboxAsk({ environment: fields.name, requestId, hash });
  return clawApiRequest<SandboxEnvironmentRequest>(BASE, {
    userId,
    method: 'POST',
    headers: await headers(),
    body: JSON.stringify({ fields, requestId, ask, ...sent }),
  });
}

/** A profile as a change of it starts from. */
export interface SandboxProfileToEdit {
  key: string;
  /** Names the profile as it was read: a change of one that changed since is refused. */
  baseHash: string;
  /** The whole profile as it is stored: what the person signs is this with their change in it. */
  stored: Record<string, unknown>;
  config: {
    name: string;
    description: string;
    repoUrl?: string;
    defaultBranch: string;
    workDir: string;
    sessionTimeoutMs?: number;
    idleTimeoutMs?: number;
    steps: SandboxSetupStep[];
    auxRepos?: Array<{ name: string; url: string; defaultBranch: string; workDir: string }>;
  };
  /**
   * Each repository with the access and branches its sandboxes get now, the main one first (claw-auth works it out from
   * the vault's settings and the approved changes since). null: they don't read, so access can't be changed here.
   */
  repos: EnvironmentRepoAccess[] | null;
  /** A change of it already waits for review. */
  waitingRequestId: string | null;
}

/** One repository of a profile, as its sandboxes get it now. */
export type SandboxProfileRepo = EnvironmentRepoAccess;

/** What a request may change of a profile. Everything else needs a new environment, and claw-auth refuses it. */
export interface SandboxProfileChanges {
  name?: string;
  description?: string;
  /** null: back to the platform's default. */
  sessionTimeoutMs?: number | null;
  idleTimeoutMs?: number | null;
  steps?: SandboxSetupStep[];
  addRepos?: Array<{
    url: string;
    branch: string;
    folder?: string;
    access: SandboxRepoAccess;
    push?: string[];
  }>;
  /** Repositories the profile has (host/path, as on the signed list), each with the access and branches it is to have. */
  repoAccess?: Array<{ repo: string; access: SandboxRepoAccess; push?: string[] }>;
}

const profilePath = (key: string): string => `${BASE}/profiles/${encodeURIComponent(key)}`;

export function getSandboxProfileToEdit(
  userId: string,
  key: string,
): Promise<SandboxProfileToEdit> {
  return clawApiRequest<SandboxProfileToEdit>(profilePath(key), { userId });
}

/** The form's state of a profile's change. Timeouts in milliseconds; undefined: the platform's default. */
export interface SandboxProfileForm {
  name: string;
  description: string;
  sessionTimeoutMs: number | undefined;
  idleTimeoutMs: number | undefined;
  steps: SandboxSetupStep[];
  addRepos: Array<{
    url: string;
    branch: string;
    folder: string;
    access: SandboxRepoAccess;
    push: string[];
  }>;
  /** Each repository the profile has, by its place on the signed list, with the access and branches it is to have. */
  repoAccess: Record<string, { access: SandboxRepoAccess; push: string[] }>;
}

/** The form's first state of the repositories a profile has: as their sandboxes get them now. */
export const repoAccessForm = (
  repos: readonly SandboxProfileRepo[] | null,
): SandboxProfileForm['repoAccess'] =>
  Object.fromEntries(
    (repos ?? []).flatMap(({ repo, access, push }) =>
      access ? [[repo, { access, push: push ?? [] }]] : [],
    ),
  );

/**
 * Only what the form changes of the profile. A step the profile already has is sent exactly as it is, whatever is in
 * it; a new or changed one without its empty optional fields.
 */
export function sandboxProfileChanges(
  { config, repos }: SandboxProfileToEdit,
  form: SandboxProfileForm,
): SandboxProfileChanges {
  // a repository whose access or branches the form changes; a switch to read only leaves no list
  const access = (repos ?? []).flatMap(({ repo, access: now, push: had }) => {
    const want = form.repoAccess[repo];
    if (!want || !now) return [];
    const push = want.access === 'rw' ? want.push : [];
    return canonicalJson([want.access, push]) === canonicalJson([now, had ?? []])
      ? []
      : [{ repo, access: want.access, ...sentPush(want.access, push) }];
  });
  const known = new Set(config.steps.map(step => canonicalJson(step)));
  const steps = form.steps.map(step =>
    known.has(canonicalJson(step))
      ? step
      : (Object.fromEntries(
          Object.entries(step).filter(
            ([field, value]) =>
              value !== undefined &&
              (value !== '' ||
                !(
                  field === 'markerPath' ||
                  (field === 'cwd' && step.type === 'run') ||
                  (field === 'cmd' && step.type === 'install')
                )),
          ),
        ) as unknown as SandboxSetupStep),
  );
  return {
    ...(form.name.trim() !== config.name ? { name: form.name.trim() } : {}),
    ...(form.description !== config.description ? { description: form.description } : {}),
    ...(form.sessionTimeoutMs !== config.sessionTimeoutMs
      ? { sessionTimeoutMs: form.sessionTimeoutMs ?? null }
      : {}),
    ...(form.idleTimeoutMs !== config.idleTimeoutMs
      ? { idleTimeoutMs: form.idleTimeoutMs ?? null }
      : {}),
    ...(canonicalJson(steps) !== canonicalJson(config.steps) ? { steps } : {}),
    ...(form.addRepos.length > 0
      ? {
          addRepos: form.addRepos.map(({ url, branch, folder, access, push }) => ({
            url: url.trim(),
            branch: branch.trim(),
            ...(folder.trim() ? { folder: folder.trim() } : {}),
            access,
            ...sentPush(access, push),
          })),
        }
      : {}),
    ...(access.length > 0 ? { repoAccess: access } : {}),
  };
}

/** Shown when the profile the form was opened with is not the one its change would be of. */
export const SANDBOX_PROFILE_CHANGED_TEXT =
  'This profile is not the one a change would be made of, so nothing was sent. Open it again and make the change there.';

/**
 * Sends a change of a profile for review, signed: another admin of the org approves it. `tokens` and `checked`: as for
 * a new environment, of the repositories it adds. What is signed is the whole profile after the change, so it starts
 * from the stored one, and only from the one `baseHash` names.
 */
export async function submitSandboxProfileEdit(
  userId: string,
  profile: Pick<SandboxProfileToEdit, 'key' | 'baseHash' | 'stored'>,
  changes: SandboxProfileChanges,
  tokens: Readonly<Record<string, string>> = {},
  checked: CheckedSandboxOrgs | null = null,
): Promise<SandboxEnvironmentRequest> {
  const { key, baseHash, stored } = profile;
  if (!isObject(stored) || !(await isStoredProfile(stored, { baseHash }))) {
    throw new Error(SANDBOX_PROFILE_CHANGED_TEXT);
  }
  const added = (changes.addRepos ?? []).map(repo => repo.url);
  const { choices, headers } = await sendingWith(userId, added, checked);
  const { requestId } = choices;
  const { sent, hashes } = await sealedOrgTokens(choices, key, tokens);
  const hash = await profileEditAskHash({
    key,
    baseHash,
    config: editedConfig(stored, changes),
    orgTokens: hashes,
  });
  const ask = await clawSandboxAsk({ environment: key, requestId, hash });
  return clawApiRequest<SandboxEnvironmentRequest>(`${profilePath(key)}/edits`, {
    userId,
    method: 'POST',
    headers: await headers(),
    body: JSON.stringify({ baseHash, changes, requestId, ask, ...sent }),
  });
}

/** Whether `before` is the stored profile the change names. */
export async function isStoredProfile(
  before: Record<string, unknown>,
  { baseHash }: Pick<SandboxProfileEdit, 'baseHash'>,
): Promise<boolean> {
  return (await sandboxProfileConfigHash(before)) === baseHash;
}

/** A git org the Claw org has a token for, in the vault. Never the token. */
export interface SandboxOrgToken {
  org: string;
  version: number;
  requestedBy: SandboxEnvironmentPerson;
  approvedBy: SandboxEnvironmentPerson;
  approvedAt: string;
  /** A new token for it is waiting for review. */
  replacementWaiting: boolean;
}

export interface SandboxOrgTokenList {
  orgs: SandboxOrgToken[];
  /** Orgs whose token an operator put on the git gateway by hand; it is replaced there. */
  setUpByHand: string[];
}

/** The org's git tokens (never a token): asks for the admin's passkey (from the click) for this one read. */
export async function listSandboxOrgTokens(userId: string): Promise<SandboxOrgTokenList> {
  return clawApiRequest<SandboxOrgTokenList>(`${BASE}/org-tokens`, {
    userId,
    headers: await orgTokensPasskey(userId),
  });
}

/**
 * Asks for an org's token to be replaced by `value`. The old one stays in use until another admin of the org approves.
 * claw-auth reads the org's list of git tokens to see that the org has one: asks for the admin's passkey for that.
 */
export async function replaceSandboxOrgToken(
  userId: string,
  org: string,
  value: string,
): Promise<SandboxEnvironmentRequest> {
  const choices = await getSandboxOrgs(userId, []);
  const token = await sealedOrgToken(choices, null, org, value);
  return clawApiRequest<SandboxEnvironmentRequest>(`${BASE}/org-tokens/replace`, {
    userId,
    method: 'POST',
    headers: await orgTokensPasskey(userId, choices.clawOrg),
    body: JSON.stringify({ requestId: choices.requestId, ...token }),
  });
}

/**
 * "Copy for gateway": saves one org's token as the git gateway's file, `<claw org>.<host>.<org>.kms`: the box only the gateway can
 * open, and the vault's signature that it was approved. Asks for the admin's passkey, for this org.
 */
export async function copySandboxOrgTokenForGateway(userId: string, org: string): Promise<void> {
  const headers = await clawAdminPasskeyHeaders(
    SANDBOX_ORG_TOKEN_COPY_ACTION,
    sandboxOrgTokenCopyTarget(org),
  );
  const { file, content } = await clawApiRequest<{ file: string; content: string }>(
    `${BASE}/org-tokens/copy`,
    { userId, method: 'POST', headers, body: JSON.stringify({ org }) },
  );
  saveFile(new Blob([content], { type: 'application/octet-stream' }), file);
}

/** Why the Approve of one's own request is off, shown next to it. */
export const OWN_SANDBOX_REQUEST_TEXT =
  'You asked for this, so another admin of your organization must approve it. You can still reject it to withdraw it.';

/**
 * Whether approving `shown` reads the org's list of git tokens in claw-auth: it has a git org, and is not approved
 * already (one cut short is only taken off the queue).
 */
const approvalReadsOrgTokens = (shown: SandboxEnvironmentRequestDetail): boolean =>
  shown.alreadyApproved !== true && (shown.orgs?.length ?? 0) > 0;

/**
 * Whether `shown` is drawn without which of its git orgs already have a token, and is not approved before they are:
 * readSandboxRequestOrgTokens reads them.
 */
export const orgTokensToRead = (shown: SandboxEnvironmentRequestDetail): boolean =>
  approvalReadsOrgTokens(shown) && shown.orgTokensUnread !== false;

/** Shown when Approve is pressed before the request's git orgs were read with the passkey. */
export const READ_ORG_TOKENS_FIRST_TEXT =
  'Confirm with your passkey to see which git orgs already have a token first, then approve. Nothing was changed.';

/** Shown when what would be approved is not what was on the screen. */
export const SANDBOX_REQUEST_CHANGED_TEXT =
  'What would be approved is not what was shown here: read the request again, then approve it';

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The git orgs of a request as the screen draws them: worked out here from its own repositories, never taken from
 * claw-auth's list, and those whose token an approval brings (`orgTokens`, which the passkey covers). claw-auth's list
 * only adds what it knows of the others. Null when an address can't be read.
 */
export function shownOrgs(
  urls: readonly string[],
  { orgs, orgTokens }: Pick<SandboxEnvironmentRequestDetail, 'orgs' | 'orgTokens'>,
): SandboxOrgState[] | null {
  let own: string[];
  try {
    own = gatewayOrgsOf(urls);
  } catch {
    return null;
  }
  const brought = Object.keys(orgTokens ?? {});
  return [...new Set([...own, ...brought])].sort().map(org => {
    if (brought.includes(org)) return { org, state: 'new-token' };
    const said = orgs?.find(entry => entry.org === org)?.state;
    return { org, state: said === undefined || said === 'new-token' ? 'unknown' : said };
  });
}

/**
 * Whether claw-auth's list of orgs and what the approval brings say the same: the orgs are those of the repositories,
 * and the ones with a new token are exactly those of `orgTokens`.
 */
function orgsAgree(
  urls: readonly string[],
  { orgs, orgTokens }: Pick<SandboxEnvironmentRequestDetail, 'orgs' | 'orgTokens'>,
): boolean {
  if (!Array.isArray(orgs) || !isObject(orgTokens)) return false;
  const brought = Object.keys(orgTokens).sort();
  return (
    same(orgs.map(({ org }) => org).sort(), gatewayOrgsOf(urls)) &&
    same(orgs.flatMap(({ org, state }) => (state === 'new-token' ? [org] : [])).sort(), brought) &&
    Object.values(orgTokens).every(isOrgTokenBoxHash)
  );
}

/**
 * The approval of a new environment, made here from the request as it was shown (its settings, every file letter by
 * letter, the person who asked), with the function claw-auth makes it with. Null when the request is not one the screen
 * shows all of.
 */
async function approvalOfShown(
  shown: SandboxEnvironmentRequestDetail,
): Promise<SandboxEnvApproval | null> {
  const { id, kind, name, workspaceId, orgTokens, fields, preview, alreadyApproved } = shown;
  if (kind !== 'environment' || alreadyApproved !== false || shown.edit || !preview?.ok)
    return null;
  if (environmentFieldProblems(fields).length > 0) return null;
  if (
    fields.name !== name ||
    fields.workspaceId !== workspaceId ||
    !same(fields.orgTokens ?? {}, orgTokens)
  ) {
    return null;
  }
  try {
    if (
      !orgsAgree(
        fields.repos.map(repo => repo.url),
        shown,
      )
    ) {
      return null;
    }
    return environmentApproval({
      requestId: id,
      fields,
      files: await Promise.all(
        preview.files.map(async ({ path, content }) => ({
          path,
          content,
          sha256: await sha256Hex(content),
        })),
      ),
      requestedBy: shown.requestedBy.id,
    });
  } catch {
    // an address no list can hold, two files under one path: claw-auth makes no approval of these either
    return null;
  }
}

/** The added repositories' addresses of a profile's change, as it is shown. */
export const addedRepoUrls = (
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] => (addedRepos(before['auxRepos'], after['auxRepos']) ?? []).map(repo => repo.url);

const EDIT_MEMBERS = new Set(['key', 'baseHash', 'config', 'requestedBy', 'orgTokens']);

/**
 * The change of a profile as it was shown, or null when the screen can't have shown all of it: nothing to compare with,
 * a field or a shape no change has, a text with a character nobody sees, a token for an org it adds no repository of,
 * or a change of its repositories' access the screen can't work out (accessChanges).
 */
function editOfShown(shown: SandboxEnvironmentRequestDetail): SandboxProfileEdit | null {
  const { kind, name, requestedBy, orgTokens, edit, alreadyApproved } = shown;
  if (kind !== 'profile-edit' || alreadyApproved !== false || shown.preview || !edit) return null;
  const { proposal, before, problems } = edit;
  if (!isObject(proposal) || !isObject(before) || !isObject(proposal.config)) return null;
  if (!Array.isArray(problems) || problems.length > 0) return null;
  if (!Object.keys(proposal).every(member => EDIT_MEMBERS.has(member))) return null;
  const { key, config } = proposal;
  if (
    key !== name ||
    proposal.requestedBy !== requestedBy.id ||
    !same(proposal.orgTokens ?? {}, orgTokens)
  ) {
    return null;
  }
  const changes = profileChanges(before, config);
  if (changes.length === 0 || !changes.every(isAllowedChange)) return null;
  if (holdsHiddenCharacter([key, changes.map(change => change.after ?? null)])) return null;
  try {
    if (changes.some(change => change.field === REPO_ACCESS_FIELD)) accessChanges(before, config);
    return orgsAgree(addedRepoUrls(before, config), shown) ? proposal : null;
  } catch {
    return null;
  }
}

/** Whether an opened request can be approved as it stands. */
const isApprovable = (detail: SandboxEnvironmentRequestDetail): boolean =>
  detail.alreadyApproved === true ||
  (detail.kind === 'profile-edit'
    ? Boolean(detail.edit?.proposal && detail.edit.before) && detail.edit?.problems.length === 0
    : detail.preview?.ok === true);

/** The passkey an approval needs: for what was shown, and only when claw-auth prepared exactly that and nothing beside it. */
async function shownApprovalPasskey(
  prepared: PreparedApproval,
  shown: SandboxEnvironmentRequestDetail,
): Promise<[action: SandboxEnvPasskeyAction, target: string]> {
  const approval = await approvalOfShown(shown);
  const edit = editOfShown(shown);
  if (approval && same(prepared, { approval })) {
    return [SANDBOX_ENV_APPROVE_ACTION, await sandboxEnvApproveTarget(approval)];
  }
  if (edit && same(prepared, { edit })) {
    return [SANDBOX_PROFILE_EDIT_ACTION, await sandboxProfileEditTarget(shown.id, edit)];
  }
  throw new Error(SANDBOX_REQUEST_CHANGED_TEXT);
}

/** The hash of the new token's box of a request that only replaces an org's token; null when the request is not just that. */
export function replacedTokenHash(shown: SandboxEnvironmentRequestDetail): string | null {
  const { kind, name, orgTokens, fields, alreadyApproved } = shown;
  const boxHash = isObject(orgTokens) && Object.hasOwn(orgTokens, name) ? orgTokens[name] : null;
  const isIt =
    kind === 'org-token' &&
    alreadyApproved === false &&
    !shown.preview &&
    !shown.edit &&
    isGatewayOrg(name) &&
    isOrgTokenBoxHash(boxHash) &&
    same(orgTokens, { [name]: boxHash }) &&
    same(fields, { replaceOrgToken: name, boxHash });
  return isIt && boxHash ? boxHash : null;
}

/**
 * Approves a request as it is shown (`shown`: the detail drawn on the screen, never a copy read for this). Never one's
 * own (claw-auth refuses it): stopped here before the passkey is asked. claw-auth first prepares the approval, all of
 * what it would send the data plane. This browser makes the same from what it showed (approvalOfShown), and the two must
 * be equal, every member of them. The admin's passkey (from the click) is then for sandbox-env-approve on `<id>:<sha256
 * of this browser's approval>`, so the data plane refuses anything else. A change of a profile goes the same way, with
 * sandbox-profile-edit on `<id>:<sha256 of the change>`.
 *
 * A request whose approval was cut short after it took effect is finished by the first step alone, with no passkey. One
 * that was shown as such can only be finished: anything else claw-auth answers then was never on the screen.
 *
 * A request that only replaces a git org's token has nothing to prepare: its passkey is for sandbox-org-token-replace
 * on `<id>:<org>:<hash of the token's box>`, and the data plane takes no other box.
 *
 * The second step of a request with a git org reads the org's list of git tokens in claw-auth, and checks every org's
 * token again there, so it asks for the admin's passkey for one read of it first: the list, then the approval. The first
 * step reads no list and asks for no passkey. One whose git orgs were not shown with the list (`orgTokensUnread`) is not
 * approved: they are read first.
 */
export async function approveSandboxEnvironmentRequest(
  userId: string,
  shown: SandboxEnvironmentRequestDetail,
): Promise<SandboxEnvironmentRequest> {
  const requestId = shown.id;
  if (shown.requestedByYou !== false) throw new Error(OWN_SANDBOX_REQUEST_TEXT);
  const path = `${BASE}/${encodeURIComponent(requestId)}`;
  if (shown.kind === 'org-token') {
    const boxHash = replacedTokenHash(shown);
    if (!boxHash) throw new Error(SANDBOX_REQUEST_CHANGED_TEXT);
    return clawApiRequest<SandboxEnvironmentRequest>(`${path}/approve`, {
      userId,
      method: 'POST',
      headers: await clawAdminPasskeyHeaders(
        SANDBOX_ORG_TOKEN_REPLACE_ACTION,
        sandboxOrgTokenReplaceTarget(requestId, shown.name, boxHash),
      ),
      body: '{}',
    });
  }
  if (!isApprovable(shown)) {
    throw new Error('This request can no longer be approved as it is: its details say why');
  }
  const listed = approvalReadsOrgTokens(shown);
  if (orgTokensToRead(shown)) throw new Error(READ_ORG_TOKENS_FIRST_TEXT);
  const clawOrg = listed ? (await getSandboxOrgs(userId, [])).clawOrg : '';
  // the first step reads no list of git tokens: no passkey for it
  const prepared = await clawApiRequest<PreparedApproval>(`${path}/approval`, {
    userId,
    method: 'POST',
    body: '{}',
  });
  if (!isObject(prepared)) throw new Error(SANDBOX_REQUEST_CHANGED_TEXT);
  // "Approved already" is taken only for a request that was shown as such: else nobody here approved what was read
  if (
    shown.alreadyApproved === true &&
    'approved' in prepared &&
    Object.keys(prepared).length === 1
  )
    return prepared.approved;
  const passkey = await shownApprovalPasskey(prepared, shown);
  const list = listed ? await orgTokensPasskey(userId, clawOrg) : {};
  const headers = { ...list, ...(await clawAdminPasskeyHeaders(...passkey)) };
  return clawApiRequest<SandboxEnvironmentRequest>(`${path}/approve`, {
    userId,
    method: 'POST',
    headers,
    body: '{}',
  });
}

/**
 * Rejects a request, or withdraws one's own: asks for the admin's passkey, for this request. Without it nothing
 * changes: the data plane keeps what came with the request until a rejection it checked the passkey of.
 */
export async function rejectSandboxEnvironmentRequest(
  userId: string,
  requestId: string,
  note?: string,
): Promise<SandboxEnvironmentRequest> {
  const headers = await clawAdminPasskeyHeaders(
    SANDBOX_ENV_REJECT_ACTION,
    sandboxEnvRejectTarget(requestId),
  );
  return clawApiRequest<SandboxEnvironmentRequest>(
    `${BASE}/${encodeURIComponent(requestId)}/reject`,
    { userId, method: 'POST', headers, body: JSON.stringify(note ? { note } : {}) },
  );
}

function saveFile(content: Blob, name: string): void {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Where the browser downloads an approved request's files from, as one tar file. */
export const sandboxEnvironmentFilesUrl = (requestId: string): string =>
  `${CLAW_API_BASE}/api/v1${BASE}/${encodeURIComponent(requestId)}/files.tar`;

/**
 * Downloads an approved request's files as one tar file. Asks for the admin's passkey (from the
 * click), so the files come only with the header and never from a plain link.
 */
export async function downloadSandboxEnvironmentFiles(
  userId: string,
  request: { id: string; name: string },
): Promise<void> {
  const headers = await clawAdminPasskeyHeaders(
    SANDBOX_ENV_DOWNLOAD_ACTION,
    sandboxEnvDownloadTarget(request.id),
  );
  let tar: Blob;
  try {
    const response = await axios.get<Blob>(sandboxEnvironmentFilesUrl(request.id), {
      responseType: 'blob',
      withCredentials: true,
      headers: { 'x-user-id': userId, ...headers },
    });
    tar = response.data;
  } catch (error) {
    // a refusal comes back as a blob too; read its { error } like every other claw call
    if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
      const body = (await error.response.data
        .text()
        .then(text => JSON.parse(text) as { error?: string; code?: string })
        .catch(() => ({}))) as { error?: string; code?: string };
      throw new ClawApiError(error.response.status, body.error ?? 'Download failed', body.code);
    }
    throw error;
  }
  saveFile(tar, `${request.name}-sandbox-environment.tar`);
}
