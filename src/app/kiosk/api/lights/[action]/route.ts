import { NextRequest, NextResponse } from "next/server";
import { handleLightsAction, lightsBodyCap } from "@/lib/kiosk-lights-store";
import { readListBody } from "@/lib/kiosk-list-store";
import { getHiddenSettingsIds } from "@/lib/ha";

export const dynamic = "force-dynamic";

/**
 * Public write surface for light settings and moods, no PIN: the same exposure as /kiosk/api/ha/action.
 * Cross-site POSTs are refused by middleware (crossSiteWriteRefused).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const cap = lightsBodyCap(action);
  const { body, tooLarge } = await readListBody(req, cap);
  const r = await handleLightsAction(action, {
    body,
    contentLength: tooLarge ? cap + 1 : 0, // the store refuses an over-cap body before parsing
    hidden: () => getHiddenSettingsIds().catch((err: unknown) => {
      console.error("kiosk lights: hidden-id read failed", err);
      return null;
    }),
    now: Date.now(),
  });
  return NextResponse.json(r.json, { status: r.status });
}
