import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { REFRESH_TOKEN_COOKIE, clearSessionCookies } from "@/lib/auth-cookies";
import { getBackendBaseUrl } from "@/lib/server-backend";

export async function POST(): Promise<NextResponse> {
  const cookieStore = await cookies();
  const refreshToken = cookieStore.get(REFRESH_TOKEN_COOKIE)?.value ?? null;

  if (refreshToken) {
    try {
      await fetch(`${getBackendBaseUrl()}/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
        cache: "no-store",
      });
    } catch {
      // Even if backend session revocation encounters a transient network error,
      // always clear browser httpOnly cookies deterministically.
    }
  }

  const nextRes = NextResponse.json(
    { message: "Logged out successfully." },
    { status: 200 }
  );
  clearSessionCookies(nextRes);
  return nextRes;
}
