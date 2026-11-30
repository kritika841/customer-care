import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isSameOrigin } from "../../../../lib/auth/access";
import { withRequestDatabase } from "../../../../lib/database";
import { revokeSessionByToken, SESSION_COOKIE_NAME } from "../../../../lib/auth/session";

export const dynamic = "force-dynamic";

function readSessionCookieFromHeader(cookieHeader: string | null): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === SESSION_COOKIE_NAME) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  let token = readSessionCookieFromHeader(request.headers.get("cookie"));
  if (!token) {
    try {
      const cookieStore = await cookies();
      token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    } catch {
      /* cookies() unavailable outside Next request context */
    }
  }
  if (token) {
    await withRequestDatabase(() => revokeSessionByToken(token)).catch(() => null);
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 0,
    expires: new Date(0),
    path: "/",
  });
  return response;
}
