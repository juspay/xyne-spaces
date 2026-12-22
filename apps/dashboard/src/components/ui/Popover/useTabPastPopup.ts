import * as React from 'react';

/**
 * For a popup that never takes focus (a list under a search field, a picker that keeps focus on its trigger):
 * Base UI puts a focus guard on each side of the trigger, which sends Tab into the popup. Take them out of the
 * tab order so Tab moves on to the next field, as it did with Radix. The guards are re-created when the popup
 * mounts, so this keeps applying while the popup is up. (A trigger that sets its own aria-controls cannot be
 * matched to the popup by id, so every guarded trigger is covered.)
 */
export function useTabPastPopup(active: boolean): void {
  React.useEffect(() => {
    if (!active) return;
    const apply = (): void => {
      for (const guard of document.querySelectorAll<HTMLElement>('[data-base-ui-focus-guard]')) {
        if (
          guard.previousElementSibling?.getAttribute('data-slot') === 'popover-trigger' ||
          guard.nextElementSibling?.getAttribute('data-slot') === 'popover-trigger'
        ) {
          guard.tabIndex = -1;
        }
      }
    };
    apply();
    let scheduled = 0;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = requestAnimationFrame(() => {
        scheduled = 0;
        apply();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return (): void => {
      observer.disconnect();
      if (scheduled) cancelAnimationFrame(scheduled);
    };
  }, [active]);
}
