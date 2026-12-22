import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import { buildRandomSuffix } from '@/fixtures/fixture-helpers';
import {
  addMockDlMember,
  buildDeskMailboxEmail,
  createMockDl,
  fetchMockInbox,
  getMockDlEmail,
  removeMockDlMember,
  resetMockDls,
  sendToMockDl,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-api';
import { mockDlEmails } from '@/tests/03_e2e/11_xyne-desk/xyne-desk-state';

// The mock distribution lists live on the Desk mock server: a provider-side DL fan-out
// (create, membership, send, member inboxes). The backend is not involved.
export default class XyneDeskMockDlSteps {
  // ---------------------------------------------------------------------------
  // SETUP
  // ---------------------------------------------------------------------------

  @Step('resetting mock DL provider state')
  public async resetMockDlProviderState(): Promise<void> {
    mockDlEmails.clear();
    await resetMockDls();
  }

  @Step('creating mock DL <dlAlias>')
  public async createMockDl(dlAlias: string): Promise<void> {
    const email = buildDeskMailboxEmail(`${dlAlias}.${buildRandomSuffix()}`);
    mockDlEmails.set(dlAlias, email);
    await createMockDl(email);
  }

  // ---------------------------------------------------------------------------
  // ACTION
  // ---------------------------------------------------------------------------

  @Step('adding member <memberEmail> to mock DL <dlAlias>')
  public async addMemberToMockDl(memberEmail: string, dlAlias: string): Promise<void> {
    await addMockDlMember(getMockDlEmail(dlAlias), memberEmail);
  }

  @Step('removing member <memberEmail> from mock DL <dlAlias>')
  public async removeMemberFromMockDl(memberEmail: string, dlAlias: string): Promise<void> {
    await removeMockDlMember(getMockDlEmail(dlAlias), memberEmail);
  }

  @Step('sending mock provider mail <mailAlias> to mock DL <dlAlias>')
  public async sendMockProviderMailToDl(mailAlias: string, dlAlias: string): Promise<void> {
    const suffix = buildRandomSuffix();
    await sendToMockDl(getMockDlEmail(dlAlias), {
      from: `sender.${suffix}@example.test`,
      subject: `Mock DL delivery ${mailAlias} ${suffix}`,
      body: `Mock provider DL delivery body for ${mailAlias}.`,
    });
  }

  // ---------------------------------------------------------------------------
  // ASSERTION
  // ---------------------------------------------------------------------------

  @Step('verifying mock inbox <memberEmail> total mail count is <expectedCount>')
  public async verifyMockInboxTotalCount(
    memberEmail: string,
    expectedCount: string
  ): Promise<void> {
    const inbox = await fetchMockInbox(memberEmail);

    assert.equal(
      inbox.length,
      Number.parseInt(expectedCount, 10),
      `Expected "${memberEmail}" mock inbox to contain ${expectedCount} mail(s).`
    );
  }

  @Step('verifying mock inbox <memberEmail> has <expectedCount> mails from mock DL <dlAlias>')
  public async verifyMockInboxCountFromDl(
    memberEmail: string,
    expectedCount: string,
    dlAlias: string
  ): Promise<void> {
    const dlEmail = getMockDlEmail(dlAlias);
    const inbox = await fetchMockInbox(memberEmail);
    const mailsFromDl = inbox.filter((mail) => mail.dlEmail === dlEmail);

    assert.equal(
      mailsFromDl.length,
      Number.parseInt(expectedCount, 10),
      `Expected "${memberEmail}" mock inbox to contain ${expectedCount} mail(s) from "${dlEmail}".`
    );
  }
}
