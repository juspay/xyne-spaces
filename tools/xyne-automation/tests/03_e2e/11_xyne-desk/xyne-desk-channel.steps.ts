import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import { getStoredUser } from '@/fixtures/fixture-helpers';
import {
  assertStatus,
  clearSentMailsFrom,
  createDeskChannelViaApi,
  disconnectDeskMailbox,
  disconnectMockSlackDeskSource,
  ensureWorkspaceMailbox,
  fetchDeskChannelConnectionStatus,
  getStoredChannelId,
  requestWorkspaceMailboxConnect,
  withDevAuthenticatedApiContext,
} from '@/tests/03_e2e/11_xyne-desk/xyne-desk-api';
import { reconnectDeskMailboxInBrowser } from '@/tests/03_e2e/11_xyne-desk/xyne-desk-browser';
import { deskChannelDlEmails } from '@/tests/03_e2e/11_xyne-desk/xyne-desk-state';
import {
  assertValidChannelAlias,
  assertValidProjectAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

export default class XyneDeskChannelSteps {
  // ---------------------------------------------------------------------------
  // SETUP
  // ---------------------------------------------------------------------------

  @Step('configuring mock Desk shared mailbox for user <userAlias>')
  public async configureMockSharedMailbox(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    getStoredUser(userAlias);
    await ensureWorkspaceMailbox(userAlias);
  }

  @Step(
    'creating mock DL Desk channel <channelAlias> for user <userAlias> in project <projectAlias>'
  )
  public async createMockDlDeskChannel(
    channelAlias: string,
    userAlias: string,
    projectAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    assertValidProjectAlias(projectAlias);
    await createDeskChannelViaApi('DL', channelAlias, userAlias, projectAlias);
  }

  @Step(
    'Creating personal Desk channel <channelAlias> for user <userAlias> in project <projectAlias>'
  )
  public async createPersonalDeskChannel(
    channelAlias: string,
    userAlias: string,
    projectAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    assertValidProjectAlias(projectAlias);
    await createDeskChannelViaApi('personal', channelAlias, userAlias, projectAlias);
  }

  @Step('Creating Slack Desk channel <channelAlias> for user <userAlias> in project <projectAlias>')
  public async createSlackDeskChannel(
    channelAlias: string,
    userAlias: string,
    projectAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    assertValidProjectAlias(projectAlias);
    await createDeskChannelViaApi('Slack', channelAlias, userAlias, projectAlias);
  }

  @Step('clearing mock Desk sent mails for channel <channelAlias> user <userAlias>')
  public async clearMockDeskSentMails(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const mailboxEmail = deskChannelDlEmails.get(channelAlias);
    assert.ok(mailboxEmail, `Expected Desk channel "${channelAlias}" to have a mailbox address.`);
    await clearSentMailsFrom(mailboxEmail);
  }

  @Step('setting Desk auto-merge <enabled> for channel <channelAlias> user <userAlias>')
  public async setDeskAutoMerge(
    enabled: string,
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    assert.ok(enabled === 'on' || enabled === 'off', 'Auto-merge must be "on" or "off".');
    const channelId = getStoredChannelId(channelAlias, userAlias);

    const response = await withDevAuthenticatedApiContext(userAlias, (apiContext) =>
      apiContext.patch(`/api/test/desk/channel/${channelId}/auto-merge`, {
        data: { enabled: enabled === 'on' },
      })
    );
    await assertStatus(response, 'Desk auto-merge preference update');
  }

  // ---------------------------------------------------------------------------
  // ACTION
  // ---------------------------------------------------------------------------

  @Step('disconnecting Desk mailbox for channel <channelAlias> user <userAlias>')
  public async disconnectDeskMailbox(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    await disconnectDeskMailbox(channelAlias, userAlias);
  }

  @Step('reconnecting mock Desk mailbox for channel <channelAlias> user <userAlias>')
  public async reconnectMockDeskMailbox(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    await reconnectDeskMailboxInBrowser(channelAlias, userAlias);
  }

  @Step('disconnecting Slack Desk channel <channelAlias> for user <userAlias>')
  public async disconnectSlackDeskChannel(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    await disconnectMockSlackDeskSource(channelAlias, userAlias);
  }

  // ---------------------------------------------------------------------------
  // ASSERTION
  // ---------------------------------------------------------------------------

  @Step('verifying user <userAlias> cannot configure mock Desk shared mailbox')
  public async verifyUserCannotConfigureMockSharedMailbox(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    getStoredUser(userAlias);

    const response = await requestWorkspaceMailboxConnect(userAlias);
    const responseBody = await response.text();

    assert.equal(
      response.status(),
      403,
      `Expected user "${userAlias}" to be blocked from connecting the Desk shared mailbox. Body: ${responseBody}`
    );
  }

  @Step('verifying Desk channel <channelAlias> is connected for user <userAlias>')
  public async verifyDeskChannelConnected(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const status = await fetchDeskChannelConnectionStatus(channelAlias, userAlias);

    assert.equal(
      status.hasSource,
      true,
      `Expected Desk channel "${channelAlias}" to have a source.`
    );
    assert.equal(
      status.isConnected,
      true,
      `Expected Desk channel "${channelAlias}" to be connected.`
    );
  }

  @Step('verifying Desk channel <channelAlias> is disconnected for user <userAlias>')
  public async verifyDeskChannelDisconnected(
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const status = await fetchDeskChannelConnectionStatus(channelAlias, userAlias);

    assert.equal(status.hasSource, true, `Expected Desk channel "${channelAlias}" to keep source.`);
    assert.equal(
      status.isConnected,
      false,
      `Expected Desk channel "${channelAlias}" to be disconnected.`
    );
  }
}
