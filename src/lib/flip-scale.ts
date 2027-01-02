/** FLIP's uniform scale. By width, except for a node whose text names its type size (the Sunroom clock): its box also holds
 *  text that does not grow with the figure, so width would start the travel at the wrong size. `inFlight`: `oldWidth` is then
 *  the on-screen (transformed) box, measured on the NEW layout. */
export function flipScale(f: { oldWidth: number; newWidth: number; oldFont?: number; newFont?: number; inFlight: boolean }): number {
  if (f.newWidth <= 0) return 1;
  if (!f.oldFont || !f.newFont) return f.oldWidth / f.newWidth;
  return (f.inFlight ? f.oldWidth / f.newWidth : 1) * (f.oldFont / f.newFont);
}

/** What rides beside a travelling clock (am/pm, date) starts at the digits' scale, about 5x wrong, so it stays hidden until
 *  the travel is mostly over. Always cancels the last fade; fades again only when given a timing (linear: an ease would cut
 *  the hold short). */
export function fadeFlipMarker(node: HTMLElement, timing?: KeyframeAnimationOptions) {
  node.querySelectorAll("[data-flip-marker]").forEach((marker) => {
    marker.getAnimations().forEach((a) => a.cancel());
    if (timing) marker.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], timing);
  });
}

export type Point = { x: number; y: number };

/** The start `translate` of a travel whose transform origin is the node's top left: at scale `s` it puts `newAnchor` (a
 *  point of the new layout) on `oldAnchor`. With both anchors on their corners this is `oldAnchor - newCorner`. */
export function flipTranslate(oldAnchor: Point, newAnchor: Point, newCorner: Point, s: number): Point {
  return {
    x: oldAnchor.x - newCorner.x - s * (newAnchor.x - newCorner.x),
    y: oldAnchor.y - newCorner.y - s * (newAnchor.y - newCorner.y),
  };
}

/** Where a resting anchor is on screen while its node is under the live matrix (`k`, then `x`, `y`). */
export function liveAnchor(corner: Point, anchor: Point, m: { k: number; x: number; y: number }): Point {
  return { x: corner.x + m.x + m.k * (anchor.x - corner.x), y: corner.y + m.y + m.k * (anchor.y - corner.y) };
}
