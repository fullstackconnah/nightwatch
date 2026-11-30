import type { NextRequest } from "next/server";
import { orchestraActionResponse } from "@/lib/orchestra-action";
import { requireFullSession } from "@/lib/orchestra-guard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const denied = await requireFullSession(req);
  if (denied) return denied;
  const { name } = await params;
  return orchestraActionResponse(req, name);
}
