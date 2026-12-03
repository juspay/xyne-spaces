/**
 * Shared look for a card inside a browse dialog.
 *
 * The border is always rendered — transparent when unselected — so picking a
 * card tints it without nudging the layout by the border's width. Colours come
 * from `--status-success` at the same 12% / 30% mix the success Pill uses.
 */
export const BROWSE_CARD =
  'flex w-full flex-col items-start justify-center gap-2 overflow-hidden rounded-[10px] border-[0.8px] border-transparent p-4 text-left transition-colors';

export const BROWSE_CARD_SELECTED =
  'border-[color-mix(in_srgb,var(--status-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--status-success)_12%,transparent)]';

export const BROWSE_CARD_IDLE = 'hover:bg-muted/50';

/** Always shown: the card opens its detail (its tools). Decorative, so clicks reach the card. */
export const BROWSE_CARD_CHEVRON =
  'pointer-events-none absolute right-4 top-[22px] size-4 text-muted-foreground';

/** The hover add/remove button, just left of the chevron. */
export const BROWSE_CARD_TOGGLE =
  'absolute right-10 top-4 flex size-7 items-center justify-center rounded-lg text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100';
