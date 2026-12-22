import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import {
  deliverMail,
  failMessageFetch,
  fetchChannelTickets,
  getChannelInbox,
  getMailboxStatus,
  getStoredChannelId,
  ingestTimeoutMs,
  redeliverMail,
  waitForTwoMailboxPolls,
  waitUntil,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-api';
import { buildPubSubBatch } from '@/tests/03_e2e/11_xyne-desk/xyne-desk-mock-mail';
import {
  type DeliveredMail,
  deskChannelDlEmails,
  mockDeskMails,
  mockPubSubBatches,
  mockPubSubMessages,
  type PubSubBatch,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-state';
import {
  assertValidChannelAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

// Enough failures that Gmail stays broken for the message until the redelivery step ends them.
const FAILING_UNTIL_REDELIVERED = 1000;
// The backend's Gmail client tries a fetch this many times in one poll (GMAIL_MAX_ATTEMPTS).
const GMAIL_FETCH_ATTEMPTS_PER_POLL = 4;

// The batch steps deliver many mails to a desk's mailbox on the fake Gmail (Desk mock server).
// The backend's Gmail poller reads them through history.list and messages.get, as Gmail
// notifications would announce them, and ingests each into its own ticket.

function getPubSubBatch(batchAlias: string): PubSubBatch {
  const batch = mockPubSubBatches.get(batchAlias);
  assert.ok(batch, `Expected Pub/Sub batch "${batchAlias}" to be generated.`);
  return batch;
}

function getBatchMails(batchAlias: string, channelAlias: string): DeliveredMail[] {
  const messages = mockPubSubMessages.get(batchAlias);
  assert.ok(messages, `Expected Pub/Sub messages for batch "${batchAlias}".`);
  const address = deskChannelDlEmails.get(channelAlias);
  assert.ok(address, `Expected Desk channel "${channelAlias}" to have a mailbox address.`);
  return messages.map((message) => ({
    id: String(message.messageId),
    threadId: String(message.threadId),
    from: String(message.from),
    to: [address],
    subject: String(message.subject),
    body: String(message.body),
  }));
}

/** The channel's tickets from the batch: how many, and how many distinct titles. */
async function countBatchTickets(
  batchAlias: string,
  channelAlias: string,
  userAlias: string
): Promise<{ total: number; distinct: number; titles: Set<string> }> {
  const channelId = getStoredChannelId(channelAlias, userAlias);
  const tickets = await fetchChannelTickets(userAlias, channelId, 'Desk batch ticket listing');
  const batchTitles = new Set(
    (mockPubSubMessages.get(batchAlias) ?? []).map((message) => String(message.subject))
  );
  const titles = tickets
    .map((ticket) => String(ticket.title))
    .filter((title) => batchTitles.has(title));
  return { total: titles.length, distinct: new Set(titles).size, titles: new Set(titles) };
}

/** Asserts the channel holds exactly `expected` tickets from the batch, each title once. */
async function assertBatchTicketCount(
  batchAlias: string,
  channelAlias: string,
  userAlias: string,
  expected: number
): Promise<void> {
  const { total, distinct } = await countBatchTickets(batchAlias, channelAlias, userAlias);
  assert.equal(
    total,
    expected,
    `Expected ${expected} tickets from batch "${batchAlias}" in channel "${channelAlias}".`
  );
  assert.equal(
    distinct,
    expected,
    `Expected no duplicate tickets from batch "${batchAlias}" in channel "${channelAlias}".`
  );
}

/** Waits until the channel holds `expected` tickets from the batch, then asserts none is doubled. */
async function waitForBatchTicketCount(
  batchAlias: string,
  channelAlias: string,
  userAlias: string,
  expected: number
): Promise<void> {
  let last = 0;
  await waitUntil(
    async () => {
      last = (await countBatchTickets(batchAlias, channelAlias, userAlias)).total;
      return last >= expected ? true : undefined;
    },
    ingestTimeoutMs(expected),
    () =>
      `Expected ${expected} tickets from batch "${batchAlias}" in channel "${channelAlias}"; found ${last}.`
  );
  await assertBatchTicketCount(batchAlias, channelAlias, userAlias, expected);
}

export default class XyneDeskPubSubSteps {
  // ---------------------------------------------------------------------------
  // SETUP
  // ---------------------------------------------------------------------------

  @Step('generating <count> deterministic Pub/Sub Gmail messages as batch <batchAlias>')
  public async generateDeterministicPubSubBatch(count: string, batchAlias: string): Promise<void> {
    const total = Number.parseInt(count, 10);
    assert.ok(Number.isInteger(total) && total > 0 && total <= 1000, 'Batch size must be 1-1000.');
    const { batch, messages, mail } = buildPubSubBatch(total, batchAlias);
    mockPubSubBatches.set(batchAlias, batch);
    mockDeskMails.set(batchAlias, mail);
    mockPubSubMessages.set(batchAlias, messages);
  }

  // ---------------------------------------------------------------------------
  // ACTION
  // ---------------------------------------------------------------------------

  @Step(
    'publishing deterministic Pub/Sub batch <batchAlias> to Desk channel <channelAlias> for user <userAlias>'
  )
  public async publishDeterministicPubSubBatch(
    batchAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const batch = getPubSubBatch(batchAlias);
    await deliverMail(getChannelInbox(channelAlias), getBatchMails(batchAlias, channelAlias));
    await waitForBatchTicketCount(batchAlias, channelAlias, userAlias, batch.messageIds.length);
  }

  @Step(
    'republishing deterministic Pub/Sub batch <batchAlias> to Desk channel <channelAlias> for user <userAlias>'
  )
  public async republishDeterministicPubSubBatch(
    batchAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const batch = getPubSubBatch(batchAlias);
    const inbox = getChannelInbox(channelAlias);
    const { historyReads } = await getMailboxStatus(inbox);

    // The same messages announced again: the backend must recognise them and add nothing.
    await redeliverMail(inbox, batch.messageIds);
    await waitForTwoMailboxPolls(inbox, historyReads);
    await assertBatchTicketCount(batchAlias, channelAlias, userAlias, batch.messageIds.length);
  }

  @Step(
    'publishing deterministic Pub/Sub batch <batchAlias> to Desk channel <channelAlias> for user <userAlias> failing at message <failIndex>'
  )
  public async publishDeterministicPubSubBatchWithFailure(
    batchAlias: string,
    channelAlias: string,
    userAlias: string,
    failIndex: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const batch = getPubSubBatch(batchAlias);
    const index = Number.parseInt(failIndex, 10);
    assert.ok(
      Number.isInteger(index) && index > 0 && index < batch.messageIds.length,
      `Fail index must be inside the batch so some messages land beside the failure.`
    );
    const inbox = getChannelInbox(channelAlias);
    const failedMessageId = batch.messageIds[index];
    const failedSubject = String(mockPubSubMessages.get(batchAlias)?.[index]?.subject);

    // Gmail keeps failing one message until the redelivery step: the backend retries it on every
    // poll (after a back-off) and the rest of the batch still lands.
    await failMessageFetch(inbox, failedMessageId, FAILING_UNTIL_REDELIVERED);
    await deliverMail(inbox, getBatchMails(batchAlias, channelAlias));
    await waitUntil(
      async () =>
        (await getMailboxStatus(inbox)).failures[failedMessageId] <=
        FAILING_UNTIL_REDELIVERED - GMAIL_FETCH_ATTEMPTS_PER_POLL
          ? true
          : undefined,
      ingestTimeoutMs(batch.messageIds.length),
      () => `The backend never fetched message ${failedMessageId} from mailbox ${inbox}.`
    );
    await waitForBatchTicketCount(batchAlias, channelAlias, userAlias, batch.messageIds.length - 1);
    const { titles } = await countBatchTickets(batchAlias, channelAlias, userAlias);
    assert.ok(
      !titles.has(failedSubject),
      `Expected message ${index} to be missing until the backend retries it.`
    );
    batch.failedAtIndex = index;
  }

  @Step(
    'redelivering failed Pub/Sub batch <batchAlias> to Desk channel <channelAlias> for user <userAlias>'
  )
  public async redeliverFailedPubSubBatch(
    batchAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const batch = getPubSubBatch(batchAlias);
    assert.ok(
      batch.failedAtIndex !== undefined,
      `Expected Pub/Sub batch "${batchAlias}" to have failed before redelivery.`
    );
    // Gmail recovers. The poller held its cursor on the failure, so a later poll fetches the
    // message again.
    await failMessageFetch(getChannelInbox(channelAlias), batch.messageIds[batch.failedAtIndex], 0);
    await waitForBatchTicketCount(batchAlias, channelAlias, userAlias, batch.messageIds.length);
  }

  // ---------------------------------------------------------------------------
  // ASSERTION
  // ---------------------------------------------------------------------------

  @Step(
    'verifying Desk channel <channelAlias> has no tickets from Pub/Sub batch <batchAlias> for user <userAlias>'
  )
  public async verifyChannelHasNoPubSubBatchTickets(
    channelAlias: string,
    batchAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    await assertBatchTicketCount(batchAlias, channelAlias, userAlias, 0);
  }
}
