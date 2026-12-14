import { apiInstance } from './apiClient';

export type CalendarOAuthPlatform = 'web' | 'electron';
export type CalendarProvider = 'GOOGLE' | 'MICROSOFT';

type CalendarProviderResponse = {
  success: true;
  provider: CalendarProvider | null;
};

type CalendarOAuthInitResponse = {
  success: true;
  provider: CalendarProvider;
  authUrl: string;
};

export async function getCalendarProvider(): Promise<CalendarProvider | null> {
  const response = await apiInstance.get<CalendarProviderResponse>('/calendar/sync/provider');
  return response.data.provider;
}

export type MeetTranscriptsSetting = {
  /** The feature is switched on for this deployment. */
  available: boolean;
  /** I turned it on. */
  enabled: boolean;
  /** I have a Google Calendar connection; it cannot be turned on without one. */
  calendarConnected: boolean;
  /** Where transcripts come from: Meet's own transcription, or Xyne Automatic joining the meeting. */
  source: 'meet_api' | 'bot';
};

/** My "Google Meet transcripts" setting: Xyne fetches Meet's own transcript for meetings I organise. */
export async function getMeetTranscriptsSetting(): Promise<MeetTranscriptsSetting> {
  const response = await apiInstance.get<MeetTranscriptsSetting>('/calendar/sync/meet-transcripts');
  return {
    available: response.data.available === true,
    enabled: response.data.enabled === true,
    calendarConnected: response.data.calendarConnected === true,
    source: response.data.source === 'bot' ? 'bot' : 'meet_api',
  };
}

export async function setMeetTranscriptsEnabled(enabled: boolean): Promise<void> {
  await apiInstance.put('/calendar/sync/meet-transcripts', { enabled });
}

export type MeetBotStatus =
  | 'requested'
  | 'joining'
  | 'waiting_room'
  | 'in_call'
  | 'ended'
  | 'failed';

/** Xyne Automatic in one meeting. */
export type MeetBotState = {
  status: MeetBotStatus;
  /** Why it ended or failed, e.g. `denied`, `alone`, `bot_busy`. */
  reason: string | null;
  updatedAt: string;
};

export type MeetBotInfo = {
  /** Xyne Automatic is switched on for this deployment. */
  available: boolean;
  /** Null when it was never sent to this meeting. */
  bot: MeetBotState | null;
};

const meetBotPath = (callId: string): string =>
  `/calendar/sync/calls/${encodeURIComponent(callId)}/meet-bot`;

/** Xyne Automatic in the meeting of one of my calendar calls (`callId`: the call's id). */
export async function getMeetBot(callId: string): Promise<MeetBotInfo> {
  const response = await apiInstance.get<MeetBotInfo>(meetBotPath(callId));
  return { available: response.data.available === true, bot: response.data.bot ?? null };
}

/** Sends Xyne Automatic into that meeting now. */
export async function sendMeetBot(callId: string): Promise<MeetBotState> {
  const response = await apiInstance.post<{ bot: MeetBotState }>(meetBotPath(callId));
  return response.data.bot;
}

export type MeetBotLinkResult = {
  /** My call for that meeting, at the top of Calls with the bot's progress. */
  callId: string;
  externalId: string;
  /** The bot was already in this meeting and I joined its session. */
  joined: boolean;
  bot: MeetBotState;
};

/** Sends Xyne Automatic into a Google Meet by its link; my own call for it holds the notes. */
export async function sendMeetBotToLink(meetingUrl: string): Promise<MeetBotLinkResult> {
  const response = await apiInstance.post<MeetBotLinkResult>('/calendar/sync/meet-bot/link', {
    meetingUrl,
  });
  const { callId, externalId, joined, bot } = response.data;
  return { callId, externalId, joined: joined === true, bot };
}

/** Asks Xyne Automatic to leave that meeting. */
export async function stopMeetBot(callId: string): Promise<MeetBotState> {
  const response = await apiInstance.delete<{ bot: MeetBotState }>(meetBotPath(callId));
  return response.data.bot;
}

export async function syncCalendar(provider: CalendarProvider): Promise<void> {
  const providerPath = provider === 'GOOGLE' ? 'google' : 'microsoft';
  await apiInstance.post(`/calendar/sync/${providerPath}`);
}

/** Disconnects the calendar: stops the watch and clears stored OAuth credentials
 * so a subsequent connect goes through Google's/Microsoft's consent screen again
 * (needed to pick up newly-added scopes like calendar.events). */
export async function disconnectCalendar(provider: CalendarProvider): Promise<void> {
  const providerPath = provider === 'GOOGLE' ? 'google' : 'microsoft';
  await apiInstance.delete(`/calendar/watch/${providerPath}`);
}

export async function initCalendarOAuth(
  platform: CalendarOAuthPlatform = 'web',
): Promise<CalendarOAuthInitResponse> {
  const response = await apiInstance.post<CalendarOAuthInitResponse>('/calendar/oauth/init', {
    platform,
  });
  return response.data;
}
