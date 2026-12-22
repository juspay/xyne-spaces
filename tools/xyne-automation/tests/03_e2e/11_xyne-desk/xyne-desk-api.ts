import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { type APIRequestContext, type APIResponse, request } from '@playwright/test';
import { config } from '@/config';
import { BASELINE_USER_ALIAS } from '@/fixtures/baseline';
import { buildRandomSuffix, getStoredUser } from '@/fixtures/fixture-helpers';
import { getUserCatalogEntry } from '@/fixtures/user-catalog';
import {
  apiContextsByUserAlias,
  type ConnectedDeskSourceStatus,
  DEFAULT_DESK_API_USER_ALIAS,
  DESK_INGEST_BASE_TIMEOUT_MS,
  DESK_INGEST_PER_MESSAGE_TIMEOUT_MS,
  DESK_INGEST_POLL_INTERVAL_MS,
  DESK_UI_TIMEOUT_MS,
  type DeliveredMail,
  type DeskChannelTicket,
  type DeskTicketDetails,
  deskChannelDlEmails,
  deskChannelInboxes,
  MOCK_SLACK_BOT_TOKEN,
  MOCK_SLACK_SIGNING_SECRET,
  type MockDeskMailFixture,
  type MockDlMail,
  type MockMailboxStatus,
  mockDeskMails,
  mockDlEmails,
  type SentMail,
  slackChannelIds,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-state';
import {
  assertValidChannelAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

type DeskChannelKind = 'DL' | 'personal' | 'Slack';

// ---------------------------------------------------------------------------
// API context + response helpers
// ---------------------------------------------------------------------------

/**
 * `workspaceId` is for a user who has not logged in during the scenario (so has no stored
 * workspace yet), e.g. the workspace owner acting in another user's workspace.
 */
async function createDevAuthenticatedApiContext(
  userAlias: string,
  workspaceId?: string
): Promise<APIRequestContext> {
  const existingContext = apiContextsByUserAlias.get(userAlias);
  if (existingContext) return existingContext;

  const user = getStoredUser(userAlias);
  const userWorkspaceId = workspaceId ?? user.workspaceId;
  assert.ok(userWorkspaceId, `Expected user "${userAlias}" to have a workspaceId.`);

  // Desk backend setup/assertion calls are API-only, but they must use the same
  // test-auth cookie path as the browser. In Docker/Jenkins the backend sees
  // API calls from another container, so x-dev-mode headers can be rejected by
  // the auth middleware's safe-network guard before the Desk test route runs.
  // The backend binds the login session to x-device-id, so every request on
  // this context carries the device key the login used.
  const apiContext = await request.newContext({
    baseURL: config.backend.baseUrl,
    extraHTTPHeaders: {
      Accept: 'application/json',
      'x-workspace-id': userWorkspaceId,
      'x-device-id': randomUUID(),
    },
  });

  const catalogUser = getUserCatalogEntry(userAlias);
  const params = new URLSearchParams({
    email: catalogUser.email,
    setAsNewUser: 'false',
  });
  const loginResponse = await apiContext.post(`/api/test/auth/login?${params.toString()}`, {
    data: {},
    timeout: DESK_UI_TIMEOUT_MS,
  });

  if (!loginResponse.ok()) {
    const responseBody = await loginResponse.text().catch(() => '');
    await apiContext.dispose();
    throw new Error(
      `Desk API auth for "${userAlias}" failed with status ${loginResponse.status()}. Body: ${responseBody}`
    );
  }

  apiContextsByUserAlias.set(userAlias, apiContext);
  return apiContext;
}

export async function withDevAuthenticatedApiContext<T>(
  userAlias: string,
  callback: (apiContext: APIRequestContext) => Promise<T>
): Promise<T> {
  assertValidUserAlias(userAlias);
  const apiContext = await createDevAuthenticatedApiContext(userAlias);
  return callback(apiContext);
}

/**
 * Runs one of the app's Zero mutations as the user, through /api/zero/push-fallback: the same
 * mutator code and permission checks the app's own writes go through.
 */
export async function runSyncMutation(
  userAlias: string,
  name: string,
  args: Record<string, unknown>,
  workspaceId?: string
): Promise<void> {
  const apiContext = await createDevAuthenticatedApiContext(userAlias, workspaceId);
  const response = await apiContext.post('/api/zero/push-fallback', { data: { name, args } });
  await assertStatus(response, `Sync mutation ${name}`);
  const body = (await response.json()) as { success?: boolean; message?: string };
  assert.equal(body.success, true, `Sync mutation ${name} failed: ${JSON.stringify(body)}`);
}

// The workspace's owner is the first user test login creates (the baseline user); every other
// test user joins as a member. Owner/admin-only Desk setup runs as an admin catalog user, so the
// owner makes that user a workspace admin once, through the app's own users.updateRole mutation.
const deskWorkspaceAdmins = new Set<string>();

/** Makes an admin catalog user a workspace admin (once per worker), as the workspace owner would. */
export async function ensureDeskWorkspaceAdmin(userAlias: string): Promise<void> {
  if (userAlias === BASELINE_USER_ALIAS || deskWorkspaceAdmins.has(userAlias)) return;
  if (getUserCatalogEntry(userAlias).role !== 'admin') return;
  const user = getStoredUser(userAlias);
  assert.ok(
    user.id && user.workspaceId,
    `Expected user "${userAlias}" to have an id and workspace.`
  );
  // The owner is in the same workspace, but has not logged in during the scenario.
  await runSyncMutation(
    BASELINE_USER_ALIAS,
    'users.updateRole',
    {
      workspaceId: user.workspaceId,
      userId: user.id,
      updates: { role: 'ADMIN' },
      timestamp: Date.now(),
    },
    user.workspaceId
  );
  deskWorkspaceAdmins.add(userAlias);
}

/** Throws with the response body when the status is not one of `expected` (default 200). */
export async function assertStatus(
  response: Pick<APIResponse, 'status' | 'text'>,
  label: string,
  expected: number[] = [200]
): Promise<void> {
  if (!expected.includes(response.status())) {
    const responseBody = await response.text();
    throw new Error(`${label} failed with status ${response.status()}. Body: ${responseBody}`);
  }
}

// ---------------------------------------------------------------------------
// Fixture + stored-state lookups
// ---------------------------------------------------------------------------

export function assertFixture(alias: string): MockDeskMailFixture {
  const fixture = mockDeskMails.get(alias);
  assert.ok(fixture, `Expected mock desk mail fixture "${alias}" to exist.`);
  return fixture;
}

export function assertConversationId(mail: MockDeskMailFixture): string {
  assert.ok(mail.conversationId, `Expected mock mail "${mail.alias}" to have a conversationId.`);
  return mail.conversationId;
}

export function getStoredChannelId(channelAlias: string, userAlias: string): string {
  assertValidChannelAlias(channelAlias);
  assertValidUserAlias(userAlias);

  const user = getStoredUser(userAlias);
  const channel = user.channels[channelAlias];
  assert.ok(channel?.id, `Expected stored channel "${channelAlias}" to have an id.`);
  return channel.id;
}

export function getMockDlEmail(dlAlias: string): string {
  const email = mockDlEmails.get(dlAlias);
  assert.ok(email, `Expected mock DL "${dlAlias}" to have been created.`);
  return email;
}

function getSharedMailboxDomain(): string {
  return (
    config.desk.mockSharedMailbox.split('@')[1] ||
    config.desk.mockDlEmail.split('@')[1] ||
    'example.test'
  );
}

/** Lower-cased `<localPart>@<mock shared mailbox domain>`. */
export function buildDeskMailboxEmail(localPart: string): string {
  return `${localPart}@${getSharedMailboxDomain()}`.toLowerCase();
}

function sanitizeNamePart(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Builds an 80-char-safe channel name with the run id and a random suffix, so
 * parallel and repeated runs never collide on channel names.
 */
function buildUniqueDeskChannelName(channelAlias: string): string {
  const runId = sanitizeNamePart(process.env.XYNE_RUN_ID ?? 'local');
  if (!runId) {
    throw new Error('XYNE_RUN_ID must contain at least one alphanumeric character when set');
  }
  const normalizedAlias = sanitizeNamePart(channelAlias) || 'channel-desk';
  const uniqueSuffix = `${runId}-${buildRandomSuffix()}`;
  const maxAliasLength = Math.max(1, 80 - uniqueSuffix.length - 1);
  const trimmedAlias = normalizedAlias.slice(0, maxAliasLength).replace(/-+$/g, '');

  return `${trimmedAlias}-${uniqueSuffix}`;
}

// ---------------------------------------------------------------------------
// Desk mock server (fake Google)
// ---------------------------------------------------------------------------

/** Calls the Desk mock server: the fake Google OAuth and Gmail API the backend talks to. */
async function requestDeskMockServer(
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown
): Promise<unknown> {
  const response = await fetch(`${config.desk.mockServerUrl}${path}`, {
    method,
    ...(body !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const text = await response.text();
  assert.ok(response.ok, `Desk mock server ${method} ${path} answered ${response.status}: ${text}`);
  return JSON.parse(text);
}

/**
 * Signs in to Google as `email` on the Desk mock server's consent page, then follows the
 * redirect to the backend's real OAuth callback. Answers the app page the callback sent the
 * browser to; an `emailError` there is the connect's refusal.
 */
async function completeGoogleSignIn(
  userAlias: string,
  authUrl: string,
  email: string
): Promise<URL> {
  const signIn = new URL(authUrl);
  signIn.searchParams.set('email', email);
  const consent = await fetch(signIn, { redirect: 'manual' });
  const callbackUrl = consent.headers.get('location');
  assert.ok(
    consent.status === 302 && callbackUrl,
    `Desk mock server sign-in for ${email} answered ${consent.status}: ${await consent.text()}`
  );

  const callback = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.get(callbackUrl, { maxRedirects: 0, timeout: DESK_UI_TIMEOUT_MS })
  );
  const landing = callback.headers().location;
  assert.ok(
    callback.status() >= 300 && callback.status() < 400 && landing,
    `Google OAuth callback for ${email} answered ${callback.status()}: ${await callback.text()}`
  );
  return new URL(landing, config.dashboard.baseUrl);
}

/** The shared Desk mailbox of a workspace: one address per workspace, so parallel scenarios agree on it. */
function buildWorkspaceMailboxEmail(workspaceId: string): string {
  return buildDeskMailboxEmail(`desk-shared-${sanitizeNamePart(workspaceId)}`);
}

export async function requestWorkspaceMailboxConnect(userAlias: string): Promise<APIResponse> {
  return withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.post('/api/integrations/google/connect/workspace/init', {
      data: { platform: 'web' },
    })
  );
}

/**
 * Connects the workspace's shared Desk mailbox (the one DL desks receive mail through) with the
 * real Google connect flow, unless it is already connected. Scenarios run in parallel, so another
 * one may connect it first: both the init's 409 and the callback's "already exists" mean it is there.
 * Answers the mailbox address.
 */
export async function ensureWorkspaceMailbox(userAlias: string): Promise<string> {
  const user = getStoredUser(userAlias);
  assert.ok(user.workspaceId, `Expected user "${userAlias}" to have a workspaceId.`);
  const email = buildWorkspaceMailboxEmail(user.workspaceId);

  await ensureDeskWorkspaceAdmin(userAlias);
  const init = await requestWorkspaceMailboxConnect(userAlias);
  if (init.status() === 409) return email;
  await assertStatus(init, 'Workspace Desk mailbox connect');
  const { authUrl } = (await init.json()) as { authUrl: string };

  const landing = await completeGoogleSignIn(userAlias, authUrl, email);
  const error = landing.searchParams.get('emailError');
  assert.ok(
    !error || error === 'workspace_mailbox_already_exists',
    `Workspace Desk mailbox connect for ${email} failed: ${error}`
  );
  return email;
}

/**
 * Creates a personal Desk channel the way the app does: Google connect with the channel's
 * name, and the OAuth callback creates the channel and its mailbox source. Answers its id.
 */
async function createPersonalDeskChannelViaGoogle(
  userAlias: string,
  projectId: string,
  channelName: string,
  mailboxEmail: string
): Promise<string> {
  const init = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.post('/api/integrations/google/connect/init', {
      data: {
        name: channelName,
        description: `Personal Desk automation channel ${channelName}`,
        visibility: 'PRIVATE',
        projectId,
        platform: 'web',
      },
    })
  );
  await assertStatus(init, 'Personal Desk Google connect');
  const { authUrl } = (await init.json()) as { authUrl: string };

  const landing = await completeGoogleSignIn(userAlias, authUrl, mailboxEmail);
  const error = landing.searchParams.get('emailError');
  assert.ok(!error, `Personal Desk Google connect for ${mailboxEmail} failed: ${error}`);
  const channelId = /\/support\/([^/?#]+)/.exec(landing.pathname)?.[1];
  assert.ok(
    channelId,
    `Expected the Google connect to land on the new channel. Landed on ${landing}`
  );
  return channelId;
}

/** Disconnects an email Desk's mailbox through the app's own disconnect. */
export async function disconnectDeskMailbox(
  channelAlias: string,
  userAlias: string
): Promise<void> {
  const channelId = getStoredChannelId(channelAlias, userAlias);
  const response = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.post(`/api/integrations/desk/${channelId}/disconnect`)
  );
  await assertStatus(response, 'Desk mailbox disconnect');
}

/** Disconnects a Slack Desk's Slack channel through the app's own disconnect. */
export async function disconnectSlackDesk(channelAlias: string, userAlias: string): Promise<void> {
  const channelId = getStoredChannelId(channelAlias, userAlias);
  const slackChannelId = getSlackChannelId(channelAlias);
  const response = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.post(`/api/integrations/slack-desk/${channelId}/disconnect`, {
      data: { slackChannelId },
    })
  );
  await assertStatus(response, 'Slack Desk disconnect');
}

function buildDeskChannelTypeFields(
  kind: DeskChannelKind,
  mailboxEmail: string,
  slackChannelId: string
): Record<string, string> {
  if (kind === 'DL') return { type: 'EMAIL', deskType: 'DL', dlEmail: mailboxEmail };
  if (kind === 'personal') return { type: 'EMAIL', deskType: 'EMAIL' };
  return { type: 'SLACK', deskType: 'SLACK', slackChannelId };
}

/**
 * Creates a private Desk channel of `kind` and stores it for the user. No-op when the alias is
 * already stored. A personal channel is created by the Google connect flow with its own mailbox;
 * a DL channel receives mail through the workspace's shared mailbox, connected first; a Slack
 * channel needs the workspace's (test) Slack app credentials first.
 */
export async function createDeskChannelViaApi(
  kind: DeskChannelKind,
  channelAlias: string,
  userAlias: string,
  projectAlias: string
): Promise<void> {
  const user = getStoredUser(userAlias);
  const project = user.projects[projectAlias];
  assert.ok(project?.id, `Expected stored project "${projectAlias}" to have an id.`);

  if (user.channels[channelAlias]?.id) {
    return;
  }

  const channelName = buildUniqueDeskChannelName(channelAlias);
  const mailboxEmail = buildDeskMailboxEmail(channelName);
  const slackChannelId = `C${buildRandomSuffix().replace(/-/g, '').toUpperCase()}`;

  let channelId: string;
  if (kind === 'personal') {
    channelId = await createPersonalDeskChannelViaGoogle(
      userAlias,
      project.id,
      channelName,
      mailboxEmail
    );
    deskChannelInboxes.set(channelAlias, mailboxEmail);
  } else {
    if (kind === 'Slack') {
      await ensureDeskWorkspaceAdmin(userAlias);
      const workspaceResponse = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
        apiContext.post('/api/test/desk/slack-workspace', {
          data: { signingSecret: MOCK_SLACK_SIGNING_SECRET, botOauthToken: MOCK_SLACK_BOT_TOKEN },
        })
      );
      await assertStatus(workspaceResponse, 'Test Slack workspace setup');
    } else {
      deskChannelInboxes.set(channelAlias, await ensureWorkspaceMailbox(userAlias));
    }

    const response = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
      apiContext.post('/api/channels', {
        data: {
          scopeType: 'DEFAULT',
          name: channelName,
          description: `${kind} Desk automation channel ${channelName}`,
          visibility: 'PRIVATE',
          projectId: project.id,
          ...buildDeskChannelTypeFields(kind, mailboxEmail, slackChannelId),
        },
      })
    );
    await assertStatus(response, `${kind} Desk channel creation`, [200, 201]);

    const body = (await response.json()) as { id?: string; channelId?: string };
    const createdId = body.id ?? body.channelId;
    assert.ok(createdId, `Expected ${kind} Desk channel creation to return a channel id.`);
    channelId = createdId;
  }

  user.channels[channelAlias] = {
    id: channelId,
    name: channelName,
    url: `${config.dashboard.baseUrl}/${user.workspaceId}/support/${channelId}`,
    messages: {},
  };
  if (kind === 'Slack') {
    slackChannelIds.set(channelAlias, slackChannelId);
  } else {
    deskChannelDlEmails.set(channelAlias, mailboxEmail);
  }
}

export async function fetchDeskChannelConnectionStatus(
  channelAlias: string,
  userAlias: string
): Promise<ConnectedDeskSourceStatus> {
  const channelId = getStoredChannelId(channelAlias, userAlias);

  const response = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.get(`/api/channels/${channelId}/connected-email`)
  );
  await assertStatus(response, 'Desk channel connection status');

  return (await response.json()) as ConnectedDeskSourceStatus;
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

async function requestChannelTickets(userAlias: string, channelId: string): Promise<APIResponse> {
  return withDevAuthenticatedApiContext(userAlias, (apiContext) =>
    apiContext.get(`/api/test/desk/channel/${channelId}/tickets`)
  );
}

async function readChannelTickets(response: APIResponse): Promise<DeskChannelTicket[]> {
  const body = (await response.json()) as { tickets?: DeskChannelTicket[] };
  return body.tickets ?? [];
}

export async function fetchChannelTickets(
  userAlias: string,
  channelId: string,
  label: string
): Promise<DeskChannelTicket[]> {
  const response = await requestChannelTickets(userAlias, channelId);
  await assertStatus(response, label);
  return readChannelTickets(response);
}

// Composed mail is captured before its conversation exists, so the capture
// carries no conversationId; resolve it from the ticket the compose created.
export async function waitForComposedConversationId(
  userAlias: string,
  channelId: string,
  subject: string
): Promise<string> {
  return waitUntil(
    async () => {
      const response = await requestChannelTickets(userAlias, channelId);
      if (!response.ok()) return undefined;
      const ticket = (await readChannelTickets(response)).find(
        (candidate) => candidate.title === subject
      );
      return ticket?.conversationId || undefined;
    },
    DESK_UI_TIMEOUT_MS,
    () => `Composed Desk mail "${subject}" did not create a ticket in channel ${channelId}.`
  );
}

export async function fetchAndStoreDeskTicketDetails(
  mailAlias: string
): Promise<DeskTicketDetails> {
  const mail = assertFixture(mailAlias);
  const conversationId = assertConversationId(mail);

  const response = await withDevAuthenticatedApiContext(DEFAULT_DESK_API_USER_ALIAS, (apiContext) =>
    apiContext.get(`/api/test/desk/ticket/${conversationId}`)
  );
  await assertStatus(response, 'Mock Desk ticket details request');

  const details = (await response.json()) as DeskTicketDetails;
  if (details.ticket?.id) {
    mail.ticketId = details.ticket.id;
  }
  if (details.ticket?.xyneId) {
    mail.xyneId = details.ticket.xyneId;
  }
  return details;
}

// ---------------------------------------------------------------------------
// Sent mails + mock inboxes
// ---------------------------------------------------------------------------

/** The Gmail thread a Desk conversation's mails share: its first email's thread id. */
async function getConversationThreadId(conversationId: string): Promise<string> {
  const response = await withDevAuthenticatedApiContext(DEFAULT_DESK_API_USER_ALIAS, (apiContext) =>
    apiContext.get(`/api/test/desk/ticket/${conversationId}`)
  );
  await assertStatus(response, 'Mock Desk ticket details request');

  const details = (await response.json()) as DeskTicketDetails;
  const threadId = details.emails?.[0]?.externalThreadId;
  assert.ok(threadId, `Expected Desk conversation ${conversationId} to have a Gmail thread id.`);
  return threadId;
}

/** The mails the backend sent in a Desk conversation's thread, oldest first. */
export async function fetchSentMails(query: { conversationId: string }): Promise<SentMail[]> {
  const threadId = await getConversationThreadId(query.conversationId);
  const body = (await requestDeskMockServer(
    `/__mock/gmail/sent?threadId=${encodeURIComponent(threadId)}`,
    'GET'
  )) as { sentMails?: SentMail[] };
  return body.sentMails ?? [];
}

export async function getLatestSentMail(
  query: { conversationId: string },
  missingMessage: string
): Promise<SentMail> {
  const sentMails = await fetchSentMails(query);
  const latest = sentMails[sentMails.length - 1];
  assert.ok(latest, missingMessage);
  return latest;
}

/** Forgets the mails a Desk mailbox address sent, on the Desk mock server. */
export async function clearSentMailsFrom(mailboxEmail: string): Promise<void> {
  await requestDeskMockServer(
    `/__mock/gmail/sent?from=${encodeURIComponent(mailboxEmail)}`,
    'DELETE'
  );
}

// ---------------------------------------------------------------------------
// Incoming mail: delivered to a mailbox on the Desk mock server, read by the backend's poller
// ---------------------------------------------------------------------------

/** The mailbox that receives a Desk channel's mail on the Desk mock server. */
export function getChannelInbox(channelAlias: string): string {
  const inbox = deskChannelInboxes.get(channelAlias);
  assert.ok(inbox, `Expected Desk channel "${channelAlias}" to have a mailbox on the mock server.`);
  return inbox;
}

/** Puts mail in a mailbox's inbox on the Desk mock server, as Gmail would on arrival. */
export async function deliverMail(mailbox: string, messages: DeliveredMail[]): Promise<void> {
  await requestDeskMockServer('/__mock/gmail/deliver', 'POST', { mailbox, messages });
}

/** Adds already delivered messages to the mailbox's history again: a duplicate notification. */
export async function redeliverMail(mailbox: string, ids: string[]): Promise<void> {
  await requestDeskMockServer('/__mock/gmail/redeliver', 'POST', { mailbox, ids });
}

/** Makes the fake Gmail API fail every fetch of one message for one poll (the backend's retries). */
/** Makes the fake Gmail answer 500 for `times` fetches of a message (0 ends the failures). */
export async function failMessageFetch(
  mailbox: string,
  messageId: string,
  times: number
): Promise<void> {
  await requestDeskMockServer('/__mock/gmail/fail', 'POST', { mailbox, messageId, times });
}

export async function getMailboxStatus(mailbox: string): Promise<MockMailboxStatus> {
  return (await requestDeskMockServer(
    `/__mock/gmail/mailbox?email=${encodeURIComponent(mailbox)}`,
    'GET'
  )) as MockMailboxStatus;
}

/** How long the backend may take to read and ingest `count` new mails. */
export function ingestTimeoutMs(count: number): number {
  return DESK_INGEST_BASE_TIMEOUT_MS + count * DESK_INGEST_PER_MESSAGE_TIMEOUT_MS;
}

/**
 * Polls `check` until it answers a value, or fails with `describe()` after `timeoutMs`. A check
 * that throws (a dropped connection, e.g. through Docker's port forwarding on a headed host run)
 * counts as "not yet"; its last error is added to the failure.
 */
export async function waitUntil<T>(
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  describe: () => Promise<string> | string
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(DESK_INGEST_POLL_INTERVAL_MS);
  }
  const cause = lastError instanceof Error ? ` Last error: ${lastError.message}` : '';
  throw new Error(`${await describe()}${cause}`);
}

/**
 * Waits until the backend's poller has read a mailbox's history twice since `sinceReads`. Each poll
 * of a mailbox finishes before the next one starts, so after two reads everything the first one saw
 * has been ingested.
 */
export async function waitForTwoMailboxPolls(mailbox: string, sinceReads: number): Promise<void> {
  await waitUntil(
    async () =>
      (await getMailboxStatus(mailbox)).historyReads >= sinceReads + 2 ? true : undefined,
    ingestTimeoutMs(1),
    () => `The backend did not poll mailbox ${mailbox} twice after read ${sinceReads}.`
  );
}

/** The conversation the backend stored a delivered Gmail message in, once it has. */
export async function waitForIngestedConversation(
  userAlias: string,
  channelId: string,
  mail: Pick<MockDeskMailFixture, 'subject' | 'messageId'>
): Promise<string> {
  return waitUntil(
    async () => {
      const response = await requestChannelTickets(userAlias, channelId);
      if (!response.ok()) return undefined;
      const candidates = (await readChannelTickets(response)).filter(
        (ticket) => ticket.title === mail.subject && ticket.conversationId
      );
      for (const ticket of candidates) {
        const details = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
          apiContext.get(`/api/test/desk/ticket/${ticket.conversationId}`)
        );
        if (!details.ok()) continue;
        const { emails } = (await details.json()) as DeskTicketDetails;
        if (emails?.some((email) => email.externalMessageId === mail.messageId)) {
          return ticket.conversationId;
        }
      }
      return undefined;
    },
    ingestTimeoutMs(1),
    () =>
      `Gmail message ${mail.messageId} ("${mail.subject}") was not ingested into channel ${channelId}.`
  );
}

// ---------------------------------------------------------------------------
// Slack: the fake Slack's users, and events signed as Slack signs them
// ---------------------------------------------------------------------------

export function getSlackChannelId(channelAlias: string): string {
  const slackChannelId = slackChannelIds.get(channelAlias);
  assert.ok(slackChannelId, `Expected stored Slack channel id for "${channelAlias}".`);
  return slackChannelId;
}

/** A Slack user the fake Slack's users.info answers, so the backend can name a message's author. */
export async function addSlackUser(user: {
  id: string;
  name: string;
  email: string;
}): Promise<void> {
  await requestDeskMockServer('/__mock/slack/users', 'POST', user);
}

/**
 * Posts a Slack Events API message event to the backend's real Slack webhook, signed with the
 * workspace's test signing secret the way Slack signs it (v0 HMAC-SHA256 over the raw body).
 */
export async function postSlackMessageEvent(event: {
  slackChannelId: string;
  user: string;
  text: string;
  ts: string;
}): Promise<void> {
  const rawBody = JSON.stringify({
    type: 'event_callback',
    team_id: 'TMOCK',
    event_id: `Ev${event.ts.replace('.', '')}`,
    event_time: Math.floor(Date.now() / 1000),
    event: {
      type: 'message',
      channel: event.slackChannelId,
      user: event.user,
      text: event.text,
      ts: event.ts,
      event_ts: event.ts,
      channel_type: 'channel',
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', MOCK_SLACK_SIGNING_SECRET)
    .update(`v0:${timestamp}:${rawBody}`)
    .digest('hex');
  const response = await fetch(
    `${config.backend.baseUrl}/api/external-source-sync/slack-desk/ingest`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Slack-Request-Timestamp': timestamp,
        'X-Slack-Signature': `v0=${signature}`,
      },
      body: rawBody,
    }
  );
  const text = await response.text();
  assert.ok(
    response.ok,
    `Slack event for ${event.slackChannelId} answered ${response.status}: ${text}`
  );
}

// ---------------------------------------------------------------------------
// Mock distribution lists (on the Desk mock server)
// ---------------------------------------------------------------------------

export async function resetMockDls(): Promise<void> {
  await requestDeskMockServer('/__mock/dl/reset', 'POST');
}

export async function createMockDl(email: string): Promise<void> {
  await requestDeskMockServer('/__mock/dl', 'POST', { email });
}

export async function addMockDlMember(dlEmail: string, memberEmail: string): Promise<void> {
  await requestDeskMockServer('/__mock/dl/members', 'POST', { dlEmail, memberEmail });
}

export async function removeMockDlMember(dlEmail: string, memberEmail: string): Promise<void> {
  const query = new URLSearchParams({ dlEmail, memberEmail });
  await requestDeskMockServer(`/__mock/dl/members?${query}`, 'DELETE');
}

export async function sendToMockDl(
  dlEmail: string,
  mail: { from: string; subject: string; body: string }
): Promise<void> {
  await requestDeskMockServer('/__mock/dl/send', 'POST', { dlEmail, ...mail });
}

export async function fetchMockInbox(memberEmail: string): Promise<MockDlMail[]> {
  const body = (await requestDeskMockServer(
    `/__mock/dl/inbox?email=${encodeURIComponent(memberEmail)}`,
    'GET'
  )) as { inbox?: MockDlMail[] };
  return body.inbox ?? [];
}
