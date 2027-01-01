/** FLIP's uniform scale. By width, except for a node whose text names its type size (the Sunroom clock): its box also holds
 *  text that does not grow with the figure, so width would start the travel at the wrong size. `inFlight`: `oldWidth` is then
 *  the on-screen (transformed) box, measured on the NEW layout. */
export function flipScale(f: { oldWidth: number; newWidth: number; oldFont?: number; newFont?: number; inFlight: boolean }): number {
  if (f.newWidth <= 0) return 1;
  if (!f.oldFont || !f.newFont) return f.oldWidth / f.newWidth;
  return (f.inFlight ? f.oldWidth / f.newWidth : 1) * (f.oldFont / f.newFont);
}

/** The am/pm beside a travelling clock starts at the digits' scale, about 5x wrong, so it stays hidden until the travel is
 *  mostly over. Always cancels the last fade; fades again only when given a timing (linear: an ease would cut the hold short). */
export function fadeFlipMarker(node: HTMLElement, timing?: KeyframeAnimationOptions) {
  const marker = node.querySelector("[data-flip-font] [data-flip-marker]");
  marker?.getAnimations().forEach((a) => a.cancel());
  if (timing) marker?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], timing);
}
