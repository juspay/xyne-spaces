import type { MouseEvent, ReactNode } from 'react';
import { toast as manager } from '@xyne/ui/components/toast';

/**
 * The dashboard's toast API: Sonner's call shape (`toast.error('Failed', { description })`)
 * over the @xyne/ui Base UI toast manager, so the ~1,900 call sites keep their calls.
 *
 * Only the options the dashboard really passes are supported: `description`, `duration`,
 * `id`, `action`, `onDismiss`, `onAutoClose`, and `closeButton` (accepted and ignored: every
 * toast has the close button). The `AppToaster` in AppShell draws what is added here.
 */

export type ToastId = string | number;

export interface ToastAction {
  label: ReactNode;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}

export interface ToastCallbackArg {
  id: ToastId;
}

export interface ToastOptions {
  id?: ToastId | undefined;
  description?: ReactNode | undefined;
  /** Milliseconds; `Infinity` or `0` keeps the toast until it is dismissed. Default 4000. */
  duration?: number | undefined;
  action?: ToastAction | undefined;
  /** Always shown; accepted so existing calls compile. */
  closeButton?: boolean | undefined;
  /** Closed by the close button, a swipe, or `toast.dismiss()`. */
  onDismiss?: ((toast: ToastCallbackArg) => void) | undefined;
  /** Closed by its own timer. */
  onAutoClose?: ((toast: ToastCallbackArg) => void) | undefined;
}

type ToastKind = 'default' | 'success' | 'error' | 'info' | 'warning' | 'loading' | 'custom';

/** What the toast list draws for `toast.custom()`: the caller's own markup, on the toast surface. */
export interface CustomToastData {
  render: (id: ToastId) => ReactNode;
}

let nextId = 0;

// Toasts whose callbacks we still owe, and the ones a person (not the timer) is closing.
const live = new Set<string>();
const closedByPerson = new Set<string>();

/** The close button, a swipe or `dismiss()` calls this before the toast closes. */
export function markToastDismissed(id: string): void {
  if (live.has(id)) closedByPerson.add(id);
}

/** How long a toast stays when the call gives no `duration` (Sonner's default). */
export const TOAST_TIMEOUT = 4000;

// Base UI merges a re-added id into the live toast field by field, so `type` and `timeout`
// are always sent: a success that replaces a loading toast must not keep its spinner or
// its "never close".
function timeoutFor(kind: ToastKind, duration: number | undefined): number {
  if (kind === 'loading') return 0;
  if (duration === undefined) return TOAST_TIMEOUT;
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function add(
  kind: ToastKind,
  title: ReactNode,
  options: ToastOptions = {},
  data?: CustomToastData,
): string {
  const id = options.id !== undefined ? String(options.id) : `toast-${++nextId}`;
  const { description, duration, action, onDismiss, onAutoClose } = options;
  const timeout = timeoutFor(kind, duration);
  live.add(id);
  manager.add({
    id,
    type: kind,
    title,
    ...(description !== undefined && { description }),
    timeout,
    ...(data !== undefined && { data }),
    ...(action !== undefined && {
      actionProps: {
        children: action.label,
        onClick: (event: MouseEvent<HTMLButtonElement>): void => {
          action.onClick?.(event);
          // Sonner closes the toast after its action unless the handler prevents it, and counts
          // that close as a dismissal.
          if (!event.defaultPrevented) {
            markToastDismissed(id);
            manager.close(id);
          }
        },
      },
    }),
    onClose: () => {
      // A swipe sets its flag in the render that follows the close, so tell the two
      // apart one tick later.
      setTimeout((): void => {
        const byPerson = closedByPerson.delete(id);
        live.delete(id);
        (byPerson ? onDismiss : onAutoClose)?.({ id: options.id ?? id });
      }, 0);
    },
  });
  return id;
}

function toastFn(message: ReactNode, options?: ToastOptions): string {
  return add('default', message, options);
}

const toast = Object.assign(toastFn, {
  success: (message: ReactNode, options?: ToastOptions) => add('success', message, options),
  error: (message: ReactNode, options?: ToastOptions) => add('error', message, options),
  info: (message: ReactNode, options?: ToastOptions) => add('info', message, options),
  warning: (message: ReactNode, options?: ToastOptions) => add('warning', message, options),
  loading: (message: ReactNode, options?: ToastOptions) => add('loading', message, options),
  message: toastFn,
  custom: (
    render: (id: ToastId) => ReactNode,
    options?: Pick<ToastOptions, 'id' | 'duration' | 'closeButton' | 'onDismiss' | 'onAutoClose'>,
  ): string => add('custom', undefined, options, { render }),
  /** Closes one toast, or all of them when no id is given. */
  dismiss: (id?: ToastId): void => {
    if (id === undefined) {
      live.forEach(liveId => closedByPerson.add(liveId));
      manager.close();
      return;
    }
    markToastDismissed(String(id));
    manager.close(String(id));
  },
});

export { toast };
