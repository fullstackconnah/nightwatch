// nvidia-smi failure classification, split out of gpu.ts so node:test can load it.
import type { GpuUnavailableReason } from "@/lib/types/gpu";

interface ExecFileError extends Error {
  code?: string | number;
  stdout?: string;
  stderr?: string;
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t) return t;
  }
  return "";
}

/** First non-empty trimmed line of stderr, falling back to the error message,
 * truncated to 200 chars. Rendered verbatim to the user — no editorializing. */
function extractDetail(stderr: string, fallbackMessage: string): string {
  const line = firstNonEmptyLine(stderr) || fallbackMessage.trim();
  return line.length > 200 ? line.slice(0, 200) : line;
}

export function classifyFailure(err: unknown): { reason: GpuUnavailableReason; detail: string } {
  const e = err as ExecFileError;
  const stderr = e?.stderr ?? "";
  const stdout = e?.stdout ?? "";
  const message = e?.message ?? "";
  const combined = `${stderr}\n${stdout}`;
  const detail = extractDetail(stderr, message);

  if (e?.code === "ENOENT" || /is not recognized|command not found|no such file or directory/i.test(message)) {
    return { reason: "no-binary", detail };
  }
  if (combined.includes("Driver/library version mismatch")) {
    return { reason: "driver-mismatch", detail };
  }
  if (combined.includes("No devices were found") || combined.includes("NVIDIA-SMI has failed")) {
    return { reason: "no-device", detail };
  }
  // An unsupported field (nvidia-smi rejects the whole --query-gpu request), a timeout, unparseable
  // output or anything else uncategorized: "error", with nvidia-smi's own first stderr line as the detail
  // (it names the offending field).
  return { reason: "error", detail };
}
