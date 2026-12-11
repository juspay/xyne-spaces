import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getMeetBot,
  sendMeetBot,
  stopMeetBot,
  type MeetBotInfo,
  type MeetBotState,
} from '../services/clients/calendarApi';

/** While the bot is on its way or in the meeting, its status is refreshed this often. */
const LIVE_REFRESH_MS = 10_000;

const isLive = (bot: MeetBotState | null | undefined): boolean =>
  !!bot && bot.status !== 'ended' && bot.status !== 'failed';

/** The server's message for a refused request, else a generic one. */
export function meetBotErrorMessage(error: unknown): string {
  const data = (error as { response?: { data?: { message?: string } } })?.response?.data;
  return data?.message || 'Something went wrong with Xyne Automatic. Please try again.';
}

/**
 * Xyne Automatic, the Meet bot, in the meeting of one of my synced Google Calendar
 * calls: its status, and sending it in or asking it to leave (backend: meetBotService).
 */
export const useMeetBot = (
  callId: string,
  enabled: boolean,
): {
  /** Xyne Automatic is switched on for this deployment. */
  available: boolean;
  bot: MeetBotState | null;
  send: () => Promise<void>;
  stop: () => Promise<void>;
  pending: boolean;
} => {
  const queryClient = useQueryClient();
  const queryKey = ['meet-bot', callId];
  const { data } = useQuery({
    queryKey,
    queryFn: () => getMeetBot(callId),
    enabled,
    staleTime: 30_000,
    refetchInterval: query => (isLive(query.state.data?.bot) ? LIVE_REFRESH_MS : false),
  });
  const setBot = (bot: MeetBotState): void => {
    queryClient.setQueryData<MeetBotInfo>(queryKey, previous => ({
      available: previous?.available ?? true,
      bot,
    }));
  };
  const sendMutation = useMutation({ mutationFn: () => sendMeetBot(callId), onSuccess: setBot });
  const stopMutation = useMutation({ mutationFn: () => stopMeetBot(callId), onSuccess: setBot });

  return {
    available: data?.available ?? false,
    bot: data?.bot ?? null,
    send: async () => void (await sendMutation.mutateAsync()),
    stop: async () => void (await stopMutation.mutateAsync()),
    pending: sendMutation.isPending || stopMutation.isPending,
  };
};
