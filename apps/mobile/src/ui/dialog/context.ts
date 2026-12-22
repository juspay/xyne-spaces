import { createContext, useContext } from 'react';

export type DialogState = {
  /** Asks the owner to close the dialog, whether or not it is dismissible. */
  close: () => void;
};

const DialogContext = createContext<DialogState | null>(null);

export const DialogProvider = DialogContext.Provider;

export function useDialog(component: string): DialogState {
  const state = useContext(DialogContext);
  if (state === null) {
    throw new Error(`${component} must be rendered inside <Dialog>`);
  }
  return state;
}
