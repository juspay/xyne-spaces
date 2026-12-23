import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import { config } from '@/config';
import { buildRandomSuffix, getStoredUser } from '@/fixtures/fixture-helpers';
import { testContext } from '@/tests/shared/runtime/test-context';
import {
  assertValidCallAlias,
  assertValidChannelAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

const SCHEDULED_CALL_LENGTH_MS = 30 * 60 * 1000;

function memberIds(memberAliases: string): string[] {
  return memberAliases
    .split(',')
    .map((alias) => alias.trim())
    .filter(Boolean)
    .map((alias) => {
      assertValidUserAlias(alias);
      const member = getStoredUser(alias);
      assert.ok(member.id, `Log in "${alias}" before inviting them to a call.`);
      return member.id;
    });
}

// The request the schedule-call form sends (POST /api/calls/schedule), sent as the active
// browser's user. It writes the SCHEDULED call, its participants and the pill in the call's
// conversation without touching LiveKit, so scenarios that need a scheduled call do not depend
// on the form. With no channel the call is a group call: the backend backs it with a GROUP_DM.
async function scheduleCallViaApi(
  callAlias: string,
  userAlias: string,
  channelAlias: string | undefined,
  memberAliases: string,
  minutes: string,
  ringing: boolean
): Promise<void> {
  const startsInMinutes = Number.parseInt(minutes, 10);
  assert.ok(
    startsInMinutes > 0 && startsInMinutes <= 24 * 60,
    `Minutes until the call starts must be 1 to 1440. Got: ${minutes}`
  );
  const user = getStoredUser(userAlias);
  const channel = channelAlias ? user.channels[channelAlias] : undefined;
  assert.ok(
    !channelAlias || channel?.id,
    `Expected stored channel "${channelAlias}" with an id for "${userAlias}".`
  );

  const title = `Scheduled call ${buildRandomSuffix()}`;
  const startsAt = Date.now() + startsInMinutes * 60 * 1000;
  const response = await testContext.activePage.request.post(
    `${config.dashboard.baseUrl}/api/calls/schedule`,
    {
      data: {
        title,
        startsAt,
        endsAt: startsAt + SCHEDULED_CALL_LENGTH_MS,
        ...(channel?.id && { channelId: channel.id }),
        targetUserIds: memberIds(memberAliases),
        ...(!ringing && { ringNotification: 'DISABLED' }),
      },
      timeout: 60000,
    }
  );
  assert.equal(
    response.ok(),
    true,
    `Expected scheduling the call to succeed, got ${response.status()}: ${await response.text()}`
  );
  const body = (await response.json()) as {
    callId?: string;
    externalId?: string;
    channelId?: string;
  };
  assert.ok(
    body.callId && body.externalId && body.channelId,
    `Expected the schedule response to contain callId, externalId and channelId, got ${JSON.stringify(body)}.`
  );
  user.calls = {
    ...user.calls,
    [callAlias]: {
      alias: callAlias,
      id: body.callId,
      externalId: body.externalId,
      title,
      channelId: body.channelId,
      conversationUrl: `${config.dashboard.baseUrl}/${user.workspaceId}/chat/dir/${body.channelId}`,
      startsAt,
    },
  };
}

export default class CallsSteps {
  // ===========================================
  // SETUP
  // ===========================================

  @Step(
    'creating scheduled call <callAlias> via API for user <userAlias> in channel <channelAlias> with invitees <memberAliases> starting in <minutes> minutes'
  )
  public async createScheduledCall(
    callAlias: string,
    userAlias: string,
    channelAlias: string,
    memberAliases: string,
    minutes: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    await scheduleCallViaApi(callAlias, userAlias, channelAlias, memberAliases, minutes, true);
  }

  @Step(
    'creating scheduled call <callAlias> via API for user <userAlias> in channel <channelAlias> with invitees <memberAliases> starting in <minutes> minutes without ringing'
  )
  public async createScheduledCallWithoutRinging(
    callAlias: string,
    userAlias: string,
    channelAlias: string,
    memberAliases: string,
    minutes: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    await scheduleCallViaApi(callAlias, userAlias, channelAlias, memberAliases, minutes, false);
  }

  @Step(
    'creating scheduled group call <callAlias> via API for user <userAlias> with invitees <memberAliases> starting in <minutes> minutes'
  )
  public async createScheduledGroupCall(
    callAlias: string,
    userAlias: string,
    memberAliases: string,
    minutes: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    await scheduleCallViaApi(callAlias, userAlias, undefined, memberAliases, minutes, true);
  }

  @Step(
    'creating scheduled group call <callAlias> via API for user <userAlias> with invitees <memberAliases> starting in <minutes> minutes without ringing'
  )
  public async createScheduledGroupCallWithoutRinging(
    callAlias: string,
    userAlias: string,
    memberAliases: string,
    minutes: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    await scheduleCallViaApi(callAlias, userAlias, undefined, memberAliases, minutes, false);
  }

  // ===========================================
  // ACTION
  // ===========================================

  // A scheduled call only rings once its start time has passed, so a scenario that checks
  // ringing waits for it. The schedule API refuses a start time in the past.
  @Step('waiting until call <callAlias> of user <userAlias> has started')
  public async waitUntilCallHasStarted(callAlias: string, userAlias: string): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    const call = getStoredUser(userAlias).calls?.[callAlias];
    assert.ok(call, `Expected stored call "${callAlias}" for "${userAlias}".`);
    const remainingMs = call.startsAt - Date.now();
    assert.ok(
      remainingMs <= 2 * 60 * 1000,
      `Call "${callAlias}" starts in ${Math.round(remainingMs / 1000)}s; schedule it closer to wait for it.`
    );
    if (remainingMs > 0) await testContext.activePage.waitForTimeout(remainingMs + 2000);
  }
}
