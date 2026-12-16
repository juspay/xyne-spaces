import type { MeetChatMessage } from '../../../services/Recording/recordingService';

export interface MeetChatTabProps {
  externalId: string;
  messageCount: number;
}

/** Consecutive messages from one sender, shown under one name. */
export interface MeetChatGroup {
  sender: string;
  timestamp: number;
  messages: MeetChatMessage[];
}
