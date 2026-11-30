/** Frame demuxer for the streaming log pipeline; split from log-stream.ts so node:test can load it without dockerode. */
import { StringDecoder } from "node:string_decoder";
import { classifyLevel } from "@/lib/log-levels";
import { splitLines } from "@/lib/log-split";
import { readIdPrefix } from "@/lib/log-reconnect";
import type { LogLine, LogStream } from "@/lib/types/log";

export type OnLine = (line: LogLine) => void;

export interface LogDemuxer {
  push(chunk: Buffer): void;
  flush(): void;
}

/**
 * Streaming counterpart to docker.ts's private one-shot `demuxLogs()`. Exported
 * specifically so it can be unit-tested directly.
 *
 * Docker multiplexes non-TTY container output as: 1 byte stream type (0=stdin,
 * 1=stdout, 2=stderr), 3 zero bytes, 4-byte big-endian payload length, then the
 * payload. Frames may split across arbitrary `push()` boundaries — mid-header,
 * mid-payload, or between frames — so this accumulates a Buffer and only
 * consumes complete frames. A single frame split across three separate push()
 * calls produces byte-identical output to one whole push().
 */
export function createLogDemuxer(
  container: string,
  onLine: OnLine,
  /**
   * Which read this demuxer serves: `"s"` for the one-shot scrollback, `"r"` for a
   * resume replay, `"l"` for the follow stream. With readIdPrefix it makes the ids
   * unique per read, and that is load-bearing.
   *
   * Every container gets several demuxers per session (seed, each replay, each
   * live feed after a reconnect) and each closes over its own `seq` starting at
   * 0, so without a per-read prefix the first live line's id was byte-equal
   * to the first seeded line's. The console records seeded ids so scrollback does
   * not animate — which meant the first 200 live lines per container were treated
   * as already seen and never animated or announced, on top of React reconciling
   * duplicate keys. At this host's ~17 lines/min no sitting ever reached live
   * line 200, so the arrival moment was dead in practice.
   */
  source: "s" | "r" | "l",
): LogDemuxer {
  const prefix = readIdPrefix(source);
  // Annotated: Buffer.alloc infers the narrower Buffer<ArrayBuffer>, while
  // Buffer.concat below returns Buffer<ArrayBufferLike>, and the two do not
  // assign to each other under @types/node 22.
  let buf: Buffer = Buffer.alloc(0);
  let seq = 0;
  // null = not yet determined, true = raw-text mode, false = framed mode. Determined
  // once from the very first byte seen and never revisited.
  let rawMode: boolean | null = null;
  // Per-stream partial-line accumulators: a frame's payload may end mid-line, with
  // the remainder arriving in a later frame.
  const partial: Record<LogStream, string> = { stdout: "", stderr: "" };
  // One decoder per stream: a multibyte character can straddle two payloads or chunks.
  const decoders: Record<LogStream, StringDecoder> = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };

  function emitLine(stream: LogStream, raw: string) {
    if (raw.length === 0) return; // bare "\n" — not a real line

    // Docker's timestamp prefix is everything up to the first space (RFC3339Nano).
    // On an unparseable prefix (or no space at all), keep the WHOLE line as text
    // and fall back to Date.now() rather than guess.
    const spaceIdx = raw.indexOf(" ");
    let ts: number | null = null;
    let text = raw;
    if (spaceIdx > 0) {
      const parsed = Date.parse(raw.slice(0, spaceIdx));
      if (!Number.isNaN(parsed)) {
        ts = parsed;
        text = raw.slice(spaceIdx + 1);
      }
    }
    if (ts === null) ts = Date.now();

    onLine({
      id: `${container}:${prefix}${seq++}`,
      container,
      ts,
      stream,
      level: classifyLevel(text),
      text,
    });
  }

  function feedText(stream: LogStream, chunkText: string) {
    const { lines, rest } = splitLines(partial[stream] + chunkText);
    partial[stream] = rest;
    for (const line of lines) emitLine(stream, line);
  }

  function push(chunk: Buffer) {
    if (chunk.length > 0) {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    }
    if (buf.length === 0) return;

    if (rawMode === null) {
      // Defer the decision until four bytes are in hand: a first chunk of one or
      // two bytes carries no evidence either way, and guessing from it would read
      // framed output as raw text for the life of the stream.
      if (buf.length < 4) return;
      // Validate the whole header shape, not just the type byte — a docker frame
      // header is one type byte followed by three zeros, which is what the
      // one-shot demuxer in docker.ts checks too.
      const type = buf[0];
      const framed =
        (type === 0 || type === 1 || type === 2) &&
        buf[1] === 0 &&
        buf[2] === 0 &&
        buf[3] === 0;
      rawMode = !framed;
    }

    if (rawMode) {
      // No container on this host is TTY — this path exists for a TTY container on
      // some other host, so the code isn't silently wrong there.
      feedText("stdout", decoders.stdout.write(buf));
      buf = Buffer.alloc(0);
      return;
    }

    while (buf.length >= 8) {
      const type = buf[0];
      const len = buf.readUInt32BE(4);
      if (buf.length < 8 + len) break; // incomplete frame — wait for more data
      const payload = buf.subarray(8, 8 + len);
      const stream = type === 2 ? "stderr" : "stdout";
      feedText(stream, decoders[stream].write(payload));
      buf = buf.subarray(8 + len);
    }
  }

  function flush() {
    // Fewer than four bytes in total never settled raw versus framed: read them as raw text.
    if (rawMode === null && buf.length > 0) {
      feedText("stdout", decoders.stdout.write(buf));
      buf = Buffer.alloc(0);
    }
    for (const stream of ["stdout", "stderr"] as const) feedText(stream, decoders[stream].end());
    for (const stream of ["stdout", "stderr"] as const) {
      if (partial[stream].length === 0) continue;
      const trailing = partial[stream];
      partial[stream] = "";
      emitLine(stream, trailing.endsWith("\r") ? trailing.slice(0, -1) : trailing);
    }
  }

  return { push, flush };
}
