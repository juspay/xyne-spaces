import { createElement } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { toast } from 'sonner';

export function showCanvasCommentMentionAccessToast(
  name: string | undefined,
  onGiveAccess?: () => void,
): void {
  toast.custom(
    toastId => {
      const dismiss = (): void => {
        toast.dismiss(toastId);
      };

      return createElement(
        'div',
        { className: 'w-full min-w-0' },
        createElement(
          'div',
          { className: 'flex items-start gap-2.5' },
          createElement(ShieldAlert, {
            'aria-hidden': true,
            className: 'mt-0.5 size-5 shrink-0 text-status-pending',
          }),
          createElement(
            'div',
            { className: 'min-w-0 flex-1' },
            createElement(
              'div',
              { className: 'text-sm font-semibold text-card-foreground' },
              'Canvas access required',
            ),
            createElement(
              'p',
              { className: 'mt-1 wrap-break-word text-sm text-muted-foreground' },
              `${name ?? 'The mentioned user'} can't access this canvas and wasn't notified.`,
            ),
          ),
          createElement(
            'button',
            {
              type: 'button',
              'aria-label': 'Close notification',
              'data-track-category': 'CANVAS',
              'data-track-name': 'close_comment_mention_access_toast',
              className:
                'rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground',
              onClick: dismiss,
            },
            createElement(X, { 'aria-hidden': true, className: 'size-4' }),
          ),
        ),
        createElement(
          'div',
          { className: 'mt-3 flex flex-wrap justify-end gap-2' },
          createElement(
            'button',
            {
              type: 'button',
              className:
                'rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
              'data-track-category': 'CANVAS',
              'data-track-name': 'dismiss_comment_mention_access_toast',
              onClick: dismiss,
            },
            'Dismiss',
          ),
          onGiveAccess &&
            createElement(
              'button',
              {
                type: 'button',
                className:
                  'rounded-full bg-foreground px-3 py-1.5 text-sm font-medium text-background hover:bg-foreground/85',
                'data-track-category': 'CANVAS',
                'data-track-name': 'grant_comment_mention_access',
                onClick: (): void => {
                  dismiss();
                  onGiveAccess();
                },
              },
              'Grant access',
            ),
        ),
      );
    },
    { closeButton: false, duration: Infinity, style: { borderRadius: '8px' } },
  );
}
