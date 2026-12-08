import { observable } from '@legendapp/state';

/**
 * Whether the tabs under Settings › Theme are set aside.
 *
 * A theme change re-renders every element styled from the theme in every
 * mounted screen. Once a theme is changed on the Theme screen, the tabs under
 * it are hidden (`<Activity mode='hidden'>`), so each switch renders only what
 * is on screen; they catch up once, after the Theme screen has gone.
 */
export const tabsSetAside$ = observable(false);

/** Long enough for any screen transition to have finished. */
const RELEASE_FALLBACK_MS = 1000;

let releasePending = false;
let fallback: ReturnType<typeof setTimeout> | null = null;

function release(): void {
  releasePending = false;
  if (fallback !== null) {
    clearTimeout(fallback);
    fallback = null;
  }
  tabsSetAside$.set(false);
}

/** Hides the tabs before a theme change. */
export function setTabsAside(): void {
  releasePending = false;
  if (fallback !== null) {
    clearTimeout(fallback);
    fallback = null;
  }
  tabsSetAside$.set(true);
}

/**
 * Brings the tabs back once the Theme screen's closing transition is over.
 *
 * Bringing them back re-renders all of them. Doing that as Back is pressed
 * holds up the closing animation, so it waits for the next screen to finish
 * appearing ({@link onScreenAppeared}), or for the fallback.
 */
export function releaseTabsAfterTransition(): void {
  if (!tabsSetAside$.peek()) return;
  releasePending = true;
  fallback ??= setTimeout(release, RELEASE_FALLBACK_MS);
}

/** A stack's `transitionEnd` for a screen that has finished appearing. */
export function onScreenAppeared(): void {
  if (releasePending) release();
}
