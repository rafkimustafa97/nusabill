import { NextResponse } from "next/server";
import {
  fetchBackendWithSession,
  forwardBackendResponse,
} from "@/lib/server-backend";

export async function GET(): Promise<NextResponse> {
  const result = await fetchBackendWithSession("/me", { method: "GET" });
  return forwardBackendResponse(result.response, {
    rotatedTokens: result.rotatedTokens,
    clearCookies: result.shouldClearCookies,
  });
}
