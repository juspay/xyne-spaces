import { internalApi } from '@xyne/shared';
import { implement } from '@/framework/api';
import { emailLogin } from './internal-api/auth/auth.controller';
import { orgMemberCheck } from './internal-api/org-members/org-members.controller';
import { myTickets, searchUsers, session, transcriptReady } from './internal-api/transcription-agent/transcription-agent.controller';
import { ysweetStorageKey, ysweetValidate } from './internal-api/ysweet/ysweet.controller';

/** The internal API's routes file (`/internal/...`): every route of `internalApi`, by its contract's name. */
export const internalRoutes = implement(internalApi, {
  transcriptionAgent: {
    transcriptReady,
    session,
    myTickets,
    searchUsers,
  },
  orgMembers: {
    check: orgMemberCheck,
  },
  auth: {
    emailLogin,
  },
  ysweet: {
    validate: ysweetValidate,
    storageKey: ysweetStorageKey,
  },
});
