import { NextResponse } from "next/server";
import {
  fetchBackendWithSession,
  forwardBackendResponse,
} from "@/lib/server-backend";

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

async function proxyToBackend(
  request: Request,
  context: RouteContext
): Promise<NextResponse> {
  const { path } = await context.params;
  if (!path || path.length === 0 || path.some((seg) => seg === ".." || seg === ".")) {
    return NextResponse.json(
      {
        code: "NOT_FOUND",
        message: "Invalid backend proxy path.",
        details: {},
      },
      { status: 404 }
    );
  }

  const incomingUrl = new URL(request.url);
  const backendPathWithQuery = `/${path.map(encodeURIComponent).join("/")}${incomingUrl.search}`;

  const outgoingHeaders: Record<string, string> = {};
  const contentType = request.headers.get("content-type");
  if (contentType) {
    outgoingHeaders["Content-Type"] = contentType;
  }

  const idempotencyKey = request.headers.get("idempotency-key");
  if (idempotencyKey) {
    outgoingHeaders["Idempotency-Key"] = idempotencyKey;
  }

  const requestId = request.headers.get("x-request-id");
  if (requestId) {
    outgoingHeaders["X-Request-Id"] = requestId;
  }

  const method = request.method.toUpperCase();
  const hasBody = !["GET", "HEAD"].includes(method);
  const rawBody = hasBody ? await request.text() : undefined;

  const result = await fetchBackendWithSession(backendPathWithQuery, {
    method,
    headers: outgoingHeaders,
    body: rawBody && rawBody.length > 0 ? rawBody : undefined,
  });

  return forwardBackendResponse(result.response, {
    rotatedTokens: result.rotatedTokens,
    clearCookies: result.shouldClearCookies,
  });
}

export async function GET(req: Request, ctx: RouteContext): Promise<NextResponse> {
  return proxyToBackend(req, ctx);
}

export async function POST(req: Request, ctx: RouteContext): Promise<NextResponse> {
  return proxyToBackend(req, ctx);
}

export async function PUT(req: Request, ctx: RouteContext): Promise<NextResponse> {
  return proxyToBackend(req, ctx);
}

export async function PATCH(req: Request, ctx: RouteContext): Promise<NextResponse> {
  return proxyToBackend(req, ctx);
}

export async function DELETE(req: Request, ctx: RouteContext): Promise<NextResponse> {
  return proxyToBackend(req, ctx);
}
