/** Heron: a time and a bird on one line, drawn on one canvas in stage units. The heron's neck sinks over the minute, then
 *  strikes the old minutes off the wall. */
import type { FaceBase, FlatLayout, LiveFace, SceneIo } from "../engine.ts";
import { liveScene, type LiveState } from "../live.ts";

type Pt = [number, number];
/** x, y and heading at every STEP of the spine. */
type Spine = [number, number, number][];
type Ink = Record<"ground" | "pale" | "black" | "bird" | "line", string>;
interface Bird { k: number[]; lean: number; asleep?: boolean; open?: number; held?: boolean }
interface Glyph { ch: string; x: number; part: "h" | "m" }
interface Placed { d: string; x: number; y: number; fill: string; low?: boolean; ch: string }

/** Barlow Condensed SemiBold: { ch: { d, w, grab: [x, y] } }, heights in px, y = 0 at the line. */
export const DIGITS: Record<string, { d: string; w: number; grab: number[] }> = {"0":{"d":"M80.78 4.78Q44.30 4.78 22.15-18.46Q0-41.69 0-79.47L0-79.47L0-224.53Q0-262.31 22.15-285.54Q44.30-308.78 80.78-308.78L80.78-308.78Q117.69-308.78 140.06-285.54Q162.42-262.31 162.42-224.53L162.42-224.53L162.42-79.47Q162.42-41.69 140.06-18.46Q117.69 4.78 80.78 4.78L80.78 4.78ZM80.78-39.09Q95.11-39.09 103.58-49.29Q112.05-59.50 112.05-76.43L112.05-76.43L112.05-227.57Q112.05-244.50 103.58-254.71Q95.11-264.91 80.78-264.91L80.78-264.91Q66.88-264.91 58.63-254.71Q50.38-244.50 50.38-227.57L50.38-227.57L50.38-76.43Q50.38-59.50 58.63-49.29Q66.88-39.09 80.78-39.09L80.78-39.09Z","w":162.42,"grab":[147,-200]},"1":{"d":"M42.13-302.70Q45.17-304 48.64-304L48.64-304L90.33-304Q92.50-304 94.02-302.48Q95.54-300.96 95.54-298.79L95.54-298.79L95.54-5.21Q95.54-3.04 94.02-1.52Q92.50 0 90.33 0L90.33 0L50.38 0Q48.21 0 46.69-1.52Q45.17-3.04 45.17-5.21L45.17-5.21L45.17-250.15Q45.17-251.02 44.51-251.89Q43.86-252.75 42.99-252.32L42.99-252.32L7.38-245.37L6.08-245.37Q1.30-245.37 1.30-250.15L1.30-250.15L0-279.25Q0-283.59 3.47-285.33L3.47-285.33L42.13-302.70Z","w":95.54,"grab":[81,-200]},"2":{"d":"M61.23-46.03Q60.37-45.17 60.80-44.30Q61.23-43.43 62.54-43.43L62.54-43.43L157.65-43.43Q159.82-43.43 161.34-41.91Q162.86-40.39 162.86-38.22L162.86-38.22L162.86-5.21Q162.86-3.04 161.34-1.52Q159.82 0 157.65 0L157.65 0L6.08 0Q3.91 0 2.39-1.52Q0.87-3.04 0.87-5.21L0.87-5.21L0.87-39.95Q0.87-43.86 3.04-46.47L3.04-46.47L19.98-69.49Q36.91-92.07 53.20-115.52Q69.49-138.97 80.78-157.65L80.78-157.65Q105.97-199.34 105.97-226.70L105.97-226.70Q105.97-244.07 98.37-254.06Q90.77-264.05 78.17-264.05L78.17-264.05Q65.58-264.05 58.19-254.27Q50.81-244.50 51.25-228.43L51.25-228.43L51.25-211.50Q51.25-209.33 49.73-207.81Q48.21-206.29 46.03-206.29L46.03-206.29L5.21-206.29Q3.04-206.29 1.52-207.81Q0-209.33 0-211.50L0-211.50L0-230.17Q1.74-264.91 23.67-286.19Q45.60-307.47 80.34-307.47L80.34-307.47Q114.65-307.47 135.71-285.11Q156.78-262.74 156.78-226.26L156.78-226.26Q156.78-204.55 149.39-183.27Q142.01-161.99 125.94-137.67L125.94-137.67Q115.09-120.30 100.10-99.45Q85.12-78.61 80.34-72.09L80.34-72.09Q67.31-54.72 61.23-46.03L61.23-46.03Z","w":162.86,"grab":[140,-204]},"3":{"d":"M152-133.33Q155.91-115.95 155.91-94.67L155.91-94.67Q155.91-73.39 152.87-58.19L152.87-58.19Q147.66-28.66 129.20-12.59Q110.74 3.47 79.04 3.47L79.04 3.47Q46.03 3.47 25.19-14.11Q4.34-31.70 1.74-62.10L1.74-62.10Q0.87-71.66 0-89.90L0-89.90Q0-95.11 5.21-95.11L5.21-95.11L45.17-95.11Q50.38-95.11 50.38-89.90L50.38-89.90Q51.25-75.13 52.11-67.75L52.11-67.75Q54.29-54.29 61.23-47.12Q68.18-39.95 79.04-39.95L79.04-39.95Q89.46-39.95 96.41-46.69Q103.36-53.42 105.53-66.01L105.53-66.01Q107.70-79.04 107.70-99.89L107.70-99.89Q107.70-122.03 104.66-136.80L104.66-136.80Q102.06-148.09 95.54-154.17Q89.03-160.25 79.04-160.25L79.04-160.25Q72.53-160.25 67.31-156.34L67.31-156.34Q64.71-154.61 63.41-154.61L63.41-154.61Q62.54-154.61 59.93-156.34L59.93-156.34L39.52-177.19Q37.78-178.93 37.78-181.10L37.78-181.10Q37.78-182.83 39.09-184.57L39.09-184.57L93.37-258.40Q94.24-259.27 93.59-260.14Q92.94-261.01 91.63-261.01L91.63-261.01L9.12-261.01Q6.95-261.01 5.43-262.53Q3.91-264.05 3.91-266.22L3.91-266.22L3.91-298.79Q3.91-300.96 5.43-302.48Q6.95-304 9.12-304L9.12-304L149.83-304Q152-304 153.52-302.48Q155.04-300.96 155.04-298.79L155.04-298.79L155.04-264.48Q155.04-261.44 152.87-257.97L152.87-257.97L103.36-190.22Q101.62-187.61 104.23-187.18L104.23-187.18Q122.03-185.01 134.85-170.24Q147.66-155.47 152-133.33L152-133.33Z","w":155.91,"grab":[140,-262]},"4":{"d":"M179.79-124.64Q181.97-124.64 183.49-123.12Q185.01-121.60 185.01-119.43L185.01-119.43L185.01-84.25Q185.01-82.08 183.49-80.56Q181.97-79.04 179.79-79.04L179.79-79.04L166.77-79.04Q164.59-79.04 164.59-76.87L164.59-76.87L164.59-5.21Q164.59-3.04 163.07-1.52Q161.55 0 159.38 0L159.38 0L119.43 0Q117.26 0 115.74-1.52Q114.22-3.04 114.22-5.21L114.22-5.21L114.22-76.87Q114.22-79.04 112.05-79.04L112.05-79.04L5.21-79.04Q3.04-79.04 1.52-80.56Q0-82.08 0-84.25L0-84.25L0-112.48Q0-116.39 0.87-118.99L0.87-118.99L61.23-299.66Q62.54-304 66.88-304L66.88-304L110.31-304Q112.91-304 114.22-302.48Q115.52-300.96 114.65-297.92L114.65-297.92L59.06-127.25Q58.63-124.64 60.80-124.64L60.80-124.64L112.05-124.64Q114.22-124.64 114.22-126.81L114.22-126.81L114.22-178.93Q114.22-181.10 115.74-182.62Q117.26-184.14 119.43-184.14L119.43-184.14L159.38-184.14Q161.55-184.14 163.07-182.62Q164.59-181.10 164.59-178.93L164.59-178.93L164.59-126.81Q164.59-124.64 166.77-124.64L166.77-124.64L179.79-124.64Z","w":185.01,"grab":[150,-180]},"5":{"d":"M154.17-125.94Q156.78-112.48 156.78-93.81L156.78-93.81Q156.78-76 155.04-63.41L155.04-63.41Q152.87-31.27 132.46-13.90Q112.05 3.47 78.17 3.47L78.17 3.47Q46.03 3.47 26.06-13.03Q6.08-29.53 1.74-62.54L1.74-62.54L0.43-74.70Q0.43-79.91 5.65-79.91L5.65-79.91L45.60-79.91Q50.81-79.91 51.25-74.70L51.25-74.70Q51.25-72.09 52.11-66.88L52.11-66.88Q57.33-39.95 78.17-39.95L78.17-39.95Q89.03-39.95 95.76-46.90Q102.49-53.85 104.66-66.45L104.66-66.45Q106.40-77.30 106.40-94.24L106.40-94.24Q106.40-110.31 103.79-122.03L103.79-122.03Q101.62-133.33 94.89-139.62Q88.16-145.92 78.17-145.92L78.17-145.92Q57.33-145.92 51.25-125.94L51.25-125.94Q49.94-121.17 45.60-121.17L45.60-121.17L5.21-121.17Q3.04-121.17 1.52-122.69Q0-124.21 0-126.38L0-126.38L0-298.79Q0-300.96 1.52-302.48Q3.04-304 5.21-304L5.21-304L146.79-304Q148.96-304 150.48-302.48Q152-300.96 152-298.79L152-298.79L152-265.78Q152-263.61 150.48-262.09Q148.96-260.57 146.79-260.57L146.79-260.57L52.55-260.57Q50.38-260.57 50.38-258.40L50.38-258.40L50.38-173.71Q50.38-172.41 51.25-172.19Q52.11-171.98 52.98-172.85L52.98-172.85Q60.37-180.66 71.01-185.22Q81.65-189.78 93.37-189.78L93.37-189.78Q119.43-189.78 135.28-173.06Q151.13-156.34 154.17-125.94L154.17-125.94Z","w":156.78,"grab":[137,-142]},"6":{"d":"M155.04-124.21Q157.21-109.87 157.21-93.81L157.21-93.81Q157.21-83.82 156.34-65.58L156.34-65.58Q154.17-32.57 133.54-14.55Q112.91 3.47 79.04 3.47L79.04 3.47Q46.90 3.47 26.93-13.25Q6.95-29.97 3.04-62.54L3.04-62.54Q0.43-74.26 0.43-89.90L0.43-89.90L0-231.04Q0-266.22 21.50-286.85Q42.99-307.47 78.17-307.47L78.17-307.47Q111.18-307.47 132.02-286.63Q152.87-265.78 152.87-231.04L152.87-231.04L152.87-220.18Q152.87-218.01 151.35-216.49Q149.83-214.97 147.66-214.97L147.66-214.97L107.70-214.97Q105.53-214.97 104.01-216.49Q102.49-218.01 102.49-220.18L102.49-220.18L102.49-228.43Q102.49-243.20 95.33-252.97Q88.16-262.74 78.17-262.74L78.17-262.74Q66.01-262.74 58.41-253.19Q50.81-243.63 50.81-228.43L50.81-228.43L50.81-183.70Q50.81-182.40 51.68-181.97Q52.55-181.53 53.42-182.40L53.42-182.40Q66.01-194.13 84.69-194.13L84.69-194.13Q114.65-194.13 133.33-175.02Q152-155.91 155.04-124.21L155.04-124.21ZM105.10-69.49Q106.40-85.12 106.40-97.28L106.40-97.28Q106.40-108.57 104.23-128.11L104.23-128.11Q99.02-153.30 78.61-153.30L78.61-153.30Q68.18-153.30 61.45-146.57Q54.72-139.84 52.55-126.81L52.55-126.81Q50.81-111.61 50.81-97.28L50.81-97.28Q50.81-84.69 52.11-68.18L52.11-68.18Q54.29-54.29 61.02-46.90Q67.75-39.52 78.61-39.52L78.61-39.52Q89.46-39.52 96.19-47.34Q102.93-55.15 105.10-69.49L105.10-69.49Z","w":157.21,"grab":[138,-220]},"7":{"d":"M36.48 0Q30.83 0 32.14-5.65L32.14-5.65L103.79-257.97Q104.66-260.57 102.06-260.57L102.06-260.57L43.43-260.57Q41.26-260.57 41.26-258.40L41.26-258.40L41.26-242.77Q41.26-240.59 39.74-239.07Q38.22-237.55 36.05-237.55L36.05-237.55L5.21-237.55Q3.04-237.55 1.52-239.07Q0-240.59 0-242.77L0-242.77L0.43-298.79Q0.43-300.96 1.95-302.48Q3.47-304 5.65-304L5.65-304L152.87-304Q155.04-304 156.56-302.48Q158.08-300.96 158.08-298.79L158.08-298.79L158.08-263.61Q158.08-261.87 157.21-257.53L157.21-257.53L84.69-4.34Q83.38 0 78.61 0L78.61 0L36.48 0Z","w":158.08,"grab":[143,-260]},"8":{"d":"M124.64-161.12Q122.03-159.38 124.64-158.08L124.64-158.08Q138.97-149.83 146.35-132.89L146.35-132.89Q155.47-112.48 155.47-86.86L155.47-86.86Q155.47-63.84 148.53-46.47L148.53-46.47Q139.84-23.02 121.38-9.77Q102.93 3.47 77.30 3.47L77.30 3.47Q52.11 3.47 33.66-9.55Q15.20-22.58 6.51-46.03L6.51-46.03Q0-64.27 0-86.86L0-86.86Q0-112.48 7.82-130.72L7.82-130.72Q14.33-148.09 30.83-157.65L30.83-157.65Q32.57-158.95 30.83-160.25L30.83-160.25Q16.50-169.37 8.69-185.44L8.69-185.44Q0-204.11 0-227.13L0-227.13Q0-252.32 8.69-269.26L8.69-269.26Q17.37-288.37 35.39-298.79Q53.42-309.21 77.30-309.21L77.30-309.21Q100.75-309.21 118.78-299.01Q136.80-288.80 145.92-269.69L145.92-269.69Q155.47-251.45 155.47-227.13L155.47-227.13Q155.47-204.55 146.79-186.31L146.79-186.31Q138.97-170.24 124.64-161.12L124.64-161.12ZM54.72-248.85L52.55-242.77Q49.51-234.95 49.51-222.79L49.51-222.79Q49.51-209.76 53.85-198.03L53.85-198.03Q56.89-188.91 62.97-183.70Q69.05-178.49 77.30-178.49L77.30-178.49Q86.42-178.49 92.72-183.92Q99.02-189.35 102.06-199.34L102.06-199.34Q105.53-209.76 105.53-222.79L105.53-222.79Q105.53-237.55 101.19-246.67L101.19-246.67Q98.15-255.79 92.07-260.79Q85.99-265.78 77.30-265.78L77.30-265.78Q69.49-265.78 63.62-261.22Q57.76-256.66 54.72-248.85L54.72-248.85ZM103.36-66.45Q105.53-78.17 105.53-89.46L105.53-89.46Q105.53-105.97 101.62-117.69L101.62-117.69Q99.02-128.11 92.72-133.98Q86.42-139.84 77.30-139.84L77.30-139.84Q68.18-139.84 61.89-133.76Q55.59-127.68 52.98-116.39L52.98-116.39Q49.51-105.10 49.51-90.33L49.51-90.33Q49.51-76.87 52.11-65.58L52.11-65.58Q54.29-53.42 61.02-46.69Q67.75-39.95 77.30-39.95L77.30-39.95Q87.29-39.95 94.24-46.90Q101.19-53.85 103.36-66.45L103.36-66.45Z","w":155.47,"grab":[139,-208]},"9":{"d":"M156.78-214.10L157.21-72.96Q157.21-37.78 135.71-17.15Q114.22 3.47 79.04 3.47L79.04 3.47Q46.03 3.47 25.19-17.37Q4.34-38.22 4.34-72.96L4.34-72.96L4.34-83.82Q4.34-85.99 5.86-87.51Q7.38-89.03 9.55-89.03L9.55-89.03L49.51-89.03Q51.68-89.03 53.20-87.51Q54.72-85.99 54.72-83.82L54.72-83.82L54.72-75.57Q54.72-60.80 61.89-51.03Q69.05-41.26 79.04-41.26L79.04-41.26Q91.20-41.26 98.80-50.81Q106.40-60.37 106.40-75.57L106.40-75.57L106.40-119.86Q106.40-121.17 105.53-121.60Q104.66-122.03 103.79-121.17L103.79-121.17Q91.20-109.87 72.53-109.87L72.53-109.87Q42.56-109.87 23.89-128.98Q5.21-148.09 2.17-179.79L2.17-179.79Q0-194.13 0-210.19L0-210.19Q0-224.96 1.30-238.42L1.30-238.42Q3.04-271.43 23.67-289.45Q44.30-307.47 78.61-307.47L78.61-307.47Q110.31-307.47 130.29-290.75Q150.26-274.03 154.61-241.46L154.61-241.46Q156.78-228.43 156.78-214.10L156.78-214.10ZM104.66-177.19Q106.40-192.39 106.40-206.72L106.40-206.72Q106.40-219.75 105.10-235.82L105.10-235.82Q100.32-264.48 79.04-264.48L79.04-264.48Q68.18-264.48 61.23-256.66Q54.29-248.85 52.11-234.51L52.11-234.51Q51.25-224.09 51.25-206.72L51.25-206.72Q51.25-190.65 53.42-175.89L53.42-175.89Q55.59-163.73 62.32-157.21Q69.05-150.70 79.04-150.70L79.04-150.70Q89.46-150.70 96.19-157.43Q102.93-164.16 104.66-177.19L104.66-177.19Z","w":157.21,"grab":[142,-200]},":":{"d":"M30.83-193.04Q17.37-193.04 8.69-201.73Q0-210.41 0-223.87L0-223.87Q0-237.34 8.69-246.02Q17.37-254.71 30.83-254.71L30.83-254.71Q44.30-254.71 52.77-246.02Q61.23-237.34 61.23-223.87L61.23-223.87Q61.23-210.41 52.55-201.73Q43.86-193.04 30.83-193.04L30.83-193.04ZM30.83-49.29Q17.37-49.29 8.69-57.98Q0-66.66 0-80.13L0-80.13Q0-93.59 8.69-102.27Q17.37-110.96 30.83-110.96L30.83-110.96Q44.30-110.96 52.77-102.27Q61.23-93.59 61.23-80.13L61.23-80.13Q61.23-66.66 52.55-57.98Q43.86-49.29 30.83-49.29L30.83-49.29Z","w":61.23,"grab":[46,-218]}};
// The heron. The neck, head and bill are one spine of fixed length: a pose is only the heading of that spine at seven places (degrees, 90 = up, 180 = left),
// so every pose between two poses is again one smooth curve and nothing can stretch or show a joint.
const RAD = Math.PI / 180, lerp = (a: number, b: number, t: number) => a + (b - a) * t, NECK = 300, TURN = 46, HEAD = 46, BILL = 90, SPAN = NECK + TURN + HEAD + BILL;
const ROOT: Pt = [966, 372], HIP: Pt = [1012, 452];
const AT = [0, 62, 124, 186, 248, NECK]; // where along the neck the first six headings sit; the seventh is the head and bill, dead straight
const POSE = { tall: [132, 126, 110, 92, 79, 74, 190], coil: [158.3, 167.4, 126.9, 60, 34.8, 51.4, 187.2], sleep: [95, 95, 95, 104, 112, 120, 198], still: [136, 137, 115, 82, 66, 68, 189] }, LEAN = -6;
// the lift: [height of the bill tip, seven headings]. The bend slides up the neck to the nape as the head rises.
const CARRY = [[500, 89.3, 75.9, 112.5, 228.8, 259.2, 226.2, 235.7], [360, 86.4, 52, 70.8, 139.9, 193.3, 224.6, 227.4], [290, 96.4, 88.6, 74.3, 98, 162.7, 202, 235.5], [220, 127.7, 88.1, 56.5, 81.2, 134.9, 177, 216.6], [155, 133.6, 134.6, 72.8, 61.7, 90.6, 117.3, 204.4]];
const cubic = (xs: number[], ys: number[]) => { // natural spline through the headings
  const n = xs.length, h: number[] = [], a: number[] = [], l = [1], m = [0], z = [0], c: number[] = Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) h[i] = xs[i + 1] - xs[i];
  for (let i = 1; i < n - 1; i++) { a[i] = 3 * ((ys[i + 1] - ys[i]) / h[i] - (ys[i] - ys[i - 1]) / h[i - 1]); l[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * m[i - 1]; m[i] = h[i] / l[i]; z[i] = (a[i] - h[i - 1] * z[i - 1]) / l[i]; }
  for (let i = n - 2; i > 0; i--) c[i] = z[i] - m[i] * c[i + 1];
  return (x: number) => { let i = 0; while (i < n - 2 && x > xs[i + 1]) i++; const d = x - xs[i]; return ys[i] + d * ((ys[i + 1] - ys[i]) / h[i] - h[i] * (c[i + 1] + 2 * c[i]) / 3 + d * (c[i] + d * (c[i + 1] - c[i]) / (3 * h[i]))); };
};
const ease01 = (x: number) => x * x * x * (x * (6 * x - 15) + 10);
const spin = ([x, y]: Pt, a: number, [ox, oy]: Pt = HIP): Pt => { const c = Math.cos(a * RAD), s = Math.sin(a * RAD); return [ox + (x - ox) * c - (y - oy) * s, oy + (x - ox) * s + (y - oy) * c]; };
const STEP = 2, spine = (k: number[], lean = 0) => {
  const f = cubic(AT, k.slice(0, 6)), end = k[5], head = k[6];
  let [x, y] = spin(ROOT, lean);
  const P: Spine = [];
  for (let s = 0; s <= SPAN; s += STEP) { const q = s + STEP / 2, v = (q: number) => (q < NECK ? f(q) : q < NECK + TURN ? lerp(end, head, ease01((q - NECK) / TURN)) : head), a = v(s) * RAD; P.push([x, y, a]); const b = v(q) * RAD; x += STEP * Math.cos(b); y -= STEP * Math.sin(b); }
  return P;
};
const tipOf = (k: number[], lean: number) => spine(k, lean).at(-1)!;
// half widths along the spine: [s, back or crown side, throat side]
const W = [[0, 50, 50], [50, 36, 37], [105, 22, 25], [170, 16, 17.5], [240, 13.5, 14], [NECK, 13, 13.5], [NECK + 30, 15.5, 14.5], [NECK + TURN + 8, 17, 15], [NECK + TURN + 30, 14, 12.5], [NECK + TURN + HEAD, 8.5, 8.5]];
const back = cubic(W.map((r) => r[0]), W.map((r) => r[1])), throat = cubic(W.map((r) => r[0]), W.map((r) => r[2]));
const off = ([x, y, a]: number[], d: number): Pt => [x + d * Math.sin(a), y + d * Math.cos(a)]; // d > 0: the back of the neck and the crown
const path = (p: number[][]) => "M" + p.map(([x, y]) => x.toFixed(2) + " " + y.toFixed(2)).join("L") + "Z";
const local = (P: Spine, s: number) => { const [x, y, a] = P[Math.round(s / STEP)], c = Math.cos(a), n = Math.sin(a); return (u: number, v: number) => `${(x + u * c + v * n).toFixed(2)} ${(y - u * n + v * c).toFixed(2)}`; }; // u along the bill, v up over the crown
const BODY = "M950 380C938 326 946 274 984 269C1022 266 1062 306 1090 356C1114 400 1131 452 1146 518C1106 500 1072 482 1040 464C1030 486 1024 502 1020 518L1009 518C1007 502 1000 486 988 472C968 450 958 412 950 380Z";
const WING = "M1147 521C1114 482 1072 468 1038 440C1010 416 996 382 996 338C978 380 980 422 1004 446C1038 478 1092 498 1147 521Z";
const leg = (x: number, y: number, kx: number, ky: number, fx: number, fy: number, w: number) => `M${x - w} ${y}L${kx - w - .6} ${ky}L${fx - w} ${fy - 5}L${fx - 34} ${fy - 2}L${fx - 36} ${fy}L${fx + 17} ${fy}L${fx + 17} ${fy - 2}L${fx + w} ${fy - 6}L${kx + w + 1.6} ${ky + 2}L${kx + w + 1.4} ${ky - 5}L${x + w} ${y}Z`;
const LEGS = (g: number, lean: number) => [leg(...spin([1014, 500], lean), 1021, 582, 1008, g, 3.2), leg(...spin([1027, 470], lean), 1046, 570, 1040, g, 3)];
// asleep: the neck is folded away, the head lies on the shoulders and the bill on the breast
const DOZE = "M972 250.8C1004 250 1046 286 1071 332L1060 430L988 472C956 464 928 450 910 424C894 400 889 372 894 336C900 300 925 274 962 262Z", HEADAT: Pt = [832, 312];
// open = degrees between the mandibles. Returns flat planes back to front: [ink name, path]; the bill is last so it can lie over what it holds.
const planes = (k: number[], { lean = 0, open = 0, ground = 700, doze = false } = {}) => {
  const P = spine(k, lean);
  if (doze) { const t = P.at(-1)!, dx = HEADAT[0] - t[0], dy = HEADAT[1] - t[1]; P.forEach((p) => { p[0] += dx; p[1] += dy; }); }
  const n = (NECK + TURN + HEAD) / STEP, N = P.slice(0, n + 1), h = local(P, NECK + TURN + 14), b = local(P, NECK + TURN + HEAD);
  const neck = path([...N.map((p, i) => off(p, back(i * STEP))), ...N.slice(84 / STEP).map((p, i) => off(p, -throat(84 + i * STEP))).reverse(), P[0]]), t = Math.tan(open / 2 * RAD) * BILL;
  // the breast is redrawn from the throat to the belly in every pose, so neck and body share one line
  const s0 = 84 / STEP, T = off(P[s0], -throat(84)), T2 = off(P[s0 + 1], -throat(84 + STEP)), bt = Math.atan2(T2[1] - T[1], T[0] - T2[0]), belly = spin([988, 472], lean), c1 = [T[0] + 66 * Math.cos(bt), T[1] - 66 * Math.sin(bt)], c2 = spin([926, 436], lean), breast = "M" + [T, c1, c2, belly, spin([1010, 372], lean), P[s0]].map((p, i) => (i === 1 ? "C" : i === 4 ? "L" : "") + p[0].toFixed(2) + " " + p[1].toFixed(2)).join(" ") + "Z";
  const a0 = (NECK + 22) / STEP, a1 = (NECK + TURN + 26) / STEP, band = N.slice(a0, a1 + 1), m = band.length - 1, edge = (f: (q: number, s: number) => number) => band.map((p, i) => off(p, f(i / m, (a0 + i) * STEP))), top = edge((q, s) => back(s) + .8), low = edge((q, s) => back(s) * (.12 + .85 * q ** 2 + .5 * (1 - q) ** 3)), fa = band[0][2], go = (o: number[], d: number, r: number): Pt => [o[0] + r * Math.cos(fa + Math.PI + d * RAD), o[1] - r * Math.sin(fa + Math.PI + d * RAD)];
  const q2 = (A: number[], B: number[], C: number[]) => Array.from({ length: 14 }, (_, i) => { const t = (i + 1) / 14, u = 1 - t; return [0, 1].map((j) => u * u * A[j] + 2 * u * t * B[j] + t * t * C[j]); }), end = [top[0][0] + 25, top[0][1] + 60];
  const plume = path([...top.reverse(), ...q2(top.at(-1)!, go(top.at(-1)!, 2, 30), end), ...q2(end, go(low[0], 2, 30), low[0]), ...low]), e = h(21, 1).split(" ");
  const upper = `M${b(-1, 8.5)}L${b(BILL, t)}L${b(-5, -.6)}Z`, lower = `M${b(-5, .6)}L${b(BILL - 2, -t)}L${b(-1, -8.5)}Z`;
  return { body: BODY, wing: WING, legs: LEGS(ground, lean), neck: doze ? path([...N.slice(a0 - 4).map((p, i) => off(p, back((a0 - 4 + i) * STEP))), ...N.slice(a0 - 4).map((p, i) => off(p, -throat((a0 - 4 + i) * STEP))).reverse()]) : neck, breast: doze ? DOZE : breast, plume, eye: [+e[0], +e[1], 3.6] as const, upper, lower, lean };
};

// The picture: a time and a heron on one line.
const LINE = 700, HIGH = 304, EDGE = 815, CELL = 176, GAP = 22;
export const INK: Record<"day" | "night", Ink> = { day: { ground: "#bd2a17", pale: "#f5efe2", black: "#14100d", bird: "#f5efe2", line: "#f5efe2" }, night: { ground: "#050202", pale: "#7c4132", black: "#050202", bird: "#331a14", line: "#8e4c3b" } };
const bez = (x1: number, y1: number, x2: number, y2: number) => (x: number) => { if (x <= 0) return 0; if (x >= 1) return 1; let a = 0, b = 1, t = x; for (let i = 0; i < 30; i++) { t = (a + b) / 2; if (3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 < x) a = t; else b = t; } return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3; };
const EASE = bez(.7, 0, .15, 1), RISE = EASE, clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const MS = 1450, HIT = 240, DRAW = 170, LIFT = 880, NEW = [410, 385], DUSK = 4000; // ms: the strike lands, the old minutes are gone, the new ones [start, length], day to night
const late = (S: LiveState) => S.night;
// where every digit stands. Minutes have fixed cells, so nothing shifts when only they change; the hour runs up to the colon.
export const plan = (h: string, m: string) => {
  const out: Glyph[] = [];
  let x = EDGE - CELL;
  for (const [i, ch] of [[1, m[1]], [0, m[0]]] as const) { out.unshift({ ch, x: x + (CELL - DIGITS[ch].w) * (m === "11" && i ? 0 : .5), part: "m" }); x -= CELL + GAP; }
  x += CELL + GAP;
  for (const ch of ":" + [...h].reverse().join("")) { x -= GAP + DIGITS[ch].w; out.unshift({ ch, x, part: "h" }); }
  return out;
};
const holdAt = (m: string): Pt => { const e = plan("1", m).at(-1)!, [x, y] = DIGITS[e.ch].grab; return [e.x + x, LINE + y]; };

// Put the tip of the bill on a point with the least change to a pose (the bill keeps its heading).
const reach = (guess: number[], aim: number[], lean: number) => {
  const k = guess.slice();
  for (let n = 0; n < 8; n++) {
    const t = tipOf(k, lean), e = [aim[0] - t[0], aim[1] - t[1]];
    if (Math.hypot(...e) < .02) break;
    const J: Pt[] = [];
    for (let i = 0; i < 6; i++) { const q = k.slice(); q[i] += .5; const u = tipOf(q, lean); J.push([(u[0] - t[0]) * 2, (u[1] - t[1]) * 2]); }
    const a = J.reduce((s, v) => s + v[0] * v[0], 1e-6), b = J.reduce((s, v) => s + v[0] * v[1], 0), c = J.reduce((s, v) => s + v[1] * v[1], 1e-6), D = a * c - b * b, p = (c * e[0] - b * e[1]) / D, r = (a * e[1] - b * e[0]) / D, g = Math.min(1, 14 / Math.max(...J.map((v) => Math.abs(v[0] * p + v[1] * r))));
    J.forEach((v, i) => { k[i] += g * (v[0] * p + v[1] * r); });
  }
  return k;
};
const mixed = (a: number[], b: number[], t: number) => a.map((v, i) => lerp(v, b[i], t));
const TALL = tipOf(POSE.tall, 0), ladder = [...CARRY.map((r) => r.slice()), [TALL[1], ...POSE.tall]].reverse(), rungs = POSE.tall.map((_, i) => cubic(ladder.map((r) => r[0]), ladder.map((r) => r[i + 1])));
const carry = (y: number) => rungs.map((f) => f(clamp(y, TALL[1], 540))), leanAt = (y: number) => LEAN * ease01(clamp((y - TALL[1]) / 360));
// the sink is paced by the distance the bill travels, so it never speeds up
const sink = [0];
for (let i = 1, a = TALL; i <= 60; i++) { const b = tipOf(mixed(POSE.tall, POSE.coil, i / 60), 0); sink[i] = sink[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]); a = b; }
const rest = (sec: number) => { const d = clamp((sec - MS / 1000) / (60 - MS / 1000)) * sink[60]; let i = 1; while (i < 60 && sink[i] < d) i++; return mixed(POSE.tall, POSE.coil, (i - 1 + (d - sink[i - 1]) / (sink[i] - sink[i - 1])) / 60); };
const OFF = 195; // px the minutes have climbed when the bill lets go
const climb = (t: number, out: number) => out * EASE((t - HIT) / LIFT), DEEP = HIGH + 16, rise = (t: number) => DEEP - DEEP * RISE((t - NEW[0]) / NEW[1]);
const act = (t: number, m: string, out: number): Bird => {
  const hold = holdAt(m), coil = tipOf(POSE.coil, 0);
  if (t < HIT) { const q = EASE(t / HIT), y = lerp(coil[1], hold[1], q), lean = leanAt(y) * q; return { k: reach(mixed(POSE.coil, carry(y), ease01(clamp(t / DRAW))), [lerp(coil[0], hold[0], q), y], lean), lean, open: 14 * Math.sin(Math.PI * clamp(t / HIT)) + 6 * q }; }
  // the bill rides the minutes up, lets go, and slows into its first pose while they fly on
  let a = HIT, b = HIT + LIFT;
  for (let i = 0; i < 24; i++) { const c = (a + b) / 2; if (climb(c, out) < OFF) a = c; else b = c; }
  const go = a, v = climb(go, out) - climb(go - 1, out), from = hold[1] - OFF, T = 2.6 * (from - TALL[1]) / v, u = clamp((t - go) / T), u2 = u * u, u3 = u2 * u, held = t < go;
  const y = held ? hold[1] - climb(t, out) : (2 * u3 - 3 * u2 + 1) * from - (u3 - 2 * u2 + u) * v * T + (3 * u2 - 2 * u3) * TALL[1], lean = leanAt(y);
  return { k: reach(carry(y), [lerp(hold[0], TALL[0], 3 * u2 - 2 * u3), y], lean), lean, held, open: 6 + (held ? 0 : 8 * Math.sin(Math.PI * u) - 6 * u) };
};

// Everything on the wall, back to front; `low` is clipped at the ground line.
const scene = (S: LiveState, t = Infinity, P: LiveState | null = null) => {
  const view = S.view, night = late(S), still = S.calm || night || !P || late(P), A = night ? INK.night : INK.day, out: Placed[] = [], moving = !still && t < MS;
  const row = plan(S.h, S.m), put = (list: Glyph[], dy: number, low?: boolean) => list.forEach((e) => out.push({ d: DIGITS[e.ch].d, x: e.x, y: LINE + dy, fill: A.pale, low, ch: e.ch }));
  if (moving) {
    const away = LINE - view[1] + 10, whole = P!.h !== S.h, goes = (e: Glyph) => whole || e.part === "m", dy = climb(t, away);
    put(row.filter((e) => !goes(e)), 0);
    if (dy < away) put(plan(P!.h, P!.m).filter(goes), -dy);
    const r = rise(t);
    if (r < DEEP) put(row.filter(goes), r, true);
    return { ink: A, out, bird: act(t, P!.m, away) };
  }
  put(row, 0);
  const bird: Bird = night ? { k: POSE.sleep, lean: 0, asleep: true } : { k: S.calm ? POSE.still : rest(S.sec), lean: 0 };
  return { ink: A, out, bird };
};

const shapes: Record<string, Path2D> = {}, keep = (d: string) => (shapes[d] ||= new Path2D(d)); // the parts that never change: digits, body, wing
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), blend = (a: string, b: string, t: number) => { const A = hex(a), B = hex(b); return "#" + A.map((v, i) => Math.round(lerp(v, B[i], t)).toString(16).padStart(2, "0")).join(""); };
const line = (S: LiveState) => [S.date, [S.temp, S.sky && S.sky[0].toUpperCase() + S.sky.slice(1)].filter(Boolean).join(" ")].filter(Boolean).join("   ");
// At 22:00 and 5:00 the wall changes light over 4 s; the bird fades into it and comes back in its other pose.
const turn = (S: LiveState, P: LiveState | null, t: number) => {
  if (!P || late(P) === late(S)) return null;
  const q = clamp(t / DUSK), e = q * q * (3 - 2 * q), A = late(P) ? INK.night : INK.day, B = late(S) ? INK.night : INK.day, ground = blend(A.ground, B.ground, e), pale = blend(A.pale, B.pale, e), X = e < .5 ? A : B, f = Math.abs(2 * e - 1);
  return { ground, pale, line: blend(A.line, B.line, e), bird: blend(ground, X.bird, f), black: blend(ground, X.black, f), old: e < .5 };
};
const heron = (c: CanvasRenderingContext2D, b: Bird, ink: Omit<Ink, "ground" | "pale" | "line">, jaw?: boolean) => {
  const p = planes(b.k, { lean: b.lean, open: b.open || 0, ground: LINE, doze: b.asleep }), fill = (d: string, s: string, fixed?: boolean) => { c.fillStyle = s; c.fill(fixed ? keep(d) : new Path2D(d)); }, leant = (d: string, s: string) => { c.save(); c.translate(...HIP); c.rotate(b.lean * RAD); c.translate(-HIP[0], -HIP[1]); fill(d, s, true); c.restore(); };
  if (jaw) return fill(p.lower, ink.black); // under the minutes, so the bill holds them
  p.legs.slice(0, b.asleep ? 1 : 2).forEach((d) => fill(d, b.asleep ? ink.bird : ink.black));
  leant(p.body, ink.bird);
  fill(p.breast, ink.bird);
  fill(p.neck, ink.bird);
  leant(p.wing, ink.black);
  if (!b.asleep) fill(p.plume, ink.black);
  if (!b.asleep) { c.fillStyle = ink.black; c.beginPath(); c.arc(...p.eye, 0, 7); c.fill(); }
  if (!b.held) fill(p.lower, b.asleep ? ink.bird : ink.black);
  fill(p.upper, b.asleep ? ink.bird : ink.black);
};
/** `t` = ms since the minute changed; `P` = the minute before, while `t` matters. */
export const draw = (c: CanvasRenderingContext2D, S: LiveState, t = Infinity, P: LiveState | null = null, family = "sans-serif") => {
  const v = S.view, s = scene(S, t, P), T = turn(S, P, t), ink = T || s.ink;
  c.fillStyle = ink.ground;
  c.fillRect(v[0], v[1], v[2] - v[0], v[3] - v[1]);
  if (s.bird.held) heron(c, s.bird, ink, true);
  for (const e of s.out) { c.save(); if (e.low) { c.beginPath(); c.rect(v[0], v[1], v[2] - v[0], LINE + 6 - v[1]); c.clip(); } c.translate(e.x, e.y); c.fillStyle = ink.pale; c.fill(keep(DIGITS[e.ch].d)); c.restore(); }
  c.font = `600 28px ${family}`;
  c.fillStyle = ink.line;
  c.textAlign = "right";
  c.textBaseline = "alphabetic";
  c.fillText(line(S), EDGE - 4, 758);
  heron(c, T ? scene({ ...(T.old ? P! : S), sec: T.old ? 60 : 0 }).bird : s.bird, ink);
};

/** The digits as one line for the board and 10 pm: the same outlines, cap line to baseline. */
const flat: FaceBase["flat"] = (h, m): FlatLayout => {
  const row = plan(h, m), x = row[0].x, last = row.at(-1)!;
  // FlatClock's translate(-50 -150) is cancelled here.
  return { box: [x, LINE - HIGH, last.x + DIGITS[last.ch].w - x, HIGH], cap: HIGH, stroke: 0, filled: true, glyphs: row.map((e) => ({ d: DIGITS[e.ch].d, x: e.x + 50, y: LINE + 150, sx: 1, sy: 1 })), dots: [] };
};
const digitBox: FaceBase["digitBox"] = (day) => flat(day.h, day.m).box;

export function heronFace(family: string): LiveFace {
  return {
    adminInk: "#b9644f",
    flat,
    digitBox,
    mount: (io: SceneIo) =>
      liveScene(io, {
        draw: (g, S, t, P) => draw(g, S, t, P, family),
        // The dusk, or the strike; a still bird swaps in one frame.
        span: (S, P) => (S.calm ? 0 : late(S) !== late(P) ? DUSK : S.night ? 0 : MS),
        next: (S) => (S.night || S.calm ? Infinity : 66),
        digitBox,
      }),
  };
}
