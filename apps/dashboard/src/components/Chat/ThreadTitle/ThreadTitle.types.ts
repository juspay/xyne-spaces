export interface ThreadTitleProps {
  conversationId: string;
  text: string;
  customTitle: string;
  placeholder: string;
  multiline: boolean;
  editable: boolean;
  className?: string;
}

export interface ThreadTitleInputProps {
  initial: string;
  placeholder: string;
  className?: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}
