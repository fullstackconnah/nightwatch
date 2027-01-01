/** FLIP's uniform scale. By width, except for a node whose text names its type size (the Sunroom clock): its box also holds
 *  text that does not grow with the figure, so width would start the travel at the wrong size. `inFlight`: `oldWidth` is then
 *  the on-screen (transformed) box, measured on the NEW layout. */
export function flipScale(f: { oldWidth: number; newWidth: number; oldFont?: number; newFont?: number; inFlight: boolean }): number {
  if (f.newWidth <= 0) return 1;
  if (!f.oldFont || !f.newFont) return f.oldWidth / f.newWidth;
  return (f.inFlight ? f.oldWidth / f.newWidth : 1) * (f.oldFont / f.newFont);
}
