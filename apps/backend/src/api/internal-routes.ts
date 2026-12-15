import { internalApi } from '@xyne/spec';
import { implement } from '@/framework/api';
import { emailLogin } from './internal-api/auth/auth.controller';
import { meetBotLivekit, meetBotStatus } from './internal-api/meet-bot/meetBot.controller';
import { orgMemberCheck } from './internal-api/org-members/org-members.controller';
import { meetChatAnswer, myTickets, searchUsers, session, transcriptReady } from './internal-api/transcription-agent/transcription-agent.controller';
import { colleagueReset, colleagueStop, colleagueTurn } from './internal-api/xyne-colleague/xyne-colleague.controller';
import { ysweetValidate } from './internal-api/ysweet/ysweet.controller';

/** The internal API's routes file (`/internal/...`): every route of `internalApi`, by its contract's name. */
export const internalRoutes = implement(internalApi, {
  transcriptionAgent: {
    transcriptReady,
    session,
    meetChatAnswer,
    myTickets,
    searchUsers,
  },
  xyneColleague: {
    turn: colleagueTurn,
    stop: colleagueStop,
    reset: colleagueReset,
  },
  orgMembers: {
    check: orgMemberCheck,
  },
  auth: {
    emailLogin,
  },
  ysweet: {
    validate: ysweetValidate,
  },
  meetBot: {
    status: meetBotStatus,
    livekit: meetBotLivekit,
  },
});
