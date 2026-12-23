import assert from 'node:assert/strict';
import { Step } from 'gauge-ts';
import { config } from '@/config';
import { buildRandomSuffix, getStoredUser } from '@/fixtures/fixture-helpers';
import { type StoredCall, testContext } from '@/tests/shared/runtime/test-context';
import {
  assertValidCallAlias,
  assertValidChannelAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';
import { parseStepArgs } from '@/tests/shared/support/step-args';

const SCHEDULED_CALL_LENGTH_MS = 30 * 60 * 1000;

function storedCall(userAlias: string, callAlias: string): StoredCall {
  const call = getStoredUser(userAlias).calls?.[callAlias];
  assert.ok(call, `Expected stored call "${callAlias}" for "${userAlias}".`);
  return call;
}

function storedChannelId(userAlias: string, channelAlias: string): string {
  const channel = getStoredUser(userAlias).channels[channelAlias];
  assert.ok(
    channel?.id,
    `Expected stored channel "${channelAlias}" with an id for "${userAlias}".`
  );
  return channel.id;
}

// Chat only turns text into a link when its host has a top-level domain and no port (see
// URL_REGEX in packages/transform), so the test stack's dashboard:5173 never becomes a link.
// The guest link form is recognized on any host, so it uses a reserved example domain.
const GUEST_LINK_HOST = 'https://xyne.example.com';

function callLinks(externalId: string): { url: string; guestUrl: string } {
  return {
    url: `${config.dashboard.baseUrl}/call/${externalId}`,
    guestUrl: `${GUEST_LINK_HOST}/external/call/${externalId}`,
  };
}

async function postCallFixture(
  action: 'activate' | 'end',
  body: { callId: string; userId?: string }
): Promise<void> {
  const response = await testContext.activePage.request.post(
    `${config.dashboard.baseUrl}/api/test/fixtures/calls/${action}`,
    { data: body, timeout: 60000 }
  );
  assert.equal(
    response.ok(),
    true,
    `Expected the ${action} call fixture to succeed, got ${response.status()}: ${await response.text()}`
  );
}

function minutesFromNow(minutes: string): number {
  const value = Number.parseInt(String(minutes), 10);
  assert.ok(!Number.isNaN(value), `Expected a number of minutes, got "${minutes}".`);
  return Date.now() + value * 60 * 1000;
}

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
      ...callLinks(body.externalId),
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

  // ===========================================
  // API
  // ===========================================

  // POST /api/calls/initiate as the active browser's user. The call stays PENDING (nobody joins
  // the LiveKit room), which is enough for checks on who may act on it.
  @Step('starting call <callAlias> via API for user <userAlias> in channel <channelAlias>')
  public async startCallViaApi(
    callAlias: string,
    userAlias: string,
    channelAlias: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    const user = getStoredUser(userAlias);
    const channelId = storedChannelId(userAlias, channelAlias);
    const response = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/calls/initiate`,
      { data: { channelId, callType: 'AUDIO' }, timeout: 60000 }
    );
    assert.equal(
      response.ok(),
      true,
      `Expected starting the call to succeed, got ${response.status()}: ${await response.text()}`
    );
    const body = (await response.json()) as { externalId?: string };
    assert.ok(body.externalId, `Expected an externalId, got ${JSON.stringify(body)}.`);
    user.calls = {
      ...user.calls,
      [callAlias]: {
        alias: callAlias,
        id: body.externalId,
        externalId: body.externalId,
        title: '',
        channelId,
        conversationUrl: user.channels[channelAlias]?.url ?? '',
        ...callLinks(body.externalId),
        startsAt: Date.now(),
      },
    };
  }

  // Calls a /api/calls/:externalId route as the active browser's user and keeps the response
  // for the response assertions. An empty endpoint targets /api/calls/:externalId itself.
  @Step(
    'sending <method> to call <callAlias> of user <userAlias> at <endpoint> with args <requestArgs>'
  )
  public async sendCallRequest(
    method: string,
    callAlias: string,
    userAlias: string,
    endpoint: string,
    requestArgs: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    const call = storedCall(userAlias, callAlias);
    const route = String(endpoint).trim();
    const url = `${config.dashboard.baseUrl}/api/calls/${call.externalId}${route ? `/${route}` : ''}`;
    const request = testContext.activePage.request;
    const options = { timeout: 60000 };
    switch (String(method).toUpperCase()) {
      case 'GET':
        testContext.lastResponse = await request.get(url, options);
        break;
      case 'DELETE':
        testContext.lastResponse = await request.delete(url, options);
        break;
      case 'POST':
        testContext.lastResponse = await request.post(url, {
          ...options,
          data: parseStepArgs(String(requestArgs)),
        });
        break;
      default:
        assert.fail(`Method must be GET, POST or DELETE. Got: ${method}`);
    }
  }

  @Step('sending call start request for channel <channelAlias> of user <userAlias>')
  public async sendCallStartRequest(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/calls/initiate`,
      {
        data: { channelId: storedChannelId(userAlias, channelAlias), callType: 'AUDIO' },
        timeout: 60000,
      }
    );
  }

  // Minutes may be negative, so a start or end in the past can be sent on purpose.
  @Step(
    'sending schedule request for channel <channelAlias> of user <userAlias> titled <title> from <startMinutes> to <endMinutes> minutes from now'
  )
  public async sendScheduleRequest(
    channelAlias: string,
    userAlias: string,
    title: string,
    startMinutes: string,
    endMinutes: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/calls/schedule`,
      {
        data: {
          title: String(title),
          startsAt: minutesFromNow(startMinutes),
          endsAt: minutesFromNow(endMinutes),
          channelId: storedChannelId(userAlias, channelAlias),
        },
        timeout: 60000,
      }
    );
  }

  // POST /api/calls/series with a daily rule starting tomorrow, so its occurrences are all in
  // the future. The series id is stored as the call's id.
  @Step(
    'creating recurring call series <callAlias> via API for user <userAlias> in channel <channelAlias> with invitees <memberAliases>'
  )
  public async createRecurringSeries(
    callAlias: string,
    userAlias: string,
    channelAlias: string,
    memberAliases: string
  ): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    const user = getStoredUser(userAlias);
    const channelId = storedChannelId(userAlias, channelAlias);
    const title = `Recurring call ${buildRandomSuffix()}`;
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    tomorrow.setUTCHours(0, 0, 0, 0);
    const response = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/calls/series`,
      {
        data: {
          title,
          timezone: 'UTC',
          recurrenceRule: 'FREQ=DAILY;COUNT=5',
          startTime: '10:00',
          endTime: '10:30',
          startsOn: tomorrow.getTime(),
          channelId,
          targetUserIds: memberIds(memberAliases),
        },
        timeout: 60000,
      }
    );
    assert.equal(
      response.ok(),
      true,
      `Expected creating the series to succeed, got ${response.status()}: ${await response.text()}`
    );
    const body = (await response.json()) as { seriesId?: string };
    assert.ok(body.seriesId, `Expected a seriesId, got ${JSON.stringify(body)}.`);
    user.calls = {
      ...user.calls,
      [callAlias]: {
        alias: callAlias,
        id: body.seriesId,
        externalId: body.seriesId,
        title,
        channelId,
        conversationUrl: user.channels[channelAlias]?.url ?? '',
        ...callLinks(body.seriesId),
        startsAt: tomorrow.getTime(),
      },
    };
  }

  @Step('sending DELETE to series <callAlias> of user <userAlias>')
  public async cancelSeries(callAlias: string, userAlias: string): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    const series = storedCall(userAlias, callAlias);
    testContext.lastResponse = await testContext.activePage.request.delete(
      `${config.dashboard.baseUrl}/api/calls/series/${series.id}`,
      { timeout: 60000 }
    );
  }

  // The LiveKit webhook route verifies the Authorization signature before it reads the event.
  @Step('sending LiveKit webhook with an invalid signature')
  public async sendUnsignedWebhook(): Promise<void> {
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/livekit/webhook`,
      {
        headers: { 'Content-Type': 'application/webhook+json', Authorization: 'invalid-signature' },
        data: JSON.stringify({ event: 'room_finished', room: { name: 'not-a-room' } }),
        timeout: 60000,
      }
    );
  }

  // ===========================================
  // TEST FIXTURES (test env only)
  // ===========================================

  // POST /api/test/fixtures/calls/activate: makes a call started through the API live with no
  // browser in its LiveKit room, by sending the creator's participant_joined through the LiveKit
  // webhook handler. The creator counts as joined.
  @Step('making call <callAlias> of user <userAlias> live through the test fixture')
  public async makeCallLive(callAlias: string, userAlias: string): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    const creator = getStoredUser(userAlias);
    assert.ok(creator.id, `Log in "${userAlias}" before making their call live.`);
    await postCallFixture('activate', {
      callId: storedCall(userAlias, callAlias).externalId,
      userId: creator.id,
    });
  }

  // POST /api/test/fixtures/calls/end: ends a live call as LiveKit's room_finished does, which
  // writes the final channel message and the history row.
  @Step('ending call <callAlias> of user <userAlias> through the test fixture')
  public async endCallThroughFixture(callAlias: string, userAlias: string): Promise<void> {
    assertValidCallAlias(callAlias);
    assertValidUserAlias(userAlias);
    await postCallFixture('end', { callId: storedCall(userAlias, callAlias).externalId });
  }
}
