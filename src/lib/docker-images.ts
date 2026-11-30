// Pure image helpers, split out of docker.ts and the images route so node:test can load them (no "@/" imports).

export type RemoveEntry = { Untagged?: string; Deleted?: string };

/** Thrown when removing tag by tag fails after at least one tag was already removed. */
export interface PartialRemoveError extends Error {
  statusCode?: number;
  removedTags: number;
  totalTags: number;
}

/** Options for each tag removal: deliberately empty, never `force`. */
export const removeTagOptions: Record<string, never> = {};

/**
 * An image with several tags can't be removed by id (Docker answers 409), so each tag
 * is removed by name, never forced: removing a tag only untags, and removing the last
 * one deletes the image (or Docker refuses it if a container started using it).
 * A failure after the first tag throws a PartialRemoveError so the caller can say the image is still there.
 */
export async function removeImageTags(tags: string[], removeRef: (ref: string) => Promise<unknown>): Promise<RemoveEntry[]> {
  const entries: RemoveEntry[] = [];
  for (const [i, tag] of tags.entries()) {
    try {
      const res = (await removeRef(tag)) as RemoveEntry[] | undefined;
      entries.push(...(res ?? []));
    } catch (e) {
      if (i === 0) throw e;
      const err = new Error(e instanceof Error ? e.message : String(e)) as PartialRemoveError;
      err.statusCode = (e as { statusCode?: number }).statusCode;
      err.removedTags = i;
      err.totalTags = tags.length;
      throw err;
    }
  }
  return entries;
}

export interface ImageSummaryLike {
  Id: string;
  RepoTags?: string[] | null;
  Size: number;
  Created: number;
  Labels?: Record<string, string> | null;
}
export interface ContainerOwnerLike {
  Id: string;
  ImageID: string;
  Names?: string[];
}

/** The /api/docker/images list: named owners per image, "<none>:<none>" tags dropped, newest first. */
export function mapImages(images: ImageSummaryLike[], containers: ContainerOwnerLike[]) {
  // Named owners, not just a boolean: the per-image delete action disables itself on an in-use
  // image and says *whose* container it is.
  const ownersByImageId = new Map<string, string[]>();
  for (const c of containers) {
    const name = (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, "");
    const owners = ownersByImageId.get(c.ImageID);
    if (owners) owners.push(name);
    else ownersByImageId.set(c.ImageID, [name]);
  }
  return images
    .map((i) => {
      const usedBy = ownersByImageId.get(i.Id) ?? [];
      return {
        id: i.Id,
        tags: i.RepoTags?.filter((t) => t !== "<none>:<none>") ?? [],
        size: i.Size,
        created: i.Created,
        inUse: usedBy.length > 0,
        usedBy,
        stack: i.Labels?.["com.docker.compose.project"] ?? null,
      };
    })
    .sort((a, b) => b.created - a.created);
}

/** What the delete confirm calls an image: removing it untags EVERY tag, so with several the copy says so. */
export function imageDeleteTarget(label: string, tagCount: number): string {
  return tagCount > 1 ? `${label} and ${tagCount - 1} other tag${tagCount > 2 ? "s" : ""}` : label;
}
