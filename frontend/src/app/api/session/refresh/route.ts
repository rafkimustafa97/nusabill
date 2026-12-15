import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  REFRESH_TOKEN_COOKIE,
  clearSessionCookies,
  setSessionCookies,
} from "@/lib/auth-cookies";
import {
  forwardBackendResponse,
  getBackendBaseUrl,
  tryRotateRefreshToken,
} from "@/lib/server-backend";

export async function POST(): Promise<NextResponse> {
  const cookieStore = await cookies();
  const refreshToken = cookieStore.get(REFRESH_TOKEN_COOKIE)?.value ?? null;

  if (!refreshToken) {
    const res = NextResponse.json(
      {
        code: "UNAUTHORIZED",
        message: "No active refresh session.",
        details: {},
      },
      { status: 401 }
    );
    clearSessionCookies(res);
    return res;
  }

  const rotated = await tryRotateRefreshToken(refreshToken);
  if (!rotated.ok) {
    return forwardBackendResponse(rotated.response, { clearCookies: true });
  }

  const meRes = await fetch(`${getBackendBaseUrl()}/me`, {
    method: "GET",
    headers: { Authorization: `Bearer ${rotated.tokens.access_token}` },
    cache: "no-store",
  });

  if (!meRes.ok) {
    return forwardBackendResponse(meRes, { clearCookies: true });
  }

  const userJson = await meRes.json();
  const nextRes = NextResponse.json({ user: userJson }, { status: 200 });
  setSessionCookies(nextRes, rotated.tokens);
  return nextRes;
}
