import { NextResponse } from "next/server";
import { docker, DOCKER_CALL_MS } from "@/lib/docker";
import { mapImages } from "@/lib/docker-images";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [images, containers] = await Promise.all([
      docker.listImages({ all: false, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
      docker.listContainers({ all: true, abortSignal: AbortSignal.timeout(DOCKER_CALL_MS) }),
    ]);
    return NextResponse.json({ images: mapImages(images, containers) });
  } catch (e) {
    console.error("docker images failed", e);
    return NextResponse.json({ error: "Docker unreachable." }, { status: 502 });
  }
}
