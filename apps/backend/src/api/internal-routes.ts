import { internalApi } from '@xyne/spec';
import { implement } from '@/framework/api';
import { emailLogin } from './internal-api/auth/auth.controller';
import { meetBotRelay, meetBotStatus } from './internal-api/meet-bot/meetBot.controller';
import { orgMemberCheck, orgMembersDeactivated, orgMembersList } from './internal-api/org-members/org-members.controller';
import { deriveScopeToken } from './internal-api/scope-token/scope-token.controller';
import { session, transcriptReady, workerToken } from './internal-api/transcription-agent/transcription-agent.controller';
import { ysweetValidate } from './internal-api/ysweet/ysweet.controller';
import { clawClientManifest } from './internal/transitProxy.controller';

/** The internal API's routes file (`/internal/...`): every route of `internalApi`, by its contract's name. */
export const internalRoutes = implement(internalApi, {
  transcriptionAgent: {
    workerToken,
    transcriptReady,
    session,
  },
  orgMembers: {
    list: orgMembersList,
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
    relay: meetBotRelay,
  },
  claw: {
    clientManifest: clawClientManifest,
  },
  scopeToken: {
    derive: deriveScopeToken,
  },
});
