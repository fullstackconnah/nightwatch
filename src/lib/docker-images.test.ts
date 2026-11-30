import { test } from "node:test";
import assert from "node:assert/strict";
import { mapImages, removeImageTags, removeTagOptions } from "./docker-images.ts";

test("H199-1: three tags are removed one by one, by name, results joined", async () => {
  const seen: string[] = [];
  const out = await removeImageTags(["a:1", "a:2", "a:3"], async (ref) => {
    seen.push(ref);
    return ref === "a:3" ? [{ Untagged: ref }, { Deleted: "sha256:abc" }] : [{ Untagged: ref }];
  });
  assert.deepEqual(seen, ["a:1", "a:2", "a:3"]);
  assert.deepEqual(out.map((d) => d.Deleted || d.Untagged), ["a:1", "a:2", "a:3", "sha256:abc"]);
});

test("H199-1: one tag is one removal", async () => {
  const seen: string[] = [];
  await removeImageTags(["only:1"], async (ref) => (seen.push(ref), undefined));
  assert.deepEqual(seen, ["only:1"]);
});

test("H199-1: a failure on tag 2 stops the loop and reports how many were removed", async () => {
  const seen: string[] = [];
  await assert.rejects(
    removeImageTags(["a:1", "a:2", "a:3"], async (ref) => {
      seen.push(ref);
      if (ref === "a:2") throw Object.assign(new Error("boom"), { statusCode: 409 });
      return [];
    }),
    (e: { removedTags?: number; totalTags?: number; statusCode?: number }) =>
      e.removedTags === 1 && e.totalTags === 3 && e.statusCode === 409,
  );
  assert.deepEqual(seen, ["a:1", "a:2"]);
});

test("H199-1: a failure on the first tag rethrows the original error untouched", async () => {
  const orig = Object.assign(new Error("nope"), { statusCode: 409 });
  await assert.rejects(removeImageTags(["a:1", "a:2"], async () => { throw orig; }), (e) => e === orig);
});

test("H199-7: image list maps owners, drops <none>:<none> and sorts newest first", () => {
  const images = [
    { Id: "sha256:old", RepoTags: ["x:1"], Size: 1, Created: 100 },
    { Id: "sha256:dang", RepoTags: ["<none>:<none>"], Size: 2, Created: 300 },
    { Id: "sha256:new", RepoTags: null, Size: 3, Created: 200, Labels: { "com.docker.compose.project": "stk" } },
  ];
  const containers = [
    { Id: "c1".padEnd(20, "0"), ImageID: "sha256:old", Names: ["/web"] },
    { Id: "c2".padEnd(20, "0"), ImageID: "sha256:old", Names: [] },
  ];
  const out = mapImages(images, containers);
  assert.deepEqual(out.map((i) => i.id), ["sha256:dang", "sha256:new", "sha256:old"]);
  assert.deepEqual(out[0].tags, []);
  assert.deepEqual(out[1].tags, []);
  assert.equal(out[1].stack, "stk");
  assert.deepEqual(out[2].usedBy, ["web", "c2".padEnd(12, "0")]); // an unnamed container shows its 12-char id
  assert.equal(out[2].inUse, true);
  assert.equal(out[0].inUse, false);
});

test("H199-1: host:port tags reach the remover unchanged", async () => {
  const seen: string[] = [];
  await removeImageTags(["reg.local:5000/app:1", "a:2"], async (ref) => (seen.push(ref), undefined));
  assert.deepEqual(seen, ["reg.local:5000/app:1", "a:2"]);
});

test("H199-1: tag removal options never force", () => {
  assert.equal("force" in removeTagOptions, false);
});
