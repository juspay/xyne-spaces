/**
 * A popup of any kind that is open on top of a dialog or drawer. A click on the dialog's backdrop while one is
 * open closes only that popup (it dismisses itself); the dialog stays until the next click (N1, as with
 * Radix). Radix popups and the package's Base UI Popover, Select and Combobox are listed.
 */
const OPEN_POPUP_SELECTOR = [
  '[data-radix-popper-content-wrapper]',
  '[data-radix-select-content]',
  '[data-radix-menu-content]',
  '[data-slot="popover-content"][data-open]',
  '[data-slot="select-content"][data-open]',
  '[data-slot="combobox-content"][data-open]',
].join(', ');

/**
 * The package's open Popover, Select and Combobox popups, for the page-level guards that used to look for
 * `[data-radix-popper-content-wrapper]` (a Base UI popup has no such wrapper). Join it to the Radix entries,
 * since unmigrated Radix popups still exist.
 */
export const PACKAGE_POPUP_SELECTOR = [
  '[data-slot="popover-content"]',
  '[data-slot="select-content"]',
  '[data-slot="combobox-content"]',
].join(', ');

const TOOLTIP_OPEN_SELECTOR = '[data-slot="tooltip-content"][data-open]';

/**
 * What was open on top of a dialog when the last Escape keydown or pointerdown happened, read in the
 * capture phase before any handler runs. Radix closes its select, popover or menu on that same event
 * and React has flushed the removal by the time the dialog's own dismiss handler runs, so reading
 * the DOM there finds nothing and the dialog would close along with the popup. This listener is
 * registered once, at import, so it runs ahead of every Radix layer.
 */
const popupSnapshot: { at: number; popup: boolean; tooltip: boolean } = {
  at: -Infinity,
  popup: false,
  tooltip: false,
};
const SNAPSHOT_WINDOW_MS = 300;

if (typeof document !== 'undefined') {
  const take = (event: Event): void => {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Escape') return;
    popupSnapshot.at = performance.now();
    popupSnapshot.popup = document.querySelector(OPEN_POPUP_SELECTOR) !== null;
    popupSnapshot.tooltip = document.querySelector(TOOLTIP_OPEN_SELECTOR) !== null;
  };
  document.addEventListener('keydown', take, true);
  document.addEventListener('pointerdown', take, true);
}

export const popupWasOpen = (): boolean =>
  document.querySelector(OPEN_POPUP_SELECTOR) !== null ||
  (performance.now() - popupSnapshot.at < SNAPSHOT_WINDOW_MS && popupSnapshot.popup);

export const tooltipWasOpen = (): boolean =>
  document.querySelector(TOOLTIP_OPEN_SELECTOR) !== null ||
  (performance.now() - popupSnapshot.at < SNAPSHOT_WINDOW_MS && popupSnapshot.tooltip);
