import { requireOptionalNativeModule } from 'expo';

type ThemeRevealModule = {
  capture(): Promise<boolean>;
  reveal(x: number, y: number, expand: boolean, durationMs: number): Promise<boolean>;
  dismiss(): void;
};

const native = requireOptionalNativeModule<ThemeRevealModule>('XyneThemeReveal');

/** Matches the circle's ease: long enough to read as one motion, short enough not to wait on. */
const REVEAL_MS = 450;

function nextFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

/**
 * Changes the app's look under a picture of the screen, then reveals the
 * change in a circle from `point` (window coordinates, in dp).
 *
 * The picture is up before `change` runs, so however long the screen takes to
 * re-render, nothing half done is seen; the circle starts once a frame with
 * the change in it has been drawn. `expand` grows the new look out from the
 * point; otherwise the old look draws back into it.
 *
 * Without the native module (web, an older build) `change` simply runs.
 */
export async function revealThemeChange(
  point: { x: number; y: number },
  expand: boolean,
  change: () => void,
): Promise<void> {
  if (native === null) {
    change();
    return;
  }
  let covered = false;
  try {
    covered = await native.capture();
  } catch {
    covered = false;
  }
  change();
  if (!covered) return;
  // Two frames: the first runs after the render the change set off, the
  // second after its commit has reached the screen.
  await nextFrame();
  await nextFrame();
  try {
    await native.reveal(point.x, point.y, expand, REVEAL_MS);
  } catch {
    native.dismiss();
  }
}
