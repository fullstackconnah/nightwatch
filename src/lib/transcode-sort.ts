import type { TranscodeStream } from "./types/transcode.ts";

export function sortRank(s: TranscodeStream): number {
  if (s.isVideoTranscode) return 0;
  if (s.isAudioTranscode) return 1; // before the playMethod check: a known audio-only transcode also has playMethod Transcode
  if (s.playMethod === "Transcode") return 0; // TranscodingInfo not arrived yet: kind unknown, so it may be a video transcode
  return 2;
}

/**
 * Video transcodes and starting transcodes (TranscodingInfo not arrived yet)
 * first, then audio-only, then direct play: video transcodes
 * are the case most likely to be a silent CPU fallback, i.e. the failure this
 * widget exists to surface, so they sort to the top. Array#sort is stable in
 * every JS engine this app targets, so equal ranks keep Jellyfin's own order.
 */
export function sortStreams(streams: TranscodeStream[]): TranscodeStream[] {
  return [...streams].sort((a, b) => sortRank(a) - sortRank(b));
}
