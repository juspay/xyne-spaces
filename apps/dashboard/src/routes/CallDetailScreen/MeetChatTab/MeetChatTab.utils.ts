import type { MeetChatMessage } from '../../../services/Recording/recordingService';
import type { MeetChatGroup } from './MeetChatTab.types';

/** Consecutive messages from one sender this close together show under one name, as in Meet. */
const GROUP_GAP_SECONDS = 5 * 60;
const URL_PATTERN = /(https?:\/\/[^\s<>"']+)/g;

export function groupMessages(messages: MeetChatMessage[]): MeetChatGroup[] {
  const groups: MeetChatGroup[] = [];
  for (const message of messages) {
    const last = groups.at(-1);
    const lastMessage = last?.messages.at(-1);
    if (
      last &&
      lastMessage &&
      last.sender === message.sender &&
      message.timestamp - lastMessage.timestamp <= GROUP_GAP_SECONDS
    ) {
      last.messages.push(message);
    } else {
      groups.push({ sender: message.sender, timestamp: message.timestamp, messages: [message] });
    }
  }
  return groups;
}

/** A message's text split around its http(s) links: odd entries are links. */
export function splitLinks(text: string): string[] {
  return text.split(URL_PATTERN);
}
