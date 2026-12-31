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
import { formatRupiah, formatUtcTimestamp } from "@/lib/format";
import type { Order, OrderStatus, PaginatedResponse } from "@/lib/types";

const ALL_ORDER_STATUSES: OrderStatus[] = [
  "DRAFT",
  "PENDING_PAYMENT",
  "PAID",
  "PROCESSING",
  "COMPLETED",
  "CANCELLED",
  "EXPIRED",
  "REFUND_REQUESTED",
  "REFUNDED",
  "REFUND_REJECTED",
];

function CustomerOrdersContent() {
  const [statusInput, setStatusInput] = useState<"" | OrderStatus>("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");

  const [queryState, setQueryState] = useState<{
    status: "" | OrderStatus;
    dateFrom: string;
    dateTo: string;
    page: number;
  }>({
    status: "",
    dateFrom: "",
    dateTo: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<Order> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.status) {
        params.set("status", queryState.status);
      }
      if (queryState.dateFrom) {
        params.set("date_from", `${queryState.dateFrom}T00:00:00Z`);
      }
      if (queryState.dateTo) {
        params.set("date_to", `${queryState.dateTo}T23:59:59Z`);
      }
      const res = await apiRequest<PaginatedResponse<Order>>(
        `/orders?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const handleFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setQueryState({
      status: statusInput,
      dateFrom: dateFromInput,
      dateTo: dateToInput,
      page: 1,
    });
  };

  const handleReset = () => {
    setStatusInput("");
    setDateFromInput("");
    setDateToInput("");
    setQueryState({ status: "", dateFrom: "", dateTo: "", page: 1 });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1
            data-testid="orders-heading-text"
            className="text-xl font-bold text-slate-900"
          >
            Daftar Order Saya
          </h1>
          <p className="text-xs text-slate-600">
            Pantau status pembayaran, invoice, dan riwayat pembelian Anda.
          </p>
        </div>
        <Link
          href="/catalog"
          data-testid="orders-new-link"
          className="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
        >
          + Belanja Baru
        </Link>
      </div>

      <ApiErrorAlert area="orders" error={error} />

      <form
        onSubmit={handleFilter}
        data-testid="orders-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-4"
      >
        <div>
          <label
            htmlFor="orders-status-select"
            className="block text-xs font-medium text-slate-700"
          >
            Status
          </label>
          <select
            id="orders-status-select"
            data-testid="orders-status-select"
            value={statusInput}
            onChange={(e) => setStatusInput(e.target.value as "" | OrderStatus)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="">Semua Status</option>
            {ALL_ORDER_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="orders-date-from-input"
            className="block text-xs font-medium text-slate-700"
          >
            Dari Tanggal (UTC)
          </label>
          <input
            id="orders-date-from-input"
            type="date"
            data-testid="orders-date-from-input"
            value={dateFromInput}
            onChange={(e) => setDateFromInput(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="orders-date-to-input"
            className="block text-xs font-medium text-slate-700"
          >
            Sampai Tanggal (UTC)
          </label>
          <input
            id="orders-date-to-input"
            type="date"
            data-testid="orders-date-to-input"
            value={dateToInput}
            onChange={(e) => setDateToInput(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            data-testid="orders-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Filter
          </button>
          <button
            type="button"
            data-testid="orders-filter-reset"
            onClick={handleReset}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="orders" label="Memuat daftar order..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="orders"
          title="Belum ada order"
          description="Silakan pilih paket digital dari halaman Katalog untuk membuat order baru."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="orders-list-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Order ID</th>
                  <th className="px-3 py-2.5">Waktu Dibuat</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Total</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((ord) => (
                  <tr
                    key={ord.id}
                    data-testid={`orders-row-${ord.id}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      {ord.id}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {formatUtcTimestamp(ord.created_at)}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={ord.status}
                        testId={`orders-status-${ord.id}`}
                      />
                    </td>
                    <td
                      data-testid={`orders-total-${ord.id}`}
                      data-amount={ord.total}
                      className="px-3 py-2.5 text-right font-semibold tabular-nums"
                    >
                      {formatRupiah(ord.total)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Link
                        href={`/orders/${ord.id}`}
                        data-testid={`orders-detail-link-${ord.id}`}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        Detail
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="orders"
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

export default function OrdersPage() {
  return (
    <RoleGuard allowedRoles={["CUSTOMER"]} area="orders">
      <CustomerOrdersContent />
    </RoleGuard>
  );
}
