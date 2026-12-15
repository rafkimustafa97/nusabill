import type { ApiErrorBody } from "./types";

/**
 * Structured client-side error preserving FastAPI's exact `{code, message, details}` and `X-Request-Id`.
 */
export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details: Record<string, unknown>;
  public readonly requestId: string | null;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string | null;
  }) {
    super(params.message);
    this.name = "ApiClientError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details ?? {};
    this.requestId = params.requestId ?? null;
  }
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function parseResponseOrThrow<T>(res: Response): Promise<T> {
  const requestId = res.headers.get("x-request-id");
  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");

  if (!res.ok) {
    if (isJson) {
      const errJson = (await res.json()) as Partial<ApiErrorBody>;
      throw new ApiClientError({
        status: res.status,
        code: typeof errJson.code === "string" ? errJson.code : `HTTP_${res.status}`,
        message:
          typeof errJson.message === "string"
            ? errJson.message
            : `Request failed with status ${res.status}.`,
        details:
          errJson.details && typeof errJson.details === "object"
            ? (errJson.details as Record<string, unknown>)
            : {},
        requestId,
      });
    }
    const fallbackText = await res.text();
    throw new ApiClientError({
      status: res.status,
      code: `HTTP_${res.status}`,
      message: fallbackText || `Request failed with status ${res.status}.`,
      details: {},
      requestId,
    });
  }

  if (isJson) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

/**
 * Call a Next.js BFF backend proxy endpoint (`/api/backend/<path>`), automatically sending
 * `httpOnly` session cookies and surfacing exact `{code, message, details}` errors.
 */
export async function apiRequest<T>(
  backendPath: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const normalized = backendPath.startsWith("/") ? backendPath : `/${backendPath}`;
  const headers: Record<string, string> = { ...(options.headers ?? {}) };

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  const res = await fetch(`/api/backend${normalized}`, {
    method: options.method ?? "GET",
    headers,
    body: serializedBody,
    credentials: "same-origin",
    cache: "no-store",
    signal: options.signal,
  });

  return parseResponseOrThrow<T>(res);
}

/**
 * Call a Next.js BFF session management endpoint (`/api/session/<action>`).
 */
export async function sessionRequest<T>(
  sessionAction: "login" | "logout" | "refresh" | "me",
  options: ApiRequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  const res = await fetch(`/api/session/${sessionAction}`, {
    method: options.method ?? "GET",
    headers,
    body: serializedBody,
    credentials: "same-origin",
    cache: "no-store",
    signal: options.signal,
  });

  return parseResponseOrThrow<T>(res);
}

/**
 * Normalize any caught error into an `ApiClientError` for uniform UI rendering.
 */
export function toApiClientError(err: unknown): ApiClientError {
  if (err instanceof ApiClientError) {
    return err;
  }
  if (err instanceof Error) {
    return new ApiClientError({
      status: 0,
      code: "NETWORK_ERROR",
      message: err.message || "Network connection failed.",
    });
  }
  return new ApiClientError({
    status: 0,
    code: "UNKNOWN_ERROR",
    message: "An unexpected error occurred.",
  });
}
