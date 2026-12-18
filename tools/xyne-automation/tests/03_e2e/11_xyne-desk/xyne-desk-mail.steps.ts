import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import { config } from '@/config';
import { getStoredUser } from '@/fixtures/fixture-helpers';
import {
  addSlackUser,
  assertFixture,
  deliverMail,
  fetchAndStoreDeskTicketDetails,
  fetchChannelTickets,
  getChannelInbox,
  getSlackChannelId,
  getStoredChannelId,
  postSlackMessageEvent,
  runSyncMutation,
  waitForIngestedConversation,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-api';
import { escapeRegExp } from '@/tests/03_e2e/11_xyne-desk/xyne-desk-browser';
import {
  buildAutoMergeMailPair,
  buildIncomingMail,
  buildReplyAllMailWithAttachment,
  buildSlackMessage,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-mock-mail';
import {
  DEFAULT_DESK_API_USER_ALIAS,
  deskChannelDlEmails,
  mockDeskMails,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-state';
import {
  assertValidChannelAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

/** A Slack message ts (seconds.micros) for a message posted now. */
function slackTsNow(): string {
  const micros = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  return `${Math.floor(micros / 1e6)}.${String(micros % 1e6).padStart(6, '0')}`;
}

export default class XyneDeskMailSteps {
  // ---------------------------------------------------------------------------
  // SETUP
  // ---------------------------------------------------------------------------

  @Step('generating mock incoming Desk email <mailAlias>')
  public async generateMockIncomingEmail(mailAlias: string): Promise<void> {
    mockDeskMails.set(mailAlias, buildIncomingMail(mailAlias));
  }

  @Step(
    'generating mock Desk email pair <firstMailAlias> and <secondMailAlias> with the same subject and domain'
  )
  public async generateMockDeskEmailPair(
    firstMailAlias: string,
    secondMailAlias: string
  ): Promise<void> {
    for (const mail of buildAutoMergeMailPair(firstMailAlias, secondMailAlias)) {
      mockDeskMails.set(mail.alias, mail);
    }
  }

  @Step('generating mock incoming Desk email <mailAlias> with reply-all recipients and attachment')
  public async generateMockIncomingEmailWithReplyAllAndAttachment(
    mailAlias: string
  ): Promise<void> {
    mockDeskMails.set(mailAlias, buildReplyAllMailWithAttachment(mailAlias));
  }

  @Step('generating mock Slack Desk message <mailAlias>')
  public async generateMockSlackDeskMessage(mailAlias: string): Promise<void> {
    mockDeskMails.set(mailAlias, buildSlackMessage(mailAlias));
  }

  // ---------------------------------------------------------------------------
  // ACTION
  // ---------------------------------------------------------------------------

  @Step(
    'injecting mock incoming Desk email <mailAlias> into channel <channelAlias> for user <userAlias>'
  )
  public async injectMockIncomingEmail(
    mailAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const mail = assertFixture(mailAlias);
    const channelId = getStoredChannelId(channelAlias, userAlias);
    const dlEmail = deskChannelDlEmails.get(channelAlias) || config.desk.mockDlEmail;
    mail.to = dlEmail;
    mail.channelAlias = channelAlias;

    // The mail arrives in the desk's mailbox on the fake Gmail; the backend's poller reads
    // it from there and ingests it like any other Gmail message.
    await deliverMail(getChannelInbox(channelAlias), [
      {
        id: mail.messageId,
        threadId: mail.threadId,
        from: mail.from,
        to: [dlEmail],
        cc: mail.cc ?? [],
        replyTo: mail.replyTo ?? [],
        subject: mail.subject,
        body: mail.body,
        attachments: mail.attachments ?? [],
      },
    ]);
    mail.conversationId = await waitForIngestedConversation(userAlias, channelId, mail);
    await fetchAndStoreDeskTicketDetails(mailAlias);
  }

  @Step(
    'injecting mock Slack Desk message <mailAlias> into channel <channelAlias> for user <userAlias>'
  )
  public async injectMockSlackDeskMessage(
    mailAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const mail = assertFixture(mailAlias);
    const channelId = getStoredChannelId(channelAlias, userAlias);
    const slackChannelId = getSlackChannelId(channelAlias);
    const slackUser = mail.slackUser;
    assert.ok(slackUser, `Expected "${mailAlias}" to be a Slack message fixture.`);
    // A top-level Slack message: its ts is both the message and the thread id.
    const ts = slackTsNow();
    mail.messageId = ts;
    mail.threadId = ts;
    mail.to = slackChannelId;
    mail.channelAlias = channelAlias;
    // Slack has no subject: the Slack Desk takes the first line as the subject and keeps the
    // whole text as the body.
    const text = `${mail.subject}\n${mail.body}`;
    mail.body = text;

    // Slack posts the message event to the backend's Slack webhook; the backend names the
    // author with the fake Slack's users.info.
    await addSlackUser(slackUser);
    await postSlackMessageEvent({
      slackChannelId,
      user: slackUser.id,
      text,
      ts,
    });
    mail.conversationId = await waitForIngestedConversation(userAlias, channelId, mail);
    await fetchAndStoreDeskTicketDetails(mailAlias);
  }

  @Step(
    'updating mock Desk ticket for email <mailAlias> priority to <priority> and status to <status>'
  )
  public async updateMockDeskTicket(
    mailAlias: string,
    priority: string,
    status: string
  ): Promise<void> {
    const mail = assertFixture(mailAlias);
    assert.ok(mail.ticketId, `Expected "${mailAlias}" to have a stored ticket id.`);

    // The ticket page's priority and status pickers' own write.
    await runSyncMutation(DEFAULT_DESK_API_USER_ALIAS, 'ticket.update', {
      id: mail.ticketId,
      priority: priority.toUpperCase(),
      statusV2: status.toUpperCase(),
      updatedAt: Date.now(),
    });
  }

  // ---------------------------------------------------------------------------
  // ASSERTION
  // ---------------------------------------------------------------------------

  @Step('verifying mock Desk email <mailAlias> was ingested')
  public async verifyMockEmailWasIngested(mailAlias: string): Promise<void> {
    const mail = assertFixture(mailAlias);
    const details = await fetchAndStoreDeskTicketDetails(mailAlias);
    assert.ok(details.ticket?.id, `Expected mock Desk email "${mailAlias}" to create a ticket.`);
    assert.equal(details.emails?.[0]?.subject, mail.subject);
    assert.equal(details.emails?.[0]?.from, mail.from);
    if (mail.composedText) {
      const visibleText = String(details.emails?.[0]?.body ?? '').replace(/<[^>]*>/g, ' ');
      assert.ok(
        visibleText.includes(mail.composedText),
        `Expected composed mail body to contain "${mail.composedText}". Actual: ${visibleText}`
      );
    } else {
      assert.equal(details.emails?.[0]?.body, mail.body);
    }
    if (mail.channelAlias) {
      const channel = getStoredUser(DEFAULT_DESK_API_USER_ALIAS).channels[mail.channelAlias];
      assert.equal(details.ticket?.channelId, channel?.id);
    }
  }

  @Step(
    'verifying Desk channel <channelAlias> contains only email <mailAlias> for user <userAlias>'
  )
  public async verifyDeskChannelContainsOnlyEmail(
    channelAlias: string,
    mailAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const mail = assertFixture(mailAlias);
    const channelId = getStoredChannelId(channelAlias, userAlias);

    const tickets = await fetchChannelTickets(userAlias, channelId, 'Desk channel ticket listing');
    const actualTitles = tickets.map((ticket) => ticket.title);
    assert.deepEqual(
      actualTitles,
      [mail.subject],
      `Expected channel "${channelAlias}" to contain only email "${mailAlias}" ("${mail.subject}"). Actual ticket titles: ${JSON.stringify(actualTitles)}`
    );
  }

  @Step(
    'verifying mock Desk ticket for email <mailAlias> has expected subject body sender and attachment'
  )
  public async verifyMockDeskTicketDetails(mailAlias: string): Promise<void> {
    const mail = assertFixture(mailAlias);
    const details = await fetchAndStoreDeskTicketDetails(mailAlias);
    const ticket = details.ticket;
    const firstEmail = details.emails?.[0];

    assert.equal(ticket?.title, mail.subject);
    assert.match(String(ticket?.description ?? ''), new RegExp(escapeRegExp(mail.body)));
    assert.equal(firstEmail?.subject, mail.subject);
    assert.equal(firstEmail?.body, mail.body);
    assert.equal(firstEmail?.from, mail.from);
    assert.deepEqual(firstEmail?.cc ?? [], mail.cc ?? []);
    assert.deepEqual(firstEmail?.replyTo ?? [], mail.replyTo ?? []);

    const expectedAttachments = mail.attachments ?? [];
    assert.equal(
      details.attachments?.length ?? 0,
      expectedAttachments.length,
      `Expected ${expectedAttachments.length} attachment(s) for "${mailAlias}".`
    );
    for (const attachment of expectedAttachments) {
      assert.ok(
        details.attachments?.some(
          (candidate) =>
            candidate.originalFilename === attachment.filename &&
            candidate.mimetype === attachment.mimetype &&
            candidate.size === attachment.size
        ),
        `Expected attachment "${attachment.filename}" to be stored.`
      );
    }
  }

  @Step(
    'verifying Desk data shows mock email <mailAlias> in channel <channelAlias> for user <userAlias>'
  )
  public async verifyDeskDataShowsMockEmail(
    mailAlias: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const mail = assertFixture(mailAlias);
    const channelId = getStoredChannelId(channelAlias, userAlias);

    const details = await fetchAndStoreDeskTicketDetails(mailAlias);
    assert.equal(details.ticket?.channelId, channelId);
    assert.equal(details.ticket?.title, mail.subject);
    assert.equal(details.emails?.[0]?.body, mail.body);
  }

  @Step(
    'verifying mock Desk ticket for email <mailAlias> priority is <priority> and status is <status>'
  )
  public async verifyMockDeskTicketUpdate(
    mailAlias: string,
    priority: string,
    status: string
  ): Promise<void> {
    const details = await fetchAndStoreDeskTicketDetails(mailAlias);
    assert.equal(details.ticket?.priority, priority);
    assert.equal(details.ticket?.statusV2, status);
  }

  @Step('verifying mock Desk emails <firstMailAlias> and <secondMailAlias> share one conversation')
  public async verifyMockDeskEmailsShareConversation(
    firstMailAlias: string,
    secondMailAlias: string
  ): Promise<void> {
    const first = assertFixture(firstMailAlias);
    const second = assertFixture(secondMailAlias);
    assert.ok(
      first.conversationId && second.conversationId,
      'Expected both emails to be ingested.'
    );
    assert.equal(second.conversationId, first.conversationId);
  }

  @Step(
    'verifying mock Desk emails <firstMailAlias> and <secondMailAlias> have separate conversations'
  )
  public async verifyMockDeskEmailsHaveSeparateConversations(
    firstMailAlias: string,
    secondMailAlias: string
  ): Promise<void> {
    const first = assertFixture(firstMailAlias);
    const second = assertFixture(secondMailAlias);
    assert.ok(
      first.conversationId && second.conversationId,
      'Expected both emails to be ingested.'
    );
    assert.notEqual(second.conversationId, first.conversationId);
  }
}
