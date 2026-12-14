#!/usr/bin/env tsx
/// <reference types="node" />

/**
 * Course demo seed (Spaces side)
 *
 * Builds a new workspace for a university course (CS201, Data Structures and Algorithms): the
 * professor, TAs and students, their user groups, the course channels, six recorded lectures
 * (call, transcript, AI summary, detailed-summary canvas), shared resources and files, the
 * discussions, and the replies of three Claw agents (Xyne, Teaching Assistant, Notes Maker)
 * installed as Spaces apps.
 *
 * Everything is written through the same code the product runs, so stored data has production's
 * shape, including sealed (encrypted) columns and canvas content keys when encryption is on:
 *   workspace          createWorkspaceInOrgData (default project, #general, bot users, keys)
 *   people             org member + workspace user + grantPermissionsForRole (Slack importer)
 *   chat history       conversationService.createConversationWithMessage / addMessageToConversation
 *                      with backdated timestamps and automations suppressed (Slack importer)
 *   lectures           transcriptService.storeRawTranscript → postCallTranscript → postSummaryAsReply,
 *                      callDocumentService.createOrUpdateDetailedSummaryCanvas → postDetailedSummaryToConversation
 *   agent apps         createApp + setAppPermissions + installApp (AGENT bot) + configureWebhook
 *   search             every write queues its Vespa job (Bull); the workers feed Vespa, which embeds
 *
 * The Claw side (agents, runs, tool calls, chat history) lives in claw-auth's database and is
 * written by apps/xyne-claw-auth/backend/scripts/course-demo-claw.ts from the manifest this
 * script prints (one `COURSE_DEMO_MANIFEST_V1:` line in its output).
 *
 * Prerequisites: Postgres, Redis, Y-Sweet, storage and, with encryption on, the encryption
 * service. The Xyne Claw agent must already be registered in the org (a "Xyne" app whose
 * installs post to claw-auth's /claw/api/v1/webhook/app/<appId>).
 *
 * Usage, from source (apps/backend):
 *   pnpm exec dotenv -e .env.local -- pnpm exec tsx scripts/course-demo-seed.ts \
 *     --owner you@company.com --org <spaces orgId> [--check]
 * In a deployed backend pod, as the bundle scripts/course-demo/build-handoff.mjs builds: see the
 * runbook it writes.
 *
 * Flags:
 *   --owner <email>         required: the course co-ordinator, an existing member of --org; becomes owner
 *   --org <orgId>           required: the Spaces org the workspace goes in
 *   --check                 check everything and write nothing
 *   --code <name>           workspace name (default CS201); the run stops if it already exists
 *   --email-domain <d>      domain of the seeded people (default <code>.demo)
 *   --password <pw>         password for the seeded people (default: none, they cannot sign in)
 *   --xyne-app <appId>      the Xyne Claw agent's Spaces app (default: found by name and webhook)
 *   --claw-url <url>        claw-auth base URL (default: taken from the Xyne app's webhook)
 *   --agent-name-prefix <p> prefix for the course agents' app names (test runs beside a real one)
 *   --manifest <path>       also write the manifest JSON to this file
 *   --skip-vespa            queue no search jobs
 */

import fs from 'fs';
import { gzipSync } from 'zlib';
import { randomUUID } from 'crypto';
import {
  AuthProvider,
  CallOrigin,
  CallStatus,
  CallType,
  ChannelRole,
  ChannelScopeType,
  ChannelType,
  ChannelVisibility,
  InvitationResponse,
  MeetingStatus,
  MessageType,
  OrgRole,
  ProjectType,
  UserStatus,
  UserType,
  WorkspaceRole,
} from '@xyne/shared';
import type { Request } from 'express';
import type { UploadedFileResult } from '../src/services/fileUploadService';
import type { TranscriptEntry } from '../src/services/transcriptService';
import type { CitationSegment } from '../src/services/callSummaryCitations';

import { SEEDED_PEOPLE, STUDENTS, TAS, USER_GROUPS, lectureAttendees, type Person, type PersonKey } from './course-demo/people';
import { LECTURES, type Lecture } from './course-demo/lectures';
import { FILES } from './course-demo/files';
import { AGENTS, CHANNELS, THREADS, type AgentSlug, type Line, type Speaker, type Thread } from './course-demo/threads';
import { buildRun, type BuiltRun, type RunIndex, type SeededMessage } from './course-demo/runs';

// ─── Settings ───────────────────────────────────────────────────────────────

const FLAGS: Record<string, 'value' | 'switch'> = {
  owner: 'value', org: 'value', check: 'switch', code: 'value', 'email-domain': 'value', password: 'value',
  'xyne-app': 'value', 'claw-url': 'value', 'agent-name-prefix': 'value', manifest: 'value', 'skip-vespa': 'switch',
};

function parseFlags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-') continue;
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/s);
    const kind = m ? FLAGS[m[1]!] : undefined;
    if (!m || !kind) throw new Error(`Unknown argument "${arg}". Flags: ${Object.keys(FLAGS).map((f) => `--${f}`).join(' ')}`);
    if (kind === 'switch') {
      out.set(m[1]!, 'true');
    } else if (m[2] !== undefined) {
      out.set(m[1]!, m[2]);
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`--${m[1]} needs a value`);
      out.set(m[1]!, next);
      i++;
    }
  }
  return out;
}

const flags = parseFlags(process.argv.slice(2));
const OWNER_EMAIL = (flags.get('owner') ?? '').trim().toLowerCase();
const ORG_ID = (flags.get('org') ?? '').trim();
const CHECK = flags.has('check');
const CODE = (flags.get('code') ?? 'CS201').trim();
const EMAIL_DOMAIN = (flags.get('email-domain') ?? `${CODE.toLowerCase()}.demo`).trim();
const PASSWORD = flags.get('password') ?? '';
const XYNE_APP_ID = flags.get('xyne-app')?.trim() || null;
const CLAW_URL_FLAG = flags.get('claw-url')?.trim().replace(/\/+$/, '') || null;
const AGENT_NAME_PREFIX = flags.get('agent-name-prefix') ?? '';
const MANIFEST_FILE = flags.get('manifest') ?? null;
const SKIP_VESPA = flags.has('skip-vespa');
const MANIFEST_MARKER = 'COURSE_DEMO_MANIFEST_V1:';

// ─── Backend code, loaded after the secrets ─────────────────────────────────
//
// A deployed backend keeps its secrets (DATABASE_URL, REDIS_PASSWORD, ...) as KMS ciphertext and
// decrypts them before config/env.ts is first imported, so every backend module is imported here,
// after loadKmsSecrets(), and never at the top of this file. Without SECRETS_KMS_KEY_NAME (local
// runs) loadKmsSecrets() does nothing.

let repositories!: typeof import('../src/database/repositories/index')['repositories'];
let db!: typeof import('../src/database/client')['db'];
let runInRequestContext!: typeof import('../src/database/tenant/context')['runInRequestContext'];
let asSystem!: typeof import('../src/bypassAcl/base')['asSystem'];
let inWorkspace!: typeof import('../src/bypassAcl/base')['inWorkspace'];
let createWorkspaceInOrgData!: typeof import('../src/bypassAcl/userServices')['createWorkspaceInOrgData'];
let processCallWithSummaryTx!: typeof import('../src/bypassAcl/transactions/transcriptService')['processCallWithSummaryTx'];
let config!: typeof import('../src/config/env')['config'];
let hashPassword!: typeof import('../src/utils/passwordUtils')['hashPassword'];
let grantPermissionsForRole!: typeof import('../src/services/permissionMatrix')['grantPermissionsForRole'];
let conversationService!: typeof import('../src/services/conversationService')['conversationService'];
let uploadFiles!: typeof import('../src/services/fileUploadService')['uploadFiles'];
let transcriptService!: typeof import('../src/services/transcriptService')['transcriptService'];
let callDocumentService!: typeof import('../src/services/callDocumentService')['callDocumentService'];
let buildParticipantMap!: typeof import('../src/services/callDocumentService')['buildParticipantMap'];
let numberTranscriptSegments!: typeof import('../src/services/callSummaryCitations')['numberTranscriptSegments'];
let getCanvasUrl!: typeof import('../src/services/canvasService')['getCanvasUrl'];
let getEncryptionProvider!: typeof import('../src/services/encryption')['getEncryptionProvider'];
let unifiedBotUserService!: typeof import('../src/bots/unified/services/unified-bot-user-service')['unifiedBotUserService'];
let initializeBotRegistry!: typeof import('../src/bots/registry')['initializeBotRegistry'];
let installApp!: typeof import('../src/apps/core/appUtils')['installApp'];
let configureWebhook!: typeof import('../src/apps/core/appUtils')['configureWebhook'];
let vespaQueue!: typeof import('../src/queues/vespaQueue')['vespaQueue'];
let callSchema!: typeof import('../src/vespa/src/types')['callSchema'];
let fileSchema!: typeof import('../src/vespa/src/types')['fileSchema'];
let SubApp!: typeof import('../src/vespa/src/types')['SubApp'];
let backendLoaded = false;

async function loadBackend() {
  const { loadKmsSecrets } = await import('../src/config/kmsSecrets');
  await loadKmsSecrets();
  // First: repositories/index ↔ aclAuditService is an import cycle that crashes when entered
  // from the other side.
  ({ repositories } = await import('../src/database/repositories/index'));
  ({ db } = await import('../src/database/client'));
  ({ runInRequestContext } = await import('../src/database/tenant/context'));
  ({ asSystem, inWorkspace } = await import('../src/bypassAcl/base'));
  ({ createWorkspaceInOrgData } = await import('../src/bypassAcl/userServices'));
  ({ processCallWithSummaryTx } = await import('../src/bypassAcl/transactions/transcriptService'));
  ({ config } = await import('../src/config/env'));
  ({ hashPassword } = await import('../src/utils/passwordUtils'));
  ({ grantPermissionsForRole } = await import('../src/services/permissionMatrix'));
  ({ conversationService } = await import('../src/services/conversationService'));
  ({ uploadFiles } = await import('../src/services/fileUploadService'));
  ({ transcriptService } = await import('../src/services/transcriptService'));
  ({ callDocumentService, buildParticipantMap } = await import('../src/services/callDocumentService'));
  ({ numberTranscriptSegments } = await import('../src/services/callSummaryCitations'));
  ({ getCanvasUrl } = await import('../src/services/canvasService'));
  ({ getEncryptionProvider } = await import('../src/services/encryption'));
  ({ unifiedBotUserService } = await import('../src/bots/unified/services/unified-bot-user-service'));
  ({ initializeBotRegistry } = await import('../src/bots/registry'));
  ({ installApp, configureWebhook } = await import('../src/apps/core/appUtils'));
  ({ vespaQueue } = await import('../src/queues/vespaQueue'));
  ({ callSchema, fileSchema, SubApp } = await import('../src/vespa/src/types'));
  backendLoaded = true;
}

/** What register-in-spaces grants a Claw agent (xyne-claw-auth routes/agents.ts CLAW_AGENT_SCOPES). */
const CLAW_AGENT_SCOPES = [
  'chat:write', 'channels:read', 'users:read', 'usergroups:read', 'tickets:read', 'tickets:write',
  'files:read', 'files:write', 'im:write', 'email:read', 'email:write', 'search:read', 'kb:read',
  'kb:write', 'canvas:read', 'canvas:write', 'workflows:read', 'automations:read', 'automations:write',
  'sdlc:read', 'sdlc:write', 'activity:read',
];

const log = (s: string) => console.log(`  ${s}`);

// ─── Time ───────────────────────────────────────────────────────────────────

const NOW = Date.now();
const MINUTE = 60_000;

/** `daysAgo` days before today (IST calendar), at `hhmm` IST. Never in the future. */
function istAt(daysAgo: number, hhmm: string): Date {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(NOW));
  const base = new Date(`${today}T${hhmm}:00+05:30`);
  const d = new Date(base.getTime() - daysAgo * 24 * 60 * MINUTE);
  return d.getTime() > NOW - MINUTE ? new Date(NOW - MINUTE) : d;
}

const clampPast = (d: Date) => (d.getTime() > NOW - 30_000 ? new Date(NOW - 30_000) : d);

// ─── State built up during the run ──────────────────────────────────────────

type SeedUser = { id: string; name: string; email: string; orgMemberId: string };

const people = new Map<PersonKey, SeedUser>();
const agents = new Map<AgentSlug, { name: string; appId: string; botUserId: string }>();
const channels = new Map<string, { id: string; slug: string; visibility: 'PUBLIC' | 'PRIVATE'; members: Set<string> }>();
const groups = new Map<string, { id: string; name: string; alias: string }>();
const runIndex: RunIndex = { workspaceId: '', lectures: new Map(), lines: new Map(), threads: new Map(), files: new Map() };
const manifestRuns: Array<Record<string, unknown>> = [];
const vespaJobs: Array<Record<string, unknown>> = [];

// ─── Foundation ─────────────────────────────────────────────────────────────

async function preflight() {
  if (!OWNER_EMAIL || !ORG_ID) {
    throw new Error('Pass --owner <email> (the course co-ordinator, an existing member of the org) and --org <spaces orgId>.');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(CODE)) throw new Error(`--code "${CODE}" is not a usable workspace name.`);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(EMAIL_DOMAIN)) throw new Error(`--email-domain "${EMAIL_DOMAIN}" is not a domain.`);
  if (!config.ysweet.url) throw new Error('Y_SWEET_URL is not set: lecture canvases are written to Y-Sweet.');
  if (config.env === 'production' && /localhost|127\.0\.0\.1/.test(config.ysweet.url)) {
    throw new Error(`Y_SWEET_URL is ${config.ysweet.url} in production: run this in a pod that has Y-Sweet (the workflow worker or the API).`);
  }
  log(`🔧 env ${config.env} · encryption ${config.enc.enableDbEncryption ? 'on' : 'off'} · Y-Sweet ${config.ysweet.url}`);
  // The bot catalog is filled at backend startup; workspace creation syncs bot users from it, and
  // the lecture pipeline posts as the Xyne Automatic bot.
  initializeBotRegistry();
  if (config.enc.enableDbEncryption || config.enc.apiClientEncryptionEnabled) {
    // The public build's provider refuses every call; the private overlay's talks to the encryption service.
    try {
      await getEncryptionProvider().getEncryptedFieldsConfig();
      log('🔐 encryption service answers');
    } catch (error) {
      throw new Error(
        `Encryption is enabled but the encryption provider cannot answer (${error instanceof Error ? error.message : error}). ` +
          'Run from a checkout with the private encryption overlay and the encryption service up, or turn the ENC flags off.',
      );
    }
  }
  if (!SKIP_VESPA) {
    await vespaQueue.initialize();
    log('📮 search queue (Redis) connected');
  }
}

async function foundation() {
  return asSystem(['OrgMember', 'User', 'Organization', 'Workspace'], 'course demo seed: resolve the co-ordinator and their org', async () => {
    const orgMember = await db.orgMember.findUnique({ where: { email: OWNER_EMAIL }, select: { memberId: true, orgId: true } });
    if (!orgMember) throw new Error(`No org member with email ${OWNER_EMAIL}.`);
    if (orgMember.orgId !== ORG_ID) throw new Error(`${OWNER_EMAIL} is a member of org ${orgMember.orgId}, not --org ${ORG_ID}.`);
    const org = await db.organization.findUnique({ where: { orgId: orgMember.orgId }, select: { orgId: true, name: true } });
    if (!org) throw new Error(`Org ${orgMember.orgId} not found.`);
    const existingUser = await db.user.findFirst({
      where: { orgMemberId: orgMember.memberId, userType: UserType.USER },
      orderBy: { createdAt: 'asc' },
      select: { name: true, picture: true, authProvider: true, providerUserId: true, email: true },
    });
    if (!existingUser) throw new Error(`${OWNER_EMAIL} has no user in any workspace yet; sign in once first.`);
    const clash = await db.workspace.findFirst({ where: { orgId: org.orgId, name: CODE }, select: { id: true } });
    if (clash) {
      throw new Error(`Workspace "${CODE}" already exists in ${org.name} (${clash.id}). Seed a fresh one with --code ${CODE}-2.`);
    }
    return { org, orgMember, owner: existingUser };
  });
}

async function createWorkspace(f: Awaited<ReturnType<typeof foundation>>) {
  const { workspace, workspaceUser } = await createWorkspaceInOrgData(
    f.org,
    {
      userId: '',
      providerUserId: f.owner.providerUserId,
      email: f.owner.email,
      name: f.owner.name,
      picture: f.owner.picture,
      authProvider: f.owner.authProvider as AuthProvider,
    },
    CODE,
    { memberId: f.orgMember.memberId },
  );
  people.set('coord', { id: workspaceUser.id, name: workspaceUser.name, email: workspaceUser.email, orgMemberId: f.orgMember.memberId });
  runIndex.workspaceId = workspace.id;
  vespaJobs.push({ schema: 'user', jobType: 'update', create: true, docId: workspaceUser.id });
  await asSystem(['Workspace'], 'course demo seed: describe the course workspace', () =>
    db.workspace.update({
      where: { id: workspace.id },
      data: { description: `${CODE} · Data Structures and Algorithms · lectures, resources, doubts and course agents` },
    }),
  );
  return workspace;
}

// ─── People and groups ──────────────────────────────────────────────────────

const emailOf = (p: Person) => `${p.handle}@${EMAIL_DOMAIN}`.toLowerCase();

/** Same rows the Slack importer writes for a migrated person, plus an email password locally. */
let passwordHashOnce: Promise<string | null> | null = null;
const demoPasswordHash = () => (passwordHashOnce ??= PASSWORD ? hashPassword(PASSWORD) : Promise.resolve(null));

async function ensurePerson(p: Person, workspaceId: string, orgId: string): Promise<SeedUser> {
  const email = emailOf(p);
  return asSystem(['OrgMember', 'OrgMemberCredential', 'User'], 'course demo seed: add a course member to the org and workspace', async () => {
    let member = await db.orgMember.findUnique({ where: { email }, select: { memberId: true, orgId: true } });
    if (member && member.orgId !== orgId) throw new Error(`${email} belongs to another org (${member.orgId}).`);
    const passwordHash = await demoPasswordHash();
    if (!member) {
      member = await db.orgMember.create({
        data: { orgId, email, role: OrgRole.MEMBER, ...(passwordHash ? { passwordHash } : {}) },
        select: { memberId: true, orgId: true },
      });
      if (passwordHash) await db.orgMemberCredential.create({ data: { memberId: member.memberId, orgId, passwordHash } });
    }
    const role = p.key === 'prof' ? WorkspaceRole.ADMIN : WorkspaceRole.MEMBER;
    const user = await db.user.create({
      data: {
        name: p.name,
        email,
        picture: `https://ui-avatars.com/api/?name=${encodeURIComponent(p.name)}&background=random&color=fff`,
        // Email accounts: the login path verifies orgMember.passwordHash and refuses a provider mismatch.
        authProvider: AuthProvider.EMAIL,
        providerUserId: `email-${email}`,
        status: UserStatus.ACTIVE,
        role,
        workspaceId,
        orgMemberId: member.memberId,
        metadata: { title: p.title },
      },
      select: { id: true, name: true, email: true },
    });
    await grantPermissionsForRole(user.id, email, role, workspaceId);
    vespaJobs.push({ schema: 'user', jobType: 'update', create: true, docId: user.id });
    return { id: user.id, name: user.name, email: user.email, orgMemberId: member.memberId };
  });
}

async function createPeople(workspaceId: string, orgId: string) {
  for (const p of SEEDED_PEOPLE) people.set(p.key, await ensurePerson(p, workspaceId, orgId));
  log(`👥 ${SEEDED_PEOPLE.length} people (1 professor, ${TAS.length} TAs, ${STUDENTS.length} students)`);
}

async function createGroups(workspaceId: string, ownerId: string) {
  const membersOf: Record<string, PersonKey[]> = {
    professor: ['prof'],
    tas: TAS.map((t) => t.key),
    students: STUDENTS.map((s) => s.key),
  };
  for (const g of USER_GROUPS) {
    const group = await db.userGroup.create({
      data: { name: g.name, alias: g.alias, description: g.description, workspaceId, createdBy: ownerId },
      select: { id: true },
    });
    await db.userGroupMapping.createMany({
      data: membersOf[g.alias]!.map((k) => ({ userGroupId: group.id, workspaceId, userId: person(k).id })),
    });
    groups.set(g.alias, { id: group.id, name: g.name, alias: g.alias });
  }
  log(`👪 groups: ${USER_GROUPS.map((g) => `@${g.alias}`).join(', ')}`);
}

const person = (k: PersonKey): SeedUser => {
  const u = people.get(k);
  if (!u) throw new Error(`unknown person ${k}`);
  return u;
};

// ─── Channels ───────────────────────────────────────────────────────────────

function membersFor(spec: (typeof CHANNELS)[number] | 'general'): PersonKey[] {
  const all: PersonKey[] = ['prof', ...TAS.map((t) => t.key), ...STUDENTS.map((s) => s.key)];
  if (spec === 'general' || spec.members === 'all') return all;
  const out: PersonKey[] = [];
  if (spec.members.includes('prof')) out.push('prof');
  if (spec.members.includes('tas')) out.push(...TAS.map((t) => t.key));
  if (spec.members.includes('students')) out.push(...STUDENTS.map((s) => s.key));
  return out;
}

async function addMembers(channelId: string, keys: PersonKey[], adminKeys: PersonKey[]) {
  const coord = person('coord');
  await repositories.channelParticipants.addParticipant(channelId, coord.id, ChannelRole.ADMIN);
  for (const k of keys) {
    await repositories.channelParticipants.addParticipant(channelId, person(k).id, adminKeys.includes(k) ? ChannelRole.ADMIN : ChannelRole.MEMBER);
  }
}

async function createChannels(workspaceId: string) {
  const project = await db.project.findFirst({ where: { workspaceId, type: ProjectType.DEFAULT }, select: { id: true } });
  if (!project) throw new Error('The workspace has no default project.');
  const board = await db.board.findFirst({ where: { projectId: project.id }, select: { id: true } });
  vespaJobs.push({ schema: 'project', jobType: 'feed', docId: project.id });
  const coord = person('coord');

  // #general comes with the workspace; everyone joins it.
  const general = await db.channel.findFirst({ where: { workspaceId, name: { equals: 'general', mode: 'insensitive' } }, select: { id: true } });
  if (!general) throw new Error('The workspace has no #general channel.');
  await db.channel.update({ where: { id: general.id }, data: { description: 'Everyone in CS201: introductions, general chat and anything that does not fit elsewhere' } });
  const generalMembers = membersFor('general');
  await addMembers(general.id, generalMembers, ['prof']);
  channels.set('general', { id: general.id, slug: 'general', visibility: 'PUBLIC', members: new Set([coord.id, ...generalMembers.map((k) => person(k).id)]) });

  for (const spec of CHANNELS) {
    const channelId = randomUUID();
    const createdAt = istAt(25, '08:30');
    await db.channel.create({
      data: {
        id: channelId,
        name: spec.slug,
        description: spec.purpose,
        type: ChannelType.DEFAULT,
        scopeType: ChannelScopeType.DEFAULT,
        visibility: spec.visibility === 'PRIVATE' ? ChannelVisibility.PRIVATE : ChannelVisibility.PUBLIC,
        createdBy: coord.id,
        projectId: project.id,
        workspaceId,
        participantCount: 0,
        isMigrated: false,
        createdAt,
        lastActivityAt: createdAt,
      },
    });
    if (board) {
      await db.channelBoardMapping.create({
        data: { id: randomUUID(), channelId, boardId: board.id, workspaceId, isDefault: true, createdBy: coord.id, createdAt, updatedAt: createdAt },
      });
    }
    await db.channelStats.create({ data: { channelId, lastActivityAt: createdAt, participantCount: 0, workspaceId } });
    const keys = membersFor(spec);
    await addMembers(channelId, keys, ['prof']);
    channels.set(spec.slug, { id: channelId, slug: spec.slug, visibility: spec.visibility, members: new Set([coord.id, ...keys.map((k) => person(k).id)]) });
  }

  // Stars, and the denormalized member counts the sidebar reads.
  for (const spec of CHANNELS.filter((c) => c.starred)) {
    await db.channelUserStatus.updateMany({ where: { channelId: channels.get(spec.slug)!.id }, data: { isStarred: true } });
  }
  log(`💬 channels: #general + ${CHANNELS.map((c) => `#${c.slug}${c.visibility === 'PRIVATE' ? ' 🔒' : ''}`).join(', ')}`);
}

async function syncChannelCounts() {
  for (const c of channels.values()) {
    const count = await db.channelParticipant.count({ where: { channelId: c.id } });
    await db.channel.update({ where: { id: c.id }, data: { participantCount: count } });
    await db.channelStats.updateMany({ where: { channelId: c.id }, data: { participantCount: count } });
    vespaJobs.push({ schema: 'chat_container', jobType: 'feed', docId: c.id });
  }
}

// ─── Agents as Spaces apps ──────────────────────────────────────────────────

/** A Claw agent app's install webhook: `<claw-auth>/claw/api/v1/webhook/app/<appId>`. */
const CLAW_WEBHOOK = /^(https?:\/\/[^\s]+?)\/claw\/api\/v1\/webhook\/app\/([^/?#\s]+)$/;

type AgentAppPlan = { slug: AgentSlug; name: string; appId: string | null; description: string };
type AgentPlan = { clawUrl: string; apps: AgentAppPlan[] };

/** What the course apps' description says, so a re-run (after a failed one) can tell its own apps apart. */
const appMarker = (slug: AgentSlug) => `Claw agent (${slug}) · ${CODE}`;

/**
 * Which Spaces apps the course agents are: Xyne is the org's existing Claw-registered app (never
 * created here); Teaching Assistant and Notes Maker are this course's own apps, created on the
 * real run, or reused when an earlier run of this course left them behind. Writes nothing.
 */
async function planAgentApps(orgId: string): Promise<AgentPlan> {
  return asSystem(['Apps', 'InstalledApps'], 'course demo seed: find the agent apps across the org', async () => {
    const xyneCandidates = XYNE_APP_ID
      ? await db.apps.findMany({ where: { id: XYNE_APP_ID } })
      : await db.apps.findMany({ where: { orgId, name: { equals: 'Xyne', mode: 'insensitive' } } });
    let xyne: { id: string; name: string; clawUrl: string } | null = null;
    for (const app of xyneCandidates) {
      if (app.orgId !== orgId) throw new Error(`--xyne-app ${app.id} belongs to org ${app.orgId}, not ${orgId}.`);
      const installs = await db.installedApps.findMany({ where: { appId: app.id, webhookUrl: { not: null } }, select: { webhookUrl: true }, take: 50 });
      for (const i of installs) {
        const m = i.webhookUrl?.match(CLAW_WEBHOOK);
        if (m && m[2] === app.id) {
          xyne = { id: app.id, name: app.name, clawUrl: m[1]! };
          break;
        }
      }
      if (xyne) break;
    }
    if (!xyne) {
      throw new Error(
        XYNE_APP_ID
          ? `App ${XYNE_APP_ID} has no install whose webhook is claw-auth's /claw/api/v1/webhook/app/${XYNE_APP_ID}.`
          : `No "Xyne" app in org ${orgId} is registered with Claw (no install posts to /claw/api/v1/webhook/app/<appId>). Pass --xyne-app <appId>.`,
      );
    }
    const clawUrl = CLAW_URL_FLAG ?? xyne.clawUrl;

    const apps: AgentAppPlan[] = [];
    for (const a of AGENTS) {
      if (a.slug === 'xyne') {
        apps.push({ slug: a.slug, name: xyne.name, appId: xyne.id, description: a.description });
        continue;
      }
      const name = `${AGENT_NAME_PREFIX}${a.name}`;
      const existing = (await db.apps.findMany({ where: { orgId, name: { equals: name, mode: 'insensitive' } } }))[0];
      if (existing && existing.description !== appMarker(a.slug)) {
        throw new Error(
          `An app named "${existing.name}" (${existing.id}) already exists in this org and is not this course's. ` +
            'Pass --agent-name-prefix to name the course agents differently.',
        );
      }
      apps.push({ slug: a.slug, name, appId: existing?.id ?? null, description: a.description });
    }
    return { clawUrl, apps };
  });
}

/** The seeded people's emails must be free, or already this org's (a re-run reuses them). */
async function checkPeople(orgId: string) {
  const emails = SEEDED_PEOPLE.map(emailOf);
  const members = await asSystem(['OrgMember'], 'course demo seed: check the course emails', () =>
    db.orgMember.findMany({ where: { email: { in: emails } }, select: { email: true, orgId: true } }),
  );
  const foreign = members.filter((m) => m.orgId !== orgId);
  if (foreign.length > 0) {
    throw new Error(`${foreign.length} course emails belong to another org (e.g. ${foreign[0]!.email}). Pass a different --email-domain.`);
  }
  log(`👥 ${emails.length} course people @${EMAIL_DOMAIN}: ${emails.length - members.length} new, ${members.length} already in the org (reused)`);
}

/** Run `fn` as the co-ordinator in a request of their own, the way an API call by them would. */
function asCoordinator<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const coord = person('coord');
  const req = { user: { id: coord.id, workspaceId, role: WorkspaceRole.OWNER, memberId: coord.orgMemberId } } as unknown as Request;
  return runInRequestContext(req, fn);
}

/** register-in-spaces, done from this side: the agent's org app, its scopes, an AGENT install here. */
async function registerAgents(workspaceId: string, orgId: string, plan: AgentPlan) {
  const coord = person('coord');
  const known = new Set((await repositories.appPermissions.findAll()).map((p) => `${p.name}:${String(p.type).toLowerCase()}`));
  const scopes = CLAW_AGENT_SCOPES.filter((s) => known.has(s));

  for (const a of plan.apps) {
    // Apps are org-level: read them outside this workspace's scope.
    let app = a.appId
      ? await asSystem(['Apps'], 'course demo seed: load the agent app', () => repositories.apps.findById(a.appId!))
      : null;
    if (a.appId && !app) throw new Error(`app ${a.appId} (${a.name}) disappeared`);
    const created = !app;
    if (!app) {
      app = await repositories.apps.createApp({ name: a.name, description: appMarker(a.slug), createdBy: coord.id, orgId });
      // Scopes go on the app before installing: installApp copies them onto the install as APPROVED.
      // An existing app keeps its own (only its creator may edit the template).
      if (scopes.length) await repositories.appPermissions.setAppPermissions(app.id, scopes);
    }

    // Pre-create the bot as AGENT under the email installApp derives, so it reuses this user instead
    // of asking claw-auth whether the app is an agent (claw-auth learns the app id from the manifest).
    const botName = app.name.toLowerCase().trim().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    const email = `${botName}-${workspaceId}@app.xyne.ai`;
    if (!(await repositories.users.findByEmail(email, workspaceId))) {
      const member =
        (await repositories.orgMembers.findByEmail(email)) ??
        (await repositories.orgMembers.create({ email, role: OrgRole.MEMBER, organization: { connect: { orgId } } }));
      await repositories.users.create({
        name: app.name,
        email,
        providerUserId: `xyne-app-${app.id}`,
        authProvider: AuthProvider.API_KEY,
        userType: UserType.AGENT,
        status: 'ACTIVE',
        workspace: { connect: { id: workspaceId } },
        orgMember: { connect: { memberId: member.memberId } },
      });
    }
    // Installed as the co-ordinator, as the install API does: the user's Apps ACL sees the org's
    // apps (workspace scope alone would hide an app another workspace created).
    const appId = app.id;
    const install = await asCoordinator(workspaceId, async () => {
      await installApp(appId, workspaceId);
      await configureWebhook(appId, `${plan.clawUrl}/claw/api/v1/webhook/app/${appId}`, workspaceId);
      return repositories.installedApps.findFirst({ where: { appId, user: { workspaceId } } });
    });
    if (!install) throw new Error(`installing ${a.name} produced no installed_apps row`);
    agents.set(a.slug, { name: app.name, appId: app.id, botUserId: install.userId });
    vespaJobs.push({ schema: 'user', jobType: 'update', create: true, docId: install.userId });

    for (const spec of CHANNELS.filter((c) => c.agents.includes(a.slug))) {
      const ch = channels.get(spec.slug)!;
      await repositories.channelParticipants.addParticipant(ch.id, install.userId, ChannelRole.MEMBER);
      ch.members.add(install.userId);
    }
    const gen = channels.get('general')!;
    await repositories.channelParticipants.addParticipant(gen.id, install.userId, ChannelRole.MEMBER);
    gen.members.add(install.userId);
    log(`🤖 @${app.name} — app ${app.id}${created ? ' (new)' : ''}, bot ${install.userId}`);
  }
}

// ─── Text ───────────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s: string) => escapeHtml(s).replace(/"/g, '&quot;');

const isAgent = (s: Speaker): s is AgentSlug => AGENTS.some((a) => a.slug === s);
const nameOf = (s: Speaker) => (isAgent(s) ? agents.get(s)!.name : person(s).name);
const idOf = (s: Speaker) => (isAgent(s) ? agents.get(s)!.botUserId : person(s).id);

function mentionHtml(token: string): string {
  if (token.startsWith('group:')) {
    const g = groups.get(token.slice(6));
    if (!g) throw new Error(`unknown group ${token}`);
    return `<span data-mention="" data-mention-type="group" data-group-id="${g.id}" data-group-name="${attr(g.name)}" data-group-alias="${attr(g.alias)}" class="chat-input-mention">@${escapeHtml(g.alias)}</span>`;
  }
  const s = token as Speaker;
  const name = nameOf(s);
  return `<span data-mention="" data-mention-type="user" data-user-id="${idOf(s)}" data-username="${attr(name)}" class="chat-input-mention">@${escapeHtml(name)}</span>`;
}

function channelHtml(slug: string): string {
  const c = channels.get(slug);
  if (!c) throw new Error(`unknown channel #${slug}`);
  return `<span data-channel-mention="" data-channel-id="${c.id}" data-channel-name="${slug}" data-is-private="${c.visibility === 'PRIVATE'}" class="chat-input-channel-mention">#${slug}</span>`;
}

/** Editor HTML for a human message: paragraphs, line breaks, links, emphasis, mentions. */
function humanHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      let h = escapeHtml(para);
      h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      h = h.replace(/(https?:\/\/[^\s<]+[^\s<.,)])/g, '<a href="$1" target="_blank" rel="noopener noreferrer nofollow">$1</a>');
      h = h.replace(/\{@([a-z0-9:-]+)\}/g, (_m, t: string) => mentionHtml(t)).replace(/\{#([a-z0-9-]+)\}/g, (_m, s: string) => channelHtml(s));
      return `<p>${h.replace(/\n/g, '<br>')}</p>`;
    })
    .join('');
}

/** Agent replies are markdown; mentions become the same spans claw-auth posts. */
const agentMarkdown = (text: string) =>
  text.replace(/\{@([a-z0-9:-]+)\}/g, (_m, t: string) => mentionHtml(t)).replace(/\{#([a-z0-9-]+)\}/g, (_m, s: string) => channelHtml(s));

/** Plain text, as search and the agents' tools see it. */
const plain = (text: string) =>
  text
    .replace(/\{@group:([a-z0-9-]+)\}/g, '@$1')
    .replace(/\{@([a-z0-9-]+)\}/g, (_m, t: string) => `@${nameOf(t as Speaker)}`)
    .replace(/\{#([a-z0-9-]+)\}/g, '#$1')
    .replace(/\{c\d+#\d+\}/g, '')
    .replace(/\*\*/g, '');

// ─── Files ──────────────────────────────────────────────────────────────────

async function upload(keys: string[] | undefined): Promise<UploadedFileResult[]> {
  if (!keys?.length) return [];
  const files = keys.map((k) => {
    const f = FILES[k];
    if (!f) throw new Error(`unknown file ${k}`);
    const buffer = f.bytes();
    return { fieldname: 'files', originalname: f.name, encoding: '7bit', mimetype: f.mime, size: buffer.length, buffer } as Express.Multer.File;
  });
  return uploadFiles(files);
}

// ─── Messages ───────────────────────────────────────────────────────────────

type PostResult = { messageId: string; conversationId: string };

async function post(args: {
  channelSlug: string;
  conversationId: string | null;
  by: Speaker;
  content: string;
  markdown: boolean;
  at: Date;
  files?: string[];
  metadata?: Record<string, unknown>;
}): Promise<PostResult> {
  const channel = channels.get(args.channelSlug)!;
  const userId = idOf(args.by);
  const bot = isAgent(args.by);
  const uploadedFiles = await upload(args.files);
  if (!args.conversationId) {
    const { conversation, message } = await conversationService.createConversationWithMessage({
      channelId: channel.id,
      userId,
      content: args.content,
      msgType: bot ? MessageType.BOT : MessageType.USER,
      uploadedFiles,
      isBot: bot,
      isMarkdown: args.markdown,
      createdAt: args.at,
      isAddingParticipant: false,
      suppressAutomations: true,
      ...(args.metadata ? { messageMetadata: args.metadata } : {}),
    });
    return { messageId: message.messageId, conversationId: conversation.conversationId };
  }
  const { message } = await conversationService.addMessageToConversation({
    conversationId: args.conversationId,
    userId,
    content: args.content,
    msgType: bot ? MessageType.BOT : MessageType.USER,
    uploadedFiles,
    isBot: bot,
    isMarkdown: args.markdown,
    createdAt: args.at,
    lastActivityAt: args.at,
    isAddingParticipant: false,
    markParticipantsRead: true,
    suppressAutomations: true,
    ...(args.metadata ? { metadata: args.metadata } : {}),
  });
  return { messageId: message.messageId, conversationId: args.conversationId };
}

async function react(messageId: string, emoji: string, reactor: string, workspaceId: string) {
  await db.reaction.create({ data: { messageId, userId: reactor, emojiName: emoji, workspaceId } });
  await db.reactionCount.create({ data: { messageId, emojiName: emoji, count: 1, workspaceId } });
}

// ─── Lectures ───────────────────────────────────────────────────────────────

const lectureStart = (l: Lecture) => istAt(l.daysAgo, '10:00');

/** An ended channel call, as LiveKit's webhooks leave it: call, participants, the call message. */
async function createLecture(l: Lecture, workspaceId: string) {
  const prof = person('prof');
  const lectures = channels.get('lectures')!;
  const startedAt = lectureStart(l);
  const endedAt = new Date(startedAt.getTime() + l.durationSec * 1000);
  const attendees: PersonKey[] = [...l.tas, ...lectureAttendees(l.n)];
  const callId = randomUUID();
  const externalId = randomUUID();
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const durationMs = endedAt.getTime() - startedAt.getTime();
  const endedText = `${prof.name} and ${attendees.length} others were in the call for ${Math.floor(durationMs / MINUTE)}m`;

  await db.call.create({
    data: {
      id: callId,
      externalId,
      title: l.title,
      createdByUserId: prof.id,
      organizerId: prof.id,
      channelId: lectures.id,
      workspaceId,
      callType: CallType.VIDEO,
      callOrigin: CallOrigin.CHANNEL,
      status: CallStatus.ENDED,
      roomLink: `${config.frontendUrl}/external/call/${externalId}`,
      timezone: 'Asia/Kolkata',
      startedAt,
      endedAt,
      lastActivityAt: endedAt,
      createdAt: startedAt,
      participantCount: attendees.length + 1,
      participantPreviewUserIds: JSON.stringify([prof.id, ...attendees.slice(0, 5).map((k) => person(k).id)].map((userId) => ({ userId, hasJoined: true }))),
      metadata: { systemMessageId: messageId, conversationId },
    },
  });
  await db.callParticipant.createMany({
    data: ['prof' as PersonKey, ...attendees].map((k, i) => ({
      callId,
      userId: person(k).id,
      invitedBy: prof.id,
      invitedAt: startedAt,
      response: InvitationResponse.ACCEPTED,
      meetingStatus: MeetingStatus.ACCEPTED,
      respondedAt: startedAt,
      joinedAt: new Date(startedAt.getTime() + (i === 0 ? 0 : (i % 9) * 7_000)),
      leftAt: new Date(endedAt.getTime() - (i % 5) * 3_000),
      workspaceId,
    })),
  });
  await db.conversation.create({
    data: { conversationId, channelId: lectures.id, workspaceId, createdBy: 'system', initialMessageId: messageId, createdAt: startedAt, lastActivityAt: endedAt },
  });
  await db.message.create({
    data: {
      messageId,
      conversationId,
      workspaceId,
      senderId: 'system',
      content: endedText,
      msgType: MessageType.SYSTEM,
      showInChannel: false,
      createdAt: startedAt,
      metadata: { isCallMessage: true, callId: externalId, operation: 'call_ended', durationMs, callEndedText: endedText },
    },
  });

  // Transcript: the raw JSONL the transcription agent writes, then the same processing a finished call gets.
  const entries: TranscriptEntry[] = l.transcript.map((t) => ({
    user: person(t.by).name,
    text: t.text,
    timestamp: startedAt.getTime() / 1000 + t.at,
    participant_identity: person(t.by).id,
  }));
  await transcriptService.storeRawTranscript(externalId, entries);
  await transcriptService.postCallTranscript(externalId, messageId);

  // The short AI summary, the call's title on the call message, and the detailed-summary canvas.
  await repositories.calls.update(callId, { aiSummary: l.summary });
  await transcriptService.postSummaryAsReply(conversationId, externalId, l.summary);
  await processCallWithSummaryTx(messageId, l.title);

  const formatted = transcriptService.formatTranscript(entries, externalId);
  const { segments } = numberTranscriptSegments(formatted);
  if (segments.length !== l.transcript.length) {
    throw new Error(`lecture ${l.n}: ${l.transcript.length} transcript lines became ${segments.length} segments; citations would shift`);
  }
  const speakers = await buildParticipantMap(lectures.id).catch(() => new Map());
  for (const s of segments) {
    const info = speakers.get(s.speaker.toLowerCase());
    if (info) s.speakerId = info.userId;
  }
  const bot = await unifiedBotUserService.getBotByBotId('xyne-automatic', workspaceId);
  if (!bot) throw new Error('The workspace has no Xyne Automatic bot.');
  const { canvasId } = await callDocumentService.createOrUpdateDetailedSummaryCanvas(
    externalId,
    l.detailed,
    bot.id,
    conversationId,
    lectures.id,
    startedAt,
    prof.id,
    l.title,
    { callId: externalId, segments: new Map(segments.map((s: CitationSegment) => [s.n, s])) },
    workspaceId,
  );
  if (!canvasId) throw new Error(`lecture ${l.n}: the detailed summary canvas was not created`);
  const canvasTitle = `Detailed Summary - ${l.title}`;
  await callDocumentService.postDetailedSummaryToConversation(conversationId, externalId, getCanvasUrl(canvasId), canvasTitle, workspaceId, 1);

  // Production writes these "now"; the lecture happened days ago.
  const bots = await db.message.findMany({ where: { conversationId, senderId: bot.id }, select: { messageId: true, metadata: true } });
  for (const m of bots) {
    const subtype = (m.metadata as { messageSubtype?: string } | null)?.messageSubtype;
    const at = new Date(endedAt.getTime() + (subtype === 'call_detailed_summary' ? 3 : 2) * MINUTE);
    await db.message.update({ where: { messageId: m.messageId }, data: { createdAt: at } });
  }
  await db.messageAttachment.updateMany({ where: { conversationId }, data: { createdAt: new Date(endedAt.getTime() + MINUTE) } });
  const canvasAt = new Date(endedAt.getTime() + 3 * MINUTE);
  await db.canvas.update({ where: { id: canvasId }, data: { createdAt: canvasAt, updatedAt: canvasAt, lastEditedAt: canvasAt } });
  await db.conversation.update({ where: { conversationId }, data: { lastActivityAt: canvasAt } });

  if (!SKIP_VESPA) {
    vespaJobs.push({ schema: callSchema, jobType: 'feed', docId: callId });
    vespaJobs.push({ schema: fileSchema, jobType: 'feed', docId: callId, app: SubApp.TRANSCRIPT, userId: prof.id, workspaceId });
  }

  runIndex.lectures.set(l.n, {
    n: l.n,
    title: l.title,
    callId,
    externalId,
    conversationId,
    channelId: lectures.id,
    canvasId,
    canvasTitle,
    startedAt,
    endedAt,
    hostName: prof.name,
    attendeeNames: attendees.map((k) => person(k).name),
    segments: segments.map((s: CitationSegment) => ({ n: s.n, timestamp: s.timestamp, speaker: s.speaker, text: s.text })),
    canvasMarkdown: l.detailed.replace(/\s?\[clf-\d+\]/g, ''),
  });
  runIndex.threads.set(`lecture-${l.n}`, []);
  log(`🎓 Lecture ${l.n}: ${l.title} — call ${externalId}, canvas ${canvasId}`);
  return { conversationId, endedAt };
}

// ─── Threads ────────────────────────────────────────────────────────────────

function threadStart(t: Thread): Date {
  if ('lecture' in t.start) {
    const l = LECTURES.find((x) => x.n === (t.start as { lecture: number }).lecture)!;
    return new Date(lectureStart(l).getTime() + l.durationSec * 1000);
  }
  return istAt(t.start.daysAgo, t.start.at);
}

/** The person (or agent) asking: the last human line before the agent line. */
function askerOf(lines: Line[], i: number): { line: Line; index: number } {
  for (let j = i - 1; j >= 0; j--) if (!isAgent(lines[j]!.by)) return { line: lines[j]!, index: j };
  throw new Error('an agent line has no human line before it');
}

async function seedThread(t: Thread, workspaceId: string, conversationId: string | null) {
  const channel = channels.get(t.channel);
  if (!channel) throw new Error(`thread ${t.key}: unknown channel #${t.channel}`);
  const start = threadStart(t);
  const posted: Array<{ messageId: string; at: Date }> = [];
  const threadMessages = runIndex.threads.get(t.key) ?? [];
  runIndex.threads.set(t.key, threadMessages);
  let convId = conversationId;

  for (let i = 0; i < t.lines.length; i++) {
    const line = t.lines[i]!;
    const at = clampPast(new Date(start.getTime() + line.min * MINUTE));
    if (!channel.members.has(idOf(line.by))) throw new Error(`thread ${t.key}: ${line.by} is not a member of #${t.channel}`);

    let res: PostResult;
    let built: BuiltRun | null = null;
    if (isAgent(line.by)) {
      if (!line.run) throw new Error(`thread ${t.key}: agent line ${i} has no run`);
      const asker = askerOf(t.lines, i);
      built = buildRun({
        agentSlug: line.by,
        run: line.run,
        replyTemplate: line.text,
        askedAt: posted[asker.index]!.at,
        idx: runIndex,
        resolveText: agentMarkdown,
      });
      // The reply lands when the run completes.
      const replyAt = clampPast(new Date(Math.max(at.getTime(), built.completedAt.getTime())));
      res = await post({
        channelSlug: t.channel,
        conversationId: convId,
        by: line.by,
        content: built.result,
        markdown: true,
        at: replyAt,
        files: line.files,
        metadata: built.messageMetadata,
      });
      const askerUser = person(asker.line.by as PersonKey);
      const agentName = agents.get(line.by)!.name;
      manifestRuns.push({
        sessionId: built.sessionId,
        agentSlug: built.agentSlug,
        askedBy: { spacesUserId: askerUser.id, email: askerUser.email, name: askerUser.name, orgMemberId: askerUser.orgMemberId },
        channelId: channel.id,
        channelName: t.channel,
        conversationId: res.conversationId,
        task: plain(asker.line.text).replace(new RegExp(`@${agentName}\\s*`, 'i'), '').trim(),
        askedAt: posted[asker.index]!.at.toISOString(),
        startedAt: built.startedAt.toISOString(),
        completedAt: replyAt.toISOString(),
        result: built.result,
        reasoning: built.reasoning,
        provider: built.provider,
        model: built.model,
        toolsUsed: built.toolsUsed,
        toolInvocations: built.toolInvocations,
        tokenUsage: built.tokenUsage,
        latency: built.latency,
        judge: built.judge,
        spacesAskMessageId: posted[asker.index]!.messageId,
        spacesReplyMessageId: res.messageId,
        files: (line.files ?? []).map((k) => FILES[k]!.name),
      });
    } else {
      if (line.run) throw new Error(`thread ${t.key}: human line ${i} has a run`);
      res = await post({ channelSlug: t.channel, conversationId: convId, by: line.by, content: humanHtml(line.text), markdown: false, at, files: line.files });
    }
    convId = res.conversationId;
    posted.push({ messageId: res.messageId, at: built ? clampPast(new Date(Math.max(at.getTime(), built.completedAt.getTime()))) : at });

    const seeded: SeededMessage = {
      messageId: res.messageId,
      conversationId: res.conversationId,
      channelId: channel.id,
      channelSlug: t.channel,
      byName: nameOf(line.by),
      text: plain(line.text),
      at: posted[posted.length - 1]!.at,
    };
    threadMessages.push(seeded);
    if (line.key) {
      if (runIndex.lines.has(line.key)) throw new Error(`line key "${line.key}" is used twice`);
      runIndex.lines.set(line.key, seeded);
    }
    if (line.files?.length && !isAgent(line.by)) {
      const atts = await db.messageAttachment.findMany({ where: { entityId: res.messageId }, select: { id: true }, orderBy: { createdAt: 'asc' } });
      line.files.forEach((k, fi) => {
        if (atts[fi]) runIndex.files.set(k, { attachmentId: atts[fi]!.id, messageId: res.messageId, conversationId: res.conversationId, channelId: channel.id, channelSlug: t.channel, byName: nameOf(line.by), at: seeded.at });
      });
    }
    if (line.react) {
      const others = [...channel.members].filter((id) => id !== idOf(line.by) && ![...agents.values()].some((a) => a.botUserId === id));
      await react(res.messageId, line.react, others[(i * 7 + line.min) % others.length]!, workspaceId);
    }
  }
  return convId;
}

// ─── Search jobs and manifest ───────────────────────────────────────────────

async function queueVespa(workspaceId: string, orgId: string, ownerId: string) {
  if (SKIP_VESPA) {
    log(`⏭  --skip-vespa — skipped ${vespaJobs.length} search jobs (messages, canvases and files queue their own)`);
    return;
  }
  let queued = 0;
  for (const job of vespaJobs) {
    try {
      await vespaQueue.addJob({ workspaceId, orgId, userId: ownerId, ...job } as never);
      queued++;
    } catch (error) {
      log(`⚠️  ${String(job.schema)}/${String(job.docId)}: ${error instanceof Error ? error.message : error}`);
    }
  }
  log(`🔍 queued ${queued}/${vespaJobs.length} search jobs (plus the ones messages, attachments and canvases queue themselves)`);
}

const roleOf = (k: PersonKey) => (k === 'coord' ? 'coordinator' : k === 'prof' ? 'professor' : k.startsWith('ta') ? 'ta' : 'student');

/** The manifest goes out as one marked line (gzip, base64) in this run's output; claw-auth's script reads it from the saved output. */
async function emitManifest(workspace: { id: string; orgId: string; name: string }, clawUrl: string) {
  const manifest = {
    version: 1,
    code: CODE,
    createdAt: new Date(NOW).toISOString(),
    clawUrl,
    workspace,
    agents: AGENTS.map((a) => ({ ...a, ...agents.get(a.slug)! })),
    people: [...people.entries()].map(([key, u]) => ({ key, role: roleOf(key), spacesUserId: u.id, email: u.email, name: u.name, orgMemberId: u.orgMemberId })),
    runs: manifestRuns,
  };
  const json = JSON.stringify(manifest);
  if (MANIFEST_FILE) {
    fs.writeFileSync(MANIFEST_FILE, json);
    log(`🧾 manifest also written to ${MANIFEST_FILE}`);
  }
  const line = `${MANIFEST_MARKER}${gzipSync(Buffer.from(json)).toString('base64')}\n`;
  await new Promise<void>((resolve) => process.stdout.write(line, () => resolve()));
  log(`🧾 manifest printed above (${manifestRuns.length} runs, ${people.size} people, ${Math.round(line.length / 1024)} KB): keep this output for the Claw step`);
}

/** A failed run leaves a half-built workspace; rename it so the next run can use the course code again. */
async function setAsideFailedWorkspace(workspaceId: string) {
  const name = `${CODE} (failed run ${new Date().toISOString().slice(0, 16).replace('T', ' ')})`;
  try {
    await asSystem(['Workspace'], 'course demo seed: set aside a failed run', () => db.workspace.update({ where: { id: workspaceId }, data: { name } }));
    console.error(`   The half-built workspace ${workspaceId} is renamed "${name}"; fix the cause and run again.`);
  } catch (error) {
    console.error(`   Could not rename the half-built workspace ${workspaceId}: ${error instanceof Error ? error.message : error}`);
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n🌱 ${CHECK ? 'Checking' : 'Seeding'} course workspace ${CODE}\n`);
  await loadBackend();
  await preflight();
  const f = await foundation();
  log(`🏛  org ${f.org.name} (${f.org.orgId}), co-ordinator ${OWNER_EMAIL}; "${CODE}" is free`);
  await checkPeople(f.org.orgId);
  const plan = await planAgentApps(f.org.orgId);
  for (const a of plan.apps) log(`🤖 @${a.name}: ${a.appId ? `app ${a.appId}` : 'new app'}`);
  log(`🔗 claw-auth webhook base ${plan.clawUrl}`);
  if (PASSWORD && config.allowedEmailDomains.length > 0 && !config.allowedEmailDomains.includes(EMAIL_DOMAIN.toLowerCase())) {
    log(`⚠️  --password is set but sign-in only allows ${config.allowedEmailDomains.join(', ')}: @${EMAIL_DOMAIN} people still cannot sign in`);
  }
  if (CHECK) {
    console.log(`\n✅ Check passed: nothing was written. Run again without --check to seed ${CODE}.\n`);
    return;
  }

  const workspace = await createWorkspace(f);
  log(`🏫 workspace ${workspace.name} (${workspace.id}) in ${f.org.name}, owner ${OWNER_EMAIL}`);
  try {
    await seedWorkspace(workspace, f.org.orgId, plan);
  } catch (error) {
    await setAsideFailedWorkspace(workspace.id);
    throw error;
  }
}

async function seedWorkspace(workspace: { id: string; name: string }, orgId: string, plan: AgentPlan) {
  await createPeople(workspace.id, orgId);

  const coord = person('coord');
  await inWorkspace(
    ['Channel', 'ChannelParticipant', 'ChannelUserStatus', 'ChannelStats', 'Conversation', 'Message', 'MessageAttachment', 'Call', 'CallParticipant', 'Canvas', 'UserGroup', 'UserGroupMapping', 'Apps', 'InstalledApps', 'Reaction', 'ReactionCount'],
    'course demo seed: build the course workspace content',
    { userId: coord.id, workspaceId: workspace.id },
    async () => {
      await createGroups(workspace.id, coord.id);
      await createChannels(workspace.id);
      await registerAgents(workspace.id, orgId, plan);
      await syncChannelCounts();

      // Lectures and threads in time order, so a run only ever finds what existed before it.
      type Event = { at: number; kind: 'lecture'; lecture: Lecture } | { at: number; kind: 'thread'; thread: Thread };
      const events: Event[] = [
        ...LECTURES.map((l) => ({ at: lectureStart(l).getTime(), kind: 'lecture' as const, lecture: l })),
        ...THREADS.filter((t) => !('lecture' in t.start)).map((t) => ({ at: threadStart(t).getTime(), kind: 'thread' as const, thread: t })),
      ].sort((a, b) => a.at - b.at);

      for (const ev of events) {
        if (ev.kind === 'lecture') {
          const { conversationId } = await createLecture(ev.lecture, workspace.id);
          const lt = THREADS.find((t) => 'lecture' in t.start && t.start.lecture === ev.lecture.n);
          if (lt) await seedThread(lt, workspace.id, conversationId);
        } else {
          await seedThread(ev.thread, workspace.id, null);
          log(`🧵 #${ev.thread.channel} · ${ev.thread.key} (${ev.thread.lines.length} messages)`);
        }
      }
    },
  );

  await queueVespa(workspace.id, orgId, coord.id);

  // The md sync middleware defers its writes (setImmediate); let them land before disconnecting.
  await new Promise((r) => setTimeout(r, 4000));
  await emitManifest({ id: workspace.id, orgId, name: workspace.name }, plan.clawUrl);
  console.log(`\n✅ ${CODE} is ready (workspace ${workspace.id}).`);
  if (PASSWORD) console.log(`   Seeded people have the demo password (<handle>@${EMAIL_DOMAIN}).`);
  console.log('   Next: the Claw step, with this output saved to a file.\n');
}

main()
  .catch((error) => {
    console.error('\n❌ Course demo seed failed:', error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (backendLoaded) {
      if (!SKIP_VESPA) await vespaQueue.close().catch(() => undefined);
      await db.$disconnect().catch(() => undefined);
    }
    process.exit(process.exitCode ?? 0);
  });
