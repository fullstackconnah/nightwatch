/** The manager's own UPLOAD_MAX_BYTES. Client-safe: the upload form and the upload route share it. */
export const PACK_MAX_BYTES = 2 * 1024 ** 3;

/** The first reason a chosen file cannot be uploaded, or null. The server stays the real gate. */
export function uploadFileError(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith(".zip")) return "Choose a .zip modpack file.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > PACK_MAX_BYTES) return "This file is over the 2 GB limit.";
  return null;
}
