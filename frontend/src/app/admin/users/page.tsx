"use client";

import React, { useCallback, useEffect, useState } from "react";
import { RoleGuard } from "@/components/AuthProvider";
import {
  ApiErrorAlert,
  EmptyState,
  LoadingState,
  PaginationControls,
  StatusBadge,
  ToastBanner,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatUtcTimestamp } from "@/lib/format";
import type {
  AdminUser,
  PaginatedResponse,
  UserRole,
  UserStatus,
} from "@/lib/types";

function AdminUsersContent() {
  const [qInput, setQInput] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | UserRole>("");
  const [statusFilter, setStatusFilter] = useState<"" | UserStatus>("");
  const [queryState, setQueryState] = useState<{
    q: string;
    role: "" | UserRole;
    status: "" | UserStatus;
    page: number;
  }>({
    q: "",
    role: "",
    status: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<AdminUser> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [draftEdits, setDraftEdits] = useState<
    Record<string, { role: UserRole; status: UserStatus }>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.q.trim()) {
        params.set("q", queryState.q.trim());
      }
      if (queryState.role) {
        params.set("role", queryState.role);
      }
      if (queryState.status) {
        params.set("status", queryState.status);
      }
      const res = await apiRequest<PaginatedResponse<AdminUser>>(
        `/admin/users?${params.toString()}`
      );
      setData(res);
      const nextDrafts: Record<string, { role: UserRole; status: UserStatus }> =
        {};
      for (const u of res.items) {
        nextDrafts[u.id] = { role: u.role, status: u.status };
      }
      setDraftEdits(nextDrafts);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleSaveUser = async (userId: string) => {
    const edit = draftEdits[userId];
    if (!edit) {
      return;
    }
    setError(null);
    setToast(null);
    setSavingId(userId);
    try {
      const updated = await apiRequest<AdminUser>(`/admin/users/${userId}`, {
        method: "PATCH",
        body: {
          role: edit.role,
          status: edit.status,
        },
      });
      setToast(
        `Akun ${updated.email} diperbarui (Role: ${updated.role}, Status: ${updated.status}).`
      );
      await loadUsers();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1
          data-testid="admin-users-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Kelola Pengguna & Role (Admin)
        </h1>
        <p className="text-xs text-slate-600">
          Ubah role (CUSTOMER, CS, ADMIN) atau status akun (ACTIVE, SUSPENDED). Admin tidak dapat menurunkan role atau men-suspend dirinya sendiri.
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="admin-users" error={error} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQueryState({
            q: qInput,
            role: roleFilter,
            status: statusFilter,
            page: 1,
          });
        }}
        data-testid="admin-users-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-4"
      >
        <div>
          <label
            htmlFor="admin-users-search-input"
            className="block text-xs font-medium text-slate-700"
          >
            Cari Email / Nama
          </label>
          <input
            id="admin-users-search-input"
            type="text"
            data-testid="admin-users-search-input"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="Email atau nama"
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="admin-users-role-filter"
            className="block text-xs font-medium text-slate-700"
          >
            Filter Role
          </label>
          <select
            id="admin-users-role-filter"
            data-testid="admin-users-role-filter"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as "" | UserRole)}
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">Semua Role</option>
            <option value="CUSTOMER">CUSTOMER</option>
            <option value="CS">CS</option>
            <option value="ADMIN">ADMIN</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="admin-users-status-filter"
            className="block text-xs font-medium text-slate-700"
          >
            Filter Status
          </label>
          <select
            id="admin-users-status-filter"
            data-testid="admin-users-status-filter"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as "" | UserStatus)
            }
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">Semua Status</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
          </select>
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            data-testid="admin-users-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
          >
            Filter
          </button>
          <button
            type="button"
            data-testid="admin-users-filter-reset"
            onClick={() => {
              setQInput("");
              setRoleFilter("");
              setStatusFilter("");
              setQueryState({ q: "", role: "", status: "", page: 1 });
            }}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="admin-users" label="Memuat daftar pengguna..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState area="admin-users" title="Pengguna tidak ditemukan" />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="admin-users-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Email & Nama</th>
                  <th className="px-3 py-2.5">Status Saat Ini</th>
                  <th className="px-3 py-2.5">Ubah Role</th>
                  <th className="px-3 py-2.5">Ubah Status</th>
                  <th className="px-3 py-2.5 text-right">Simpan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((u) => {
                  const edit = draftEdits[u.id] ?? {
                    role: u.role,
                    status: u.status,
                  };
                  return (
                    <tr
                      key={u.id}
                      data-testid={`admin-users-row-${u.id}`}
                      className="hover:bg-slate-50"
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">
                          {u.email}
                        </div>
                        <div className="text-xs text-slate-600">
                          {u.full_name}
                        </div>
                        <div className="font-mono text-[11px] text-slate-400">
                          {u.id}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge value={u.role} />
                          <StatusBadge value={u.status} />
                        </div>
                        {u.locked_until && (
                          <div className="mt-1 text-[11px] text-red-700">
                            Locked s/d {formatUtcTimestamp(u.locked_until)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          aria-label={`Ubah role ${u.email}`}
                          data-testid={`admin-users-role-select-${u.id}`}
                          value={edit.role}
                          onChange={(e) =>
                            setDraftEdits((prev) => ({
                              ...prev,
                              [u.id]: {
                                ...edit,
                                role: e.target.value as UserRole,
                              },
                            }))
                          }
                          className="rounded border border-slate-300 px-2 py-1 text-xs"
                        >
                          <option value="CUSTOMER">CUSTOMER</option>
                          <option value="CS">CS</option>
                          <option value="ADMIN">ADMIN</option>
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          aria-label={`Ubah status ${u.email}`}
                          data-testid={`admin-users-status-select-${u.id}`}
                          value={edit.status}
                          onChange={(e) =>
                            setDraftEdits((prev) => ({
                              ...prev,
                              [u.id]: {
                                ...edit,
                                status: e.target.value as UserStatus,
                              },
                            }))
                          }
                          className="rounded border border-slate-300 px-2 py-1 text-xs"
                        >
                          <option value="ACTIVE">ACTIVE</option>
                          <option value="SUSPENDED">SUSPENDED</option>
                        </select>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={savingId === u.id}
                          data-testid={`admin-users-save-${u.id}`}
                          onClick={() => void handleSaveUser(u.id)}
                          className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          {savingId === u.id ? "..." : "Simpan"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="admin-users"
            page={data.page}
            totalPages={data.total_pages}
            total={data.total}
            onPageChange={(nextPage) =>
              setQueryState((prev) => ({ ...prev, page: nextPage }))
            }
          />
        </>
      )}
    </div>
  );
}

export default function AdminUsersPage() {
  return (
    <RoleGuard allowedRoles={["ADMIN"]} area="admin-users">
      <AdminUsersContent />
    </RoleGuard>
  );
}
