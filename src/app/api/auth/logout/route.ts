import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { bumpSessionEpoch } from "@/lib/config";
import { isJsonMedia } from "@/lib/json-media";

export const dynamic = "force-dynamic";

// Auth: gated by src/middleware.ts (logout is not public), so the epoch bump below needs a live session.
// A plain logout clears this browser's cookie only; { everywhere: true } also raises the session epoch, which ends every
// other session and any kiosk elevation (they are all checked against it). The cookie stays when the bump fails.
export async function POST(req: NextRequest) {
  let everywhere = false;
  try {
    // Only a JSON body can ask for it; a text/plain or untyped body is a plain sign-out.
    if (isJsonMedia(req.headers.get("content-type"))) everywhere = (await req.json())?.everywhere === true;
  } catch {
    /* no body or not JSON: a plain logout */
  }
  if (everywhere) {
    const bump = bumpSessionEpoch();
    if (!bump.ok) {
      console.error("auth/logout everywhere", bump.error);
      return NextResponse.json({ error: "Couldn't sign out other devices. You're still signed in." }, { status: 500 });
    }
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
