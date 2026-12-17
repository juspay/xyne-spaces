export interface PanelBrowserTabProps {
  tabId: string;
  url: string | null;
  shown: boolean;
  onUrlChange: (url: string) => void;
  onPlayingChange: (playing: boolean) => void;
}
