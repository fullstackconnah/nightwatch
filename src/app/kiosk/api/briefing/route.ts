import { NextResponse } from "next/server";
import { getBriefing } from "@/lib/briefing";
import { localDateString } from "@/lib/local-time";

export const dynamic = "force-dynamic";

/**
 * Public morning-briefing card for the ambient kiosk display. Same exemption
 * as the rest of /kiosk/api/* (see middleware.ts's PUBLIC_PATHS). getBriefing()
 * never throws and returns only plain headline text extracted server-side —
 * this route still wraps it in try/catch as a last line of defense, since a
 * public unauthenticated route must never leak an unhandled error's stack or
 * message.
 */
export async function GET() {
  try {
    const result = await getBriefing();
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { status: "unconfigured", date: localDateString(undefined), detail: "Briefing unavailable." },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
