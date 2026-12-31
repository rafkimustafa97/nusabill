"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RoleGuard } from "@/components/AuthProvider";
import {
  ApiErrorAlert,
  EmptyState,
  LoadingState,
  PaginationControls,
  StatusBadge,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatUtcTimestamp } from "@/lib/format";
import type { CustomerSummary, PaginatedResponse, UserStatus } from "@/lib/types";

function CsCustomersContent() {
  const [qInput, setQInput] = useState("");
  const [statusInput, setStatusInput] = useState<"" | UserStatus>("");

  const [queryState, setQueryState] = useState<{
    q: string;
    status: "" | UserStatus;
    page: number;
  }>({
    q: "",
    status: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<CustomerSummary> | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.q.trim()) {
        params.set("q", queryState.q.trim());
      }
      if (queryState.status) {
        params.set("status", queryState.status);
      }
      const res = await apiRequest<PaginatedResponse<CustomerSummary>>(
        `/customers?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setQueryState({ q: qInput, status: statusInput, page: 1 });
  };

  const handleReset = () => {
    setQInput("");
    setStatusInput("");
    setQueryState({ q: "", status: "", page: 1 });
  };

  return (
    <div className="space-y-4">
      <div>
        <h1
          data-testid="cs-customers-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Direktori & Pencarian Customer
        </h1>
        <p className="text-xs text-slate-600">
          Cari pelanggan berdasarkan nama atau email untuk membuat order atau memeriksa riwayat transaksi.
        </p>
      </div>

      <ApiErrorAlert area="cs-customers" error={error} />

      <form
        onSubmit={handleSearch}
        data-testid="cs-customers-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-4"
      >
        <div className="sm:col-span-2">
          <label
            htmlFor="cs-customers-search-input"
            className="block text-xs font-medium text-slate-700"
          >
            Cari Email / Nama Lengkap
          </label>
          <input
            id="cs-customers-search-input"
            type="text"
            data-testid="cs-customers-search-input"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="customer@nusabill.test"
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="cs-customers-status-select"
            className="block text-xs font-medium text-slate-700"
          >
            Status Akun
          </label>
          <select
            id="cs-customers-status-select"
            data-testid="cs-customers-status-select"
            value={statusInput}
            onChange={(e) => setStatusInput(e.target.value as "" | UserStatus)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="">Semua Status</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
          </select>
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            data-testid="cs-customers-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Cari
          </button>
          <button
            type="button"
            data-testid="cs-customers-filter-reset"
            onClick={handleReset}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="cs-customers" label="Mencari data customer..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="cs-customers"
          title="Customer tidak ditemukan"
          description="Tidak ada akun CUSTOMER yang cocok dengan kriteria pencarian."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="cs-customers-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Customer ID</th>
                  <th className="px-3 py-2.5">Email</th>
                  <th className="px-3 py-2.5">Nama Lengkap</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Terdaftar</th>
                  <th className="px-3 py-2.5 text-right">Aksi CS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((cust) => (
                  <tr
                    key={cust.id}
                    data-testid={`cs-customers-row-${cust.id}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      {cust.id}
                    </td>
                    <td
                      data-testid={`cs-customers-email-${cust.id}`}
                      className="px-3 py-2.5 font-medium text-slate-900"
                    >
                      {cust.email}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">
                      {cust.full_name}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={cust.status}
                        testId={`cs-customers-status-${cust.id}`}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {formatUtcTimestamp(cust.created_at)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Link
                          href={`/cs/orders?customer_id=${encodeURIComponent(
                            cust.id
                          )}`}
                          data-testid={`cs-customers-create-order-${cust.id}`}
                          className="rounded bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white"
                        >
                          Buat Order
                        </Link>
                        <Link
                          href={`/cs/orders?filter_customer_id=${encodeURIComponent(
                            cust.id
                          )}`}
                          data-testid={`cs-customers-view-orders-${cust.id}`}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                        >
                          Lihat Order
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="cs-customers"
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

export default function CsCustomersPage() {
  return (
    <RoleGuard allowedRoles={["CS", "ADMIN"]} area="cs-customers">
      <CsCustomersContent />
    </RoleGuard>
  );
}
