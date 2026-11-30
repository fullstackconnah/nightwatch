import { NextRequest, NextResponse } from "next/server";
import { capLogText, clampLogsTail, isContainerId } from "@/lib/container-id";
import { containerLogs } from "@/lib/docker";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isContainerId(id)) return NextResponse.json({ error: "invalid container id" }, { status: 400 });
  const tail = clampLogsTail(req.nextUrl.searchParams.get("tail"));
  try {
    return NextResponse.json({ logs: capLogText(await containerLogs(id, tail)) });
  } catch (e) {
    console.error("docker logs failed", e);
    const status = (e as { statusCode?: number }).statusCode === 404 ? 404 : 502;
    return NextResponse.json(
      { error: status === 404 ? "That container no longer exists." : "Docker unreachable." },
      { status },
    );
  }
}
