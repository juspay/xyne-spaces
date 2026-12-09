export type RevealAlign = 'start' | 'center';

type RevealMessage = (messageId: string, align: RevealAlign) => boolean;

const SETTLE_TIMEOUT_MS = 2500;
const SETTLED_FRAMES = 2;

const revealersByConversation = new Map<string, Set<RevealMessage>>();

export const threadMessageElementId = (conversationId: string, messageId: string): string =>
  `thread-message-${conversationId}-${messageId}`;

export const registerThreadMessageReveal = (
  conversationId: string,
  reveal: RevealMessage,
): (() => void) => {
  const revealers = revealersByConversation.get(conversationId) ?? new Set<RevealMessage>();
  revealers.add(reveal);
  revealersByConversation.set(conversationId, revealers);
  return (): void => {
    revealers.delete(reveal);
    if (revealers.size === 0) revealersByConversation.delete(conversationId);
  };
};

export const revealThreadMessage = (
  conversationId: string,
  messageId: string,
  align: RevealAlign = 'center',
): boolean => {
  const revealers = revealersByConversation.get(conversationId);
  if (!revealers) return false;
  let revealed = false;
  revealers.forEach(reveal => {
    revealed = reveal(messageId, align) || revealed;
  });
  return revealed;
};

export const findThreadMessageElement = (
  conversationId: string,
  messageId: string,
  onFound: (element: HTMLElement) => void,
): (() => void) => {
  const elementId = threadMessageElementId(conversationId, messageId);
  const startedAt = performance.now();
  let handle: number | null = null;
  let revealed = false;
  let lastElement: HTMLElement | null = null;
  let lastTop = 0;
  let settledFrames = 0;

  const attempt = (): void => {
    handle = null;
    const element = document.getElementById(elementId);
    const timedOut = performance.now() - startedAt > SETTLE_TIMEOUT_MS;
    if (!element) {
      if (!revealed) revealed = revealThreadMessage(conversationId, messageId);
      if (!timedOut) handle = requestAnimationFrame(attempt);
      return;
    }
    if (!revealed || timedOut) {
      onFound(element);
      return;
    }
    const top = element.getBoundingClientRect().top;
    settledFrames = element === lastElement && Math.abs(top - lastTop) < 1 ? settledFrames + 1 : 0;
    lastElement = element;
    lastTop = top;
    if (settledFrames >= SETTLED_FRAMES) {
      onFound(element);
      return;
    }
    handle = requestAnimationFrame(attempt);
  };

  attempt();
  return (): void => {
    if (handle !== null) cancelAnimationFrame(handle);
  };
};
