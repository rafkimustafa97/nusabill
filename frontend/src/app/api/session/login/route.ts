import { NextResponse } from "next/server";
import { setSessionCookies } from "@/lib/auth-cookies";
import {
  type TokenPairPayload,
  forwardBackendResponse,
  getBackendBaseUrl,
} from "@/lib/server-backend";

export async function POST(request: Request): Promise<NextResponse> {
  const rawBody = await request.text();
  const baseUrl = getBackendBaseUrl();

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
    cache: "no-store",
  });

  if (!loginRes.ok) {
    return forwardBackendResponse(loginRes, { clearCookies: true });
  }

  const tokens = (await loginRes.json()) as TokenPairPayload;

  const meRes = await fetch(`${baseUrl}/me`, {
    method: "GET",
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    cache: "no-store",
  });

  if (!meRes.ok) {
    return forwardBackendResponse(meRes, { clearCookies: true });
  }

  const userJson = await meRes.json();
  const headers = new Headers();
  const reqId = meRes.headers.get("x-request-id") ?? loginRes.headers.get("x-request-id");
  if (reqId) {
    headers.set("x-request-id", reqId);
  }

  const nextRes = NextResponse.json({ user: userJson }, { status: 200, headers });
  setSessionCookies(nextRes, tokens);
  return nextRes;
}
