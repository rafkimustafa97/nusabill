import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  clearSessionCookies,
  setSessionCookies,
} from "./auth-cookies";

export interface TokenPairPayload {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
}

/**
 * Resolve FastAPI base URL for server-to-server calls (Docker network first, then public URL).
 */
export function getBackendBaseUrl(): string {
  const raw =
    process.env.INTERNAL_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://localhost:8000";
  return raw.replace(/\/+$/, "");
}

/**
 * Build a NextResponse preserving backend status, Content-Type, body, and X-Request-Id verbatim.
 */
export async function forwardBackendResponse(
  backendRes: Response,
  options?: {
    rotatedTokens?: { access_token: string; refresh_token: string } | null;
    clearCookies?: boolean;
  }
): Promise<NextResponse> {
  const bodyBuffer = await backendRes.arrayBuffer();
  const headers = new Headers();

  const contentType = backendRes.headers.get("content-type");
  if (contentType) {
    headers.set("content-type", contentType);
  }

  const requestId = backendRes.headers.get("x-request-id");
  if (requestId) {
    headers.set("x-request-id", requestId);
  }

  const nosniff = backendRes.headers.get("x-content-type-options");
  if (nosniff) {
    headers.set("x-content-type-options", nosniff);
  }

  const nextRes = new NextResponse(bodyBuffer, {
    status: backendRes.status,
    headers,
  });

  if (options?.rotatedTokens) {
    setSessionCookies(nextRes, options.rotatedTokens);
  } else if (options?.clearCookies) {
    clearSessionCookies(nextRes);
  }

  return nextRes;
}

/**
 * Attempt a single refresh token rotation against FastAPI `POST /auth/refresh`.
 */
export async function tryRotateRefreshToken(
  refreshToken: string
): Promise<
  | { ok: true; tokens: TokenPairPayload; response: Response }
  | { ok: false; response: Response }
> {
  const res = await fetch(`${getBackendBaseUrl()}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
    cache: "no-store",
  });

  if (!res.ok) {
    return { ok: false, response: res };
  }

  const data = (await res.clone().json()) as TokenPairPayload;
  return { ok: true, tokens: data, response: res };
}

/**
 * Execute an authenticated backend request using `httpOnly` cookies, transparently
 * rotating via `refresh_token` once if `access_token` is missing or expired (401).
 */
export async function fetchBackendWithSession(
  backendPathWithQuery: string,
  init: {
    method: string;
    headers?: Record<string, string>;
    body?: BodyInit | null;
  }
): Promise<{
  response: Response;
  rotatedTokens: { access_token: string; refresh_token: string } | null;
  shouldClearCookies: boolean;
}> {
  const cookieStore = await cookies();
  let accessToken = cookieStore.get(ACCESS_TOKEN_COOKIE)?.value ?? null;
  const refreshToken = cookieStore.get(REFRESH_TOKEN_COOKIE)?.value ?? null;

  let rotatedTokens: { access_token: string; refresh_token: string } | null = null;

  // Proactive refresh when access cookie is absent but refresh cookie exists
  if (!accessToken && refreshToken) {
    const rotated = await tryRotateRefreshToken(refreshToken);
    if (rotated.ok) {
      accessToken = rotated.tokens.access_token;
      rotatedTokens = rotated.tokens;
    } else {
      return {
        response: rotated.response,
        rotatedTokens: null,
        shouldClearCookies: true,
      };
    }
  }

  const buildHeaders = (token: string | null): Record<string, string> => {
    const merged: Record<string, string> = { ...(init.headers ?? {}) };
    if (token) {
      merged["Authorization"] = `Bearer ${token}`;
    }
    return merged;
  };

  const targetUrl = `${getBackendBaseUrl()}${backendPathWithQuery}`;
  const firstRes = await fetch(targetUrl, {
    method: init.method,
    headers: buildHeaders(accessToken),
    body: init.body ?? undefined,
    cache: "no-store",
  });

  // Reactive refresh if access token expired (e.g. after 15m or `/test/clock` shift)
  if (firstRes.status === 401 && refreshToken && !rotatedTokens) {
    const rotated = await tryRotateRefreshToken(refreshToken);
    if (rotated.ok) {
      rotatedTokens = rotated.tokens;
      const retryRes = await fetch(targetUrl, {
        method: init.method,
        headers: buildHeaders(rotated.tokens.access_token),
        body: init.body ?? undefined,
        cache: "no-store",
      });
      return {
        response: retryRes,
        rotatedTokens,
        shouldClearCookies: false,
      };
    }
    return {
      response: firstRes,
      rotatedTokens: null,
      shouldClearCookies: true,
    };
  }

  return {
    response: firstRes,
    rotatedTokens,
    shouldClearCookies: false,
  };
}
