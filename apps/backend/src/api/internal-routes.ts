import { internalApi } from '@xyne/spec';
import { implement } from '@/framework/api';
import { emailLogin } from './internal-api/auth/auth.controller';
import { meetBotLivekit, meetBotStatus } from './internal-api/meet-bot/meetBot.controller';
import { orgMemberCheck, orgMembersDeactivated } from './internal-api/org-members/org-members.controller';
import { myTickets, searchUsers, session, transcriptReady, workerToken } from './internal-api/transcription-agent/transcription-agent.controller';
import { colleagueConfig, colleagueReset, colleagueStop, colleagueTurn } from './internal-api/xyne-colleague/xyne-colleague.controller';
import { ysweetValidate } from './internal-api/ysweet/ysweet.controller';
import { clawClientManifest } from './internal/transitProxy.controller';

/** The internal API's routes file (`/internal/...`): every route of `internalApi`, by its contract's name. */
export const internalRoutes = implement(internalApi, {
  transcriptionAgent: {
    workerToken,
    transcriptReady,
    session,
    myTickets,
    searchUsers,
  },
  xyneColleague: {
    config: colleagueConfig,
    turn: colleagueTurn,
    stop: colleagueStop,
    reset: colleagueReset,
  },
  orgMembers: {
    check: orgMemberCheck,
    deactivated: orgMembersDeactivated,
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
  claw: {
    clientManifest: clawClientManifest,
  },
});
