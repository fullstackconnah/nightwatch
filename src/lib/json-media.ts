/** True for a `Content-Type` of application/json, ignoring case and parameters such as `; charset=utf-8`. */
export function isJsonMedia(contentType: string | null | undefined): boolean {
  return /^\s*application\/json\s*(;|$)/i.test(contentType ?? "");
}
