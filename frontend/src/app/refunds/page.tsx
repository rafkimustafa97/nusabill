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
import type { PaginatedResponse, Refund, RefundStatus } from "@/lib/types";

function CustomerRefundsContent() {
  const [statusFilter, setStatusFilter] = useState<"" | RefundStatus>("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<Refund> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("page_size", "20");
      if (statusFilter) {
        params.set("status", statusFilter);
      }
      const res = await apiRequest<PaginatedResponse<Refund>>(
        `/refunds?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter]);

  useEffect(() => {
    void loadRefunds();
  }, [loadRefunds]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1
            data-testid="refunds-heading-text"
            className="text-xl font-bold text-slate-900"
          >
            Pengajuan Refund Saya
          </h1>
          <p className="text-xs text-slate-600">
            Status pengajuan pengembalian dana untuk order yang telah dibayar.
          </p>
        </div>

        <select
          aria-label="Filter Status Refund"
          data-testid="refunds-status-select"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as "" | RefundStatus);
            setPage(1);
          }}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs"
        >
          <option value="">Semua Status</option>
          <option value="REQUESTED">REQUESTED</option>
          <option value="APPROVED">APPROVED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      <ApiErrorAlert area="refunds" error={error} />

      {loading ? (
        <LoadingState area="refunds" label="Memuat riwayat refund..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="refunds"
          title="Belum ada pengajuan refund"
          description="Refund dapat diajukan dari halaman detail order yang berstatus PAID atau COMPLETED."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="refunds-list-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Refund ID</th>
                  <th className="px-3 py-2.5">Order</th>
                  <th className="px-3 py-2.5">Alasan & Keputusan</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Nominal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((rf) => (
                  <tr
                    key={rf.id}
                    data-testid={`refunds-row-${rf.id}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      <div>{rf.id.slice(0, 8)}...</div>
                      <div className="text-[11px] text-slate-500">
                        {formatUtcTimestamp(rf.created_at)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">
                      <Link
                        href={`/orders/${rf.order_id}`}
                        data-testid={`refunds-order-link-${rf.id}`}
                        className="font-semibold text-slate-900 underline"
                      >
                        {rf.order_id.slice(0, 8)}...
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-700">
                      <div>
                        <strong>Alasan:</strong> {rf.reason}
                      </div>
                      {rf.decision_reason && (
                        <div className="mt-0.5 text-slate-600">
                          <strong>Catatan Staf:</strong> {rf.decision_reason}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={rf.status}
                        testId={`refunds-status-${rf.id}`}
                      />
                    </td>
                    <td
                      data-testid={`refunds-amount-${rf.id}`}
                      data-amount={rf.amount}
                      className="px-3 py-2.5 text-right font-semibold tabular-nums"
                    >
                      {formatRupiah(rf.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="refunds"
            page={data.page}
            totalPages={data.total_pages}
            total={data.total}
            onPageChange={setPage}
          />
        </>
      )}
    </div>
  );
}

export default function RefundsPage() {
  return (
    <RoleGuard allowedRoles={["CUSTOMER"]} area="refunds">
      <CustomerRefundsContent />
    </RoleGuard>
  );
}
