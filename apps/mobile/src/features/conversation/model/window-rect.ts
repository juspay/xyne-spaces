/** A view's frame on screen, as `measureInWindow` reports it. */
export type WindowRect = Readonly<{ x: number; y: number; width: number; height: number }>;

export function sameWindowRect(a: WindowRect, b: WindowRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
