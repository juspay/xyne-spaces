export interface ThreadArtifactsPaneProps {
  paneKey: string;
  conversationId: string | null;
  channelId?: string | null;
  onCollapse: () => void;
  closeOnEscape?: boolean;
}
