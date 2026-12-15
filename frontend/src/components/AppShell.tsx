"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { getDefaultHomeForRole } from "@/lib/format";
import type { UserRole } from "@/lib/types";
import { useAuth } from "./AuthProvider";
import { ApiErrorAlert, ToastBanner } from "./Feedback";

interface NavItem {
  href: string;
  label: string;
  testId: string;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  // Customer menus
  {
    href: "/catalog",
    label: "Katalog",
    testId: "nav-catalog-link",
    roles: ["CUSTOMER"],
  },
  {
    href: "/orders",
    label: "Order Saya",
    testId: "nav-orders-link",
    roles: ["CUSTOMER"],
  },
  {
    href: "/wallet",
    label: "Wallet",
    testId: "nav-wallet-link",
    roles: ["CUSTOMER"],
  },
  {
    href: "/refunds",
    label: "Refund Saya",
    testId: "nav-refunds-link",
    roles: ["CUSTOMER"],
  },
  // Admin primary menus
  {
    href: "/admin/products",
    label: "Produk",
    testId: "nav-admin-products-link",
    roles: ["ADMIN"],
  },
  {
    href: "/admin/promos",
    label: "Promo",
    testId: "nav-admin-promos-link",
    roles: ["ADMIN"],
  },
  {
    href: "/admin/users",
    label: "Users",
    testId: "nav-admin-users-link",
    roles: ["ADMIN"],
  },
  {
    href: "/admin/audit-logs",
    label: "Audit Log",
    testId: "nav-admin-audit-logs-link",
    roles: ["ADMIN"],
  },
  // CS operational menus (also accessible to ADMIN per SPEC Section 2: "ADMIN: semua hak CS")
  {
    href: "/cs/customers",
    label: "Cari Customer",
    testId: "nav-cs-customers-link",
    roles: ["CS", "ADMIN"],
  },
  {
    href: "/cs/orders",
    label: "Kelola Order",
    testId: "nav-cs-orders-link",
    roles: ["CS", "ADMIN"],
  },
  {
    href: "/cs/refunds",
    label: "Approval Refund",
    testId: "nav-cs-refunds-link",
    roles: ["CS", "ADMIN"],
  },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  const [pwdOpen, setPwdOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwdSubmitting, setPwdSubmitting] = useState(false);
  const [pwdError, setPwdError] = useState<ApiClientError | null>(null);
  const [shellToast, setShellToast] = useState<string | null>(null);

  const visibleItems = user
    ? NAV_ITEMS.filter((item) => item.roles.includes(user.role))
    : [];

  const handleLogout = async () => {
    await logout();
    router.replace("/login");
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError(null);
    setPwdSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>("/auth/change-password", {
        method: "POST",
        body: {
          current_password: currentPassword,
          new_password: newPassword,
        },
      });
      setShellToast(res.message);
      setPwdOpen(false);
      setCurrentPassword("");
      setNewPassword("");
    } catch (err) {
      setPwdError(toApiClientError(err));
    } finally {
      setPwdSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header
        data-testid="nav-header-bar"
        className="border-b border-slate-200 bg-white"
      >
        <div className="mx-auto max-w-6xl px-3 py-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              href={user ? getDefaultHomeForRole(user.role) : "/login"}
              data-testid="nav-brand-link"
              className="text-lg font-bold tracking-tight text-slate-900"
            >
              NusaBill
            </Link>

            {user && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  data-testid="nav-user-role"
                  className="rounded bg-slate-900 px-2 py-0.5 font-mono font-semibold text-white"
                >
                  {user.role}
                </span>
                <span
                  data-testid="nav-user-email"
                  className="max-w-[170px] truncate text-slate-700 sm:max-w-xs"
                  title={user.email}
                >
                  {user.email}
                </span>
                <button
                  type="button"
                  data-testid="nav-change-password-open"
                  onClick={() => {
                    setPwdError(null);
                    setPwdOpen(true);
                  }}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                >
                  Ganti Password
                </button>
                <button
                  type="button"
                  data-testid="nav-logout-button"
                  onClick={handleLogout}
                  className="rounded border border-red-300 bg-red-50 px-2.5 py-1 font-medium text-red-800 hover:bg-red-100"
                >
                  Logout
                </button>
              </div>
            )}
          </div>

          {visibleItems.length > 0 && (
            <nav
              aria-label="Navigasi Utama"
              data-testid="nav-menu-list"
              className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2.5"
            >
              {visibleItems.map((item) => {
                const isActive =
                  pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-testid={item.testId}
                    className={`rounded px-2.5 py-1 text-xs font-medium sm:text-sm ${
                      isActive
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-800 hover:bg-slate-200"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-3 py-5 sm:px-6">
        {shellToast && (
          <div className="mb-4">
            <ToastBanner
              message={shellToast}
              onDismiss={() => setShellToast(null)}
            />
          </div>
        )}
        {children}
      </main>

      {pwdOpen && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="password-modal-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-lg">
            <h2 className="text-base font-bold text-slate-900">Ganti Password</h2>
            <p className="mt-1 text-xs text-slate-600">
              Password baru minimal 8 karakter serta wajib mengandung huruf dan angka.
            </p>

            <form onSubmit={handleChangePassword} className="mt-4 space-y-3">
              <ApiErrorAlert area="password" error={pwdError} />

              <div>
                <label
                  htmlFor="current-password"
                  className="block text-xs font-medium text-slate-700"
                >
                  Password Saat Ini
                </label>
                <input
                  id="current-password"
                  type="password"
                  required
                  data-testid="password-current-input"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="new-password"
                  className="block text-xs font-medium text-slate-700"
                >
                  Password Baru
                </label>
                <input
                  id="new-password"
                  type="password"
                  required
                  data-testid="password-new-input"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  data-testid="password-cancel-button"
                  onClick={() => setPwdOpen(false)}
                  className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={pwdSubmitting}
                  data-testid="password-submit-button"
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {pwdSubmitting ? "Menyimpan..." : "Simpan Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
