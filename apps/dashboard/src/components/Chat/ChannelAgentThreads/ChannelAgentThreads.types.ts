export interface ChannelAgentThreadsProps {
  channelId: string;
  rows: AgentThreadRow[];
}

export interface AgentThreadSource {
  conversationId: string;
  createdBy: string;
  lastActivityAt: number;
  title?: string | null;
  ticketId?: string | null;
  ticket_md?: string | null;
  initial_message_md?: string | null;
  replies_md?: string | null;
  participants: ReadonlyArray<{ lastReadAt?: number | null; lastReplyAt?: number | null }>;
  initialMessage?: { attachments: ReadonlyArray<{ originalFilename: string }> } | null | undefined;
}

export interface AgentThreadRow {
  conversationId: string;
  text: string;
  customTitle: string;
  avatarUserIds: string[];
  lastActivityAt: number;
  isUnread: boolean;
  isTicket: boolean;
}

export interface AgentThreadItemProps {
  row: AgentThreadRow;
  channelId: string;
  isActive: boolean;
}

export interface AgentThreadRenameInputProps {
  row: AgentThreadRow;
  onDone: () => void;
}
