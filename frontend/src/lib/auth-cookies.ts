import type { NextResponse } from "next/server";

export const ACCESS_TOKEN_COOKIE = "nusabill_access_token";
export const REFRESH_TOKEN_COOKIE = "nusabill_refresh_token";

const SEVEN_DAYS_SECONDS = 60 * 60 * 24 * 7;

function isSecureCookieEnv(): boolean {
  return process.env.NODE_ENV === "production" && process.env.ALLOW_HTTP_COOKIES !== "true";
}

/**
 * Attach `httpOnly` access and refresh token cookies to an outgoing NextResponse.
 */
export function setSessionCookies(
  response: NextResponse,
  tokens: { access_token: string; refresh_token: string }
): void {
  const secure = isSecureCookieEnv();

  response.cookies.set(ACCESS_TOKEN_COOKIE, tokens.access_token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SEVEN_DAYS_SECONDS,
  });

  response.cookies.set(REFRESH_TOKEN_COOKIE, tokens.refresh_token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SEVEN_DAYS_SECONDS,
  });
}

/**
 * Clear both `httpOnly` session cookies from an outgoing NextResponse.
 */
export function clearSessionCookies(response: NextResponse): void {
  const secure = isSecureCookieEnv();

  response.cookies.set(ACCESS_TOKEN_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });

  response.cookies.set(REFRESH_TOKEN_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
}
