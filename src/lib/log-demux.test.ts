import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

// The demuxer imports through "@/", which node does not resolve; map it onto src/.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(pathToFileURL(resolve("src", specifier.slice(2) + ".ts")).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const { createLogDemuxer } = await import("./log-demux.ts");

const frame = (type: number, payload: Buffer) => {
  const head = Buffer.alloc(8);
  head[0] = type;
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
};
const collect = () => {
  const out: string[] = [];
  return { out, d: createLogDemuxer("c", (l) => out.push(l.text), "l") };
};

describe("createLogDemuxer", () => {
  it("keeps a multibyte character split across two framed payloads", () => {
    const { out, d } = collect();
    d.push(frame(1, Buffer.concat([Buffer.from("caf"), Buffer.from([0xc3])])));
    d.push(frame(1, Buffer.from([0xa9, 0x0a])));
    d.flush();
    assert.deepEqual(out, ["café"]);
  });

  it("keeps a multibyte character split across two raw chunks", () => {
    const { out, d } = collect();
    d.push(Buffer.from("hello caf"));
    d.push(Buffer.from([0xc3]));
    d.push(Buffer.from([0xa9, 0x0a]));
    d.flush();
    assert.deepEqual(out, ["hello café"]);
  });

  it("emits the bytes of a stream that ends before four bytes arrive", () => {
    const { out, d } = collect();
    d.push(Buffer.from("ok"));
    d.flush();
    assert.deepEqual(out, ["ok"]);
  });
});
