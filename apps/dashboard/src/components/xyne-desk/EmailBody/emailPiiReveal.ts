// Hidden PII values inside an email body. The body is drawn in an iframe from sanitized HTML,
// so the chips there are plain spans (`span[data-dlp-token]`) and not React components: this
// file styles them and handles the click that shows a value.
//
// Same rules as `PiiChip`: the value is put in the iframe's document only, never cached or
// stored, and is replaced by the placeholder again after a minute.
import { toast } from 'sonner';
import { revealDlpToken } from '../../../services/dlpService';
import { parseDlpToken } from '@xyne/shared';
import {
  PII_DENIED_MESSAGE,
  cardLabel,
  liftTextPiiTokens,
  openRequestAccess,
  piiTypeLabel,
} from '../../ui/PiiChip';

const REVEAL_VISIBLE_MS = 60_000;

// The same look as `PiiChip` in chat: the type's name with an eye icon, no square brackets.
export const EMAIL_PII_STYLES = `
  span[data-dlp-token] {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    border: 1px solid #dadce0;
    border-radius: 4px;
    background: #f1f3f4;
    color: #202124;
    font-size: 0.92em;
    line-height: 1.45;
    vertical-align: baseline;
    cursor: pointer;
    user-select: none;
  }
  span[data-dlp-token]::before {
    content: '';
    width: 12px;
    height: 12px;
    flex: none;
    background: no-repeat center / contain url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235f6368' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0'/><circle cx='12' cy='12' r='3'/></svg>");
  }
  span[data-dlp-token][data-dlp-shown]::before { background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235f6368' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M10.73 5.08a10.74 10.74 0 0 1 11.2 6.57 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49'/><path d='M14.08 14.16a3 3 0 0 1-4.24-4.24'/><path d='M17.48 17.5a10.75 10.75 0 0 1-15.42-5.15 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14'/><path d='m2 2 20 20'/></svg>"); }
  span[data-dlp-token]:hover { background: #e8eaed; }
  span[data-dlp-token]:focus-visible { outline: 2px solid #1a73e8; outline-offset: 1px; }
  span[data-dlp-token][data-dlp-shown] { user-select: text; background: #fff; }
  span[data-dlp-token][data-dlp-busy] { opacity: 0.6; cursor: progress; }
  span[data-dlp-redacted] { color: #5f6368; }
`;

/**
 * Makes every token span in `doc` a control that shows its value on click (or Enter / Space)
 * and hides it on the next click or after a minute. Returns the cleanup.
 */
export function attachEmailPiiReveal(doc: Document): () => void {
  const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

  // A plain-text token in the body (a copied subject or title) gets the same chip as a span.
  if (doc.body) {
    liftTextPiiTokens(doc.body);
  }
  // The stored fallback text is `[PHONE]`; the chip shows the type's name, as in chat.
  const labels = new WeakMap<HTMLElement, string>();
  doc.querySelectorAll<HTMLElement>('span[data-dlp-token]').forEach(span => {
    const parsed = parseDlpToken(span.getAttribute('data-dlp-token') ?? '');
    if (!parsed) {
      // Not a token (a mail can carry any attribute): leave the span as the sender wrote it.
      span.removeAttribute('data-dlp-token');
      return;
    }
    const label = piiTypeLabel(parsed.type) || 'Hidden value';
    labels.set(span, label);
    span.textContent = label;
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '0');
    span.setAttribute('title', `Show ${label}`);
  });
  doc.querySelectorAll<HTMLElement>('span[data-dlp-redacted]').forEach(span => {
    span.textContent = cardLabel(span.getAttribute('data-dlp-last4'));
  });

  const hide = (span: HTMLElement): void => {
    const timer = timers.get(span);
    if (timer) {
      clearTimeout(timer);
      timers.delete(span);
    }
    span.textContent = labels.get(span) ?? span.textContent;
    span.removeAttribute('data-dlp-shown');
    span.setAttribute('title', `Show ${labels.get(span) ?? 'hidden value'}`);
  };

  const toggle = async (span: HTMLElement): Promise<void> => {
    if (span.hasAttribute('data-dlp-busy')) {
      return;
    }
    if (span.hasAttribute('data-dlp-shown')) {
      hide(span);
      return;
    }
    const token = span.getAttribute('data-dlp-token') ?? '';
    span.setAttribute('data-dlp-busy', '');
    const result = await revealDlpToken(token);
    span.removeAttribute('data-dlp-busy');
    if (!span.isConnected) {
      return;
    }
    if (result.status === 'revealed') {
      span.textContent = result.value;
      span.setAttribute('data-dlp-shown', '');
      span.setAttribute('title', `Hide ${labels.get(span) ?? 'value'}`);
      timers.set(
        span,
        setTimeout(() => hide(span), REVEAL_VISIBLE_MS),
      );
    } else if (result.status === 'denied') {
      // No popover can be anchored inside the iframe: the request form opens in the app's own
      // dialog (RequestAccessHost), from the toast.
      toast.error(PII_DENIED_MESSAGE, {
        action: { label: 'Request access', onClick: (): void => void openRequestAccess(token) },
      });
    } else if (result.status === 'rate_limited') {
      toast.error('Too many values shown in a short time. Try again in a minute.');
    } else {
      toast.error('The value could not be loaded. Try again.');
    }
  };

  const chipOf = (target: EventTarget | null): HTMLElement | null =>
    (target as HTMLElement | null)?.closest?.<HTMLElement>('span[data-dlp-token]') ?? null;

  // Capture phase and stopImmediatePropagation: a chip inside a link must not open the link.
  const onClick = (event: MouseEvent): void => {
    const span = chipOf(event.target);
    if (!span) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    void toggle(span);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const span = chipOf(event.target);
    if (!span || (event.key !== 'Enter' && event.key !== ' ')) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    void toggle(span);
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKeyDown, true);

  return (): void => {
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    timers.forEach(timer => clearTimeout(timer));
    timers.clear();
  };
}
