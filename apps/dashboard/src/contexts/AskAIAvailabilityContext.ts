import { createContext, useContext } from 'react';
import type { SelectionInfo } from '../machines/xyneAIMachine';

/**
 * Whether screens inside this subtree may offer "Ask AI". On everywhere by default;
 * a host that embeds whole screens for one purpose — the composer's related-context
 * popup — turns it off, so a thread, canvas or recording shown there doesn't open a
 * second assistant from inside a modal.
 *
 * A host may instead leave Ask AI on and answer it itself. The SDLC hub does: a
 * passage picked in a document goes to that document's discussion rather than the
 * assistant panel, so the question lands where the team is already talking about it.
 */
export interface AskAIAvailability {
  available: boolean;
  /** Answers Ask AI the host's own way; the assistant panel opens when absent. */
  onAsk?: (selection: SelectionInfo) => void;
}

export const AskAIAvailabilityContext = createContext<AskAIAvailability>({ available: true });

export const useAskAIAvailable = (): boolean => useContext(AskAIAvailabilityContext).available;

export const useAskAIHandler = (): AskAIAvailability['onAsk'] =>
  useContext(AskAIAvailabilityContext).onAsk;
