import type { UserRole } from "./types";

/**
 * Format an integer Rupiah value deterministically without float division (e.g. `Rp 50.000`).
 */
export function formatRupiah(amount: number): string {
  const safeInt = Math.trunc(amount);
  const sign = safeInt < 0 ? "-" : "";
  const digits = Math.abs(safeInt)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}Rp ${digits}`;
}

/**
 * Format integer basis points (`10000 = 100.00%`, `1000 = 10%`, `70 = 0.70%`).
 */
export function formatBpsPercent(bps: number): string {
  const safe = Math.trunc(bps);
  const whole = Math.trunc(safe / 100);
  const rem = Math.abs(safe % 100);
  if (rem === 0) {
    return `${whole}% (${safe} bps)`;
  }
  const paddedRem = rem.toString().padStart(2, "0");
  return `${whole},${paddedRem}% (${safe} bps)`;
}

/**
 * Format an ISO-8601 timestamp string into clean UTC display (`YYYY-MM-DD HH:MM:SS UTC`).
 */
export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return "-";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`
  );
}

/**
 * Convert an ISO-8601 timestamp into `YYYY-MM-DDTHH:MM` (UTC) for `<input type="datetime-local">`.
 */
export function toUtcDatetimeLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}`;
}

/**
 * Return the default home path for an authenticated role.
 */
export function getDefaultHomeForRole(role: UserRole): string {
  switch (role) {
    case "ADMIN":
      return "/admin/products";
    case "CS":
      return "/cs/customers";
    case "CUSTOMER":
    default:
      return "/catalog";
  }
}

/**
 * Check whether an internal pathname is permitted for `role` according to the Phase 12 RBAC matrix.
 */
export function isPathAllowedForRole(pathname: string, role: UserRole): boolean {
  if (!pathname || !pathname.startsWith("/") || pathname.startsWith("//")) {
    return false;
  }

  const cleanPath = pathname.split(/[?#]/)[0] || "/";
  if (cleanPath === "/" || cleanPath === "/login" || cleanPath === "/register") {
    return false;
  }

  if (cleanPath === "/admin" || cleanPath.startsWith("/admin/")) {
    return role === "ADMIN";
  }

  if (cleanPath === "/cs" || cleanPath.startsWith("/cs/")) {
    return role === "CS" || role === "ADMIN";
  }

  // Order detail `/orders/[id]` is accessible to CUSTOMER (own orders per BR-07), CS, and ADMIN
  if (/^\/orders\/[^/]+$/.test(cleanPath)) {
    return role === "CUSTOMER" || role === "CS" || role === "ADMIN";
  }

  // Customer-only areas
  if (
    cleanPath === "/catalog" ||
    cleanPath.startsWith("/catalog/") ||
    cleanPath === "/orders" ||
    cleanPath === "/wallet" ||
    cleanPath === "/refunds"
  ) {
    return role === "CUSTOMER";
  }

  return false;
}

/**
 * Resolve safe post-login redirect target: only honor `?next=` when it is a valid internal path
 * permitted for the newly authenticated user's role; otherwise fall back to the role's default home.
 */
export function resolvePostLoginTarget(
  nextParam: string | null | undefined,
  role: UserRole
): string {
  if (nextParam && isPathAllowedForRole(nextParam, role)) {
    return nextParam;
  }
  return getDefaultHomeForRole(role);
}

/**
 * Generate a UUID v4 suitable for `Idempotency-Key` headers in browser environments.
 */
export function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}
