import { UserType } from '@xyne/shared';

export const isAgentSender = (userType: string | null | undefined): boolean =>
  userType === UserType.APP || userType === UserType.AGENT;
