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
  ToastBanner,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatRupiah, formatUtcTimestamp } from "@/lib/format";
import type { PaginatedResponse, Refund, RefundStatus } from "@/lib/types";

function CsRefundsContent() {
  const [statusInput, setStatusInput] = useState<"" | RefundStatus>("");
  const [orderIdInput, setOrderIdInput] = useState("");
  const [queryState, setQueryState] = useState<{
    status: "" | RefundStatus;
    orderId: string;
    page: number;
  }>({
    status: "",
    orderId: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<Refund> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>(
    {}
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.status) {
        params.set("status", queryState.status);
      }
      if (queryState.orderId.trim()) {
        params.set("order_id", queryState.orderId.trim());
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
  }, [queryState]);

  useEffect(() => {
    void loadRefunds();
  }, [loadRefunds]);

  const handleApprove = async (refundId: string) => {
    setError(null);
    setToast(null);
    setBusyId(refundId);
    try {
      const note = (decisionNotes[refundId] ?? "").trim();
      const res = await apiRequest<Refund>(`/refunds/${refundId}/approve`, {
        method: "POST",
        body: note ? { reason: note } : {},
      });
      setToast(
        `Refund ${res.id} sebesar ${formatRupiah(
          res.amount
        )} berhasil DISETUJUI (APPROVED).`
      );
      await loadRefunds();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (refundId: string) => {
    setError(null);
    setToast(null);
    setBusyId(refundId);
    try {
      const note = decisionNotes[refundId] ?? "";
      const res = await apiRequest<Refund>(`/refunds/${refundId}/reject`, {
        method: "POST",
        body: { reason: note },
      });
      setToast(`Refund ${res.id} telah DITOLAK (REJECTED).`);
      await loadRefunds();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1
          data-testid="cs-refunds-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Antrian & Keputusan Refund
        </h1>
        <p className="text-xs text-slate-600">
          Batas approve CS maksimal Rp 500.000 (di atasnya wajib ADMIN). Pengaju refund tidak boleh memutus pengajuannya sendiri (BR-23).
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="cs-refunds" error={error} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQueryState({
            status: statusInput,
            orderId: orderIdInput,
            page: 1,
          });
        }}
        data-testid="cs-refunds-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-4"
      >
        <div>
          <label
            htmlFor="cs-refunds-status-select"
            className="block text-xs font-medium text-slate-700"
          >
            Status Refund
          </label>
          <select
            id="cs-refunds-status-select"
            data-testid="cs-refunds-status-select"
            value={statusInput}
            onChange={(e) =>
              setStatusInput(e.target.value as "" | RefundStatus)
            }
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="">Semua Status</option>
            <option value="REQUESTED">REQUESTED</option>
            <option value="APPROVED">APPROVED</option>
            <option value="REJECTED">REJECTED</option>
          </select>
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor="cs-refunds-order-id-input"
            className="block text-xs font-medium text-slate-700"
          >
            Order ID (UUID Opsional)
          </label>
          <input
            id="cs-refunds-order-id-input"
            type="text"
            data-testid="cs-refunds-order-id-input"
            value={orderIdInput}
            onChange={(e) => setOrderIdInput(e.target.value)}
            placeholder="UUID Order"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            data-testid="cs-refunds-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
          >
            Filter
          </button>
          <button
            type="button"
            data-testid="cs-refunds-filter-reset"
            onClick={() => {
              setStatusInput("");
              setOrderIdInput("");
              setQueryState({ status: "", orderId: "", page: 1 });
            }}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="cs-refunds" label="Memuat daftar refund..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="cs-refunds"
          title="Tidak ada data refund"
          description="Belum ada pengajuan refund yang sesuai filter."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="cs-refunds-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Refund / Order</th>
                  <th className="px-3 py-2.5">Alasan & Pengaju</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Nominal</th>
                  <th className="px-3 py-2.5">Keputusan Staf</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((rf) => (
                  <tr
                    key={rf.id}
                    data-testid={`cs-refunds-row-${rf.id}`}
                    className="align-top hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      <div>ID: {rf.id}</div>
                      <div className="mt-0.5">
                        Order:{" "}
                        <Link
                          href={`/orders/${rf.order_id}`}
                          data-testid={`cs-refunds-order-link-${rf.id}`}
                          className="font-semibold text-slate-900 underline"
                        >
                          {rf.order_id.slice(0, 8)}...
                        </Link>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {formatUtcTimestamp(rf.created_at)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-700">
                      <div>
                        <strong>Alasan:</strong> {rf.reason}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                        Pengaju: {rf.requested_by}
                      </div>
                      {rf.decision_reason && (
                        <div className="mt-0.5 text-slate-700">
                          <strong>Keputusan:</strong> {rf.decision_reason}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={rf.status}
                        testId={`cs-refunds-status-${rf.id}`}
                      />
                    </td>
                    <td
                      data-testid={`cs-refunds-amount-${rf.id}`}
                      data-amount={rf.amount}
                      className="px-3 py-2.5 text-right font-semibold tabular-nums"
                    >
                      {formatRupiah(rf.amount)}
                    </td>
                    <td className="px-3 py-2.5">
                      {rf.status === "REQUESTED" ? (
                        <div className="min-w-[210px] space-y-1.5">
                          <input
                            type="text"
                            aria-label={`Alasan keputusan refund ${rf.id}`}
                            data-testid={`cs-refunds-reason-input-${rf.id}`}
                            value={decisionNotes[rf.id] ?? ""}
                            onChange={(e) =>
                              setDecisionNotes((prev) => ({
                                ...prev,
                                [rf.id]: e.target.value,
                              }))
                            }
                            placeholder="Alasan (wajib bila Reject)"
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === rf.id}
                              data-testid={`cs-refunds-approve-${rf.id}`}
                              onClick={() => void handleApprove(rf.id)}
                              className="rounded bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busyId === rf.id}
                              data-testid={`cs-refunds-reject-${rf.id}`}
                              onClick={() => void handleReject(rf.id)}
                              className="rounded bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="font-mono text-[11px] text-slate-500">
                          Diputus: {formatUtcTimestamp(rf.decided_at)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="cs-refunds"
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

export default function CsRefundsPage() {
  return (
    <RoleGuard allowedRoles={["CS", "ADMIN"]} area="cs-refunds">
      <CsRefundsContent />
    </RoleGuard>
  );
}
