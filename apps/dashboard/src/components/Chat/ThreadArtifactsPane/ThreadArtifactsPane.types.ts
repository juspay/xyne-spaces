export interface ThreadArtifactsPaneProps {
  paneKey: string;
  conversationId: string | null;
  onCollapse: () => void;
  closeOnEscape?: boolean;
}
