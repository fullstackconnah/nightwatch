import { NextResponse } from "next/server";
import { handleLightsGet } from "@/lib/kiosk-lights-store";

export const dynamic = "force-dynamic";

/** Public read of the saved light settings and moods (the "/kiosk" prefix is public in middleware.ts). */
export async function GET() {
  const r = await handleLightsGet();
  return NextResponse.json(r.json, { status: r.status });
}
