"use client";

import Link from "next/link";
import type { ApiClientError } from "@/lib/api-client";
import { getDefaultHomeForRole } from "@/lib/format";
import type { UserRole } from "@/lib/types";

/**
 * Displays backend `{code, message, details}` and `X-Request-Id` verbatim for QA verification.
 */
export function ApiErrorAlert({
  area,
  error,
}: {
  area: string;
  error: ApiClientError | null;
}) {
  if (!error) {
    return null;
  }

  return (
    <div
      role="alert"
      data-testid={`${area}-error-alert`}
      className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900"
    >
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <span
          data-testid={`${area}-error-code`}
          className="rounded bg-red-200 px-1.5 py-0.5 font-mono text-xs text-red-950"
        >
          {error.code}
        </span>
        <span data-testid={`${area}-error-message`}>{error.message}</span>
      </div>
      {error.requestId && (
        <div className="mt-1 text-xs text-red-700">
          Request ID:{" "}
          <code data-testid={`${area}-error-request-id`}>{error.requestId}</code>
        </div>
      )}
    </div>
  );
}

/**
 * Non-animated feedback toast banner with deterministic `data-testid`.
 */
export function ToastBanner({
  message,
  variant = "success",
  onDismiss,
}: {
  message: string | null;
  variant?: "success" | "info";
  onDismiss?: () => void;
}) {
  if (!message) {
    return null;
  }

  const palette =
    variant === "success"
      ? "border-emerald-300 bg-emerald-50 text-emerald-950"
      : "border-sky-300 bg-sky-50 text-sky-950";

  return (
    <div
      role="status"
      data-testid="toast-banner-alert"
      className={`flex items-center justify-between gap-3 rounded-md border p-3 text-sm ${palette}`}
    >
      <span data-testid="toast-message-text">{message}</span>
      {onDismiss && (
        <button
          type="button"
          data-testid="toast-dismiss-button"
          onClick={onDismiss}
          className="rounded border border-current px-2 py-0.5 text-xs font-medium"
        >
          Tutup
        </button>
      )}
    </div>
  );
}

/**
 * Explicit loading state block (`data-testid="<area>-loading-state"`).
 */
export function LoadingState({
  area,
  label = "Memuat data...",
}: {
  area: string;
  label?: string;
}) {
  return (
    <div
      role="status"
      data-testid={`${area}-loading-state`}
      className="rounded-md border border-slate-200 bg-white p-6 text-center text-sm text-slate-600"
    >
      {label}
    </div>
  );
}

/**
 * Explicit empty state block (`data-testid="<area>-empty-state"`).
 */
export function EmptyState({
  area,
  title,
  description,
}: {
  area: string;
  title: string;
  description?: string;
}) {
  return (
    <div
      data-testid={`${area}-empty-state`}
      className="rounded-md border border-dashed border-slate-300 bg-white p-6 text-center"
    >
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {description && (
        <p className="mt-1 text-xs text-slate-600">{description}</p>
      )}
    </div>
  );
}

/**
 * Explicit 403 FORBIDDEN view rendered in-place (never silently redirects!).
 */
export function ForbiddenView({
  currentRole,
  requiredRoles,
}: {
  currentRole: UserRole;
  requiredRoles: UserRole[];
}) {
  const safeHome = getDefaultHomeForRole(currentRole);

  return (
    <section
      data-testid="forbidden-page-view"
      className="mx-auto my-8 max-w-lg rounded-lg border border-red-300 bg-white p-6 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <span className="rounded bg-red-100 px-2 py-1 font-mono text-xs font-bold text-red-900">
          HTTP 403
        </span>
        <span
          data-testid="forbidden-code-text"
          className="font-mono text-sm font-bold text-red-900"
        >
          FORBIDDEN
        </span>
      </div>
      <h1
        data-testid="forbidden-heading-text"
        className="mt-3 text-xl font-bold text-slate-900"
      >
        Akses Ditolak (403 Forbidden)
      </h1>
      <p
        data-testid="forbidden-message-text"
        className="mt-2 text-sm text-slate-700"
      >
        Role akun Anda (<strong data-testid="forbidden-current-role">{currentRole}</strong>) tidak
        memiliki izin untuk membuka halaman ini. Halaman ini hanya dapat diakses oleh role:{" "}
        <strong data-testid="forbidden-required-roles">{requiredRoles.join(", ")}</strong>.
      </p>
      <div className="mt-5">
        <Link
          href={safeHome}
          data-testid="forbidden-home-link"
          className="inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Kembali ke Beranda Role ({currentRole})
        </Link>
      </div>
    </section>
  );
}

/**
 * Reusable deterministic pagination bar (`<area>-pagination-*`).
 */
export function PaginationControls({
  area,
  page,
  totalPages,
  total,
  onPageChange,
}: {
  area: string;
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (nextPage: number) => void;
}) {
  const effectiveTotalPages = Math.max(totalPages, 1);

  return (
    <div
      data-testid={`${area}-pagination-bar`}
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700"
    >
      <span data-testid={`${area}-pagination-info`}>
        Halaman <strong>{page}</strong> dari <strong>{effectiveTotalPages}</strong> (Total:{" "}
        <strong>{total}</strong> data)
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid={`${area}-pagination-prev`}
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="rounded border border-slate-300 bg-white px-3 py-1 font-medium text-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Sebelumnya
        </button>
        <button
          type="button"
          data-testid={`${area}-pagination-next`}
          disabled={totalPages === 0 || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="rounded border border-slate-300 bg-white px-3 py-1 font-medium text-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Berikutnya
        </button>
      </div>
    </div>
  );
}

/**
 * Compact semantic status pill for orders, refunds, ledger types, and user statuses.
 */
export function StatusBadge({
  value,
  testId,
}: {
  value: string;
  testId?: string;
}) {
  let color = "bg-slate-100 text-slate-800 border-slate-300";
  if (["PAID", "COMPLETED", "APPROVED", "ACTIVE", "TOPUP"].includes(value)) {
    color = "bg-emerald-50 text-emerald-900 border-emerald-300";
  } else if (["PENDING_PAYMENT", "PROCESSING", "REQUESTED", "DRAFT"].includes(value)) {
    color = "bg-amber-50 text-amber-900 border-amber-300";
  } else if (
    ["CANCELLED", "EXPIRED", "REJECTED", "REFUND_REJECTED", "SUSPENDED", "FAILED"].includes(value)
  ) {
    color = "bg-red-50 text-red-900 border-red-300";
  } else if (["REFUND_REQUESTED", "REFUNDED", "REFUND"].includes(value)) {
    color = "bg-indigo-50 text-indigo-900 border-indigo-300";
  }

  return (
    <span
      data-testid={testId}
      className={`inline-block rounded border px-2 py-0.5 font-mono text-xs font-semibold ${color}`}
    >
      {value}
    </span>
  );
}
