"use client";

import React, { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RoleGuard, useAuth } from "@/components/AuthProvider";
import {
  ApiErrorAlert,
  LoadingState,
  StatusBadge,
  ToastBanner,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import {
  formatRupiah,
  formatUtcTimestamp,
  generateIdempotencyKey,
} from "@/lib/format";
import type { Order, OrderPayResult, OrderStatus, Refund } from "@/lib/types";

function OrderDetailContent({ orderId }: { orderId: string }) {
  const { user } = useAuth();
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [promoCode, setPromoCode] = useState("");
  const [payNote, setPayNote] = useState("");
  const [payIdemKey, setPayIdemKey] = useState(() =>
    generateIdempotencyKey("pay")
  );
  const [refundReason, setRefundReason] = useState("");
  const [showInvoicePreview, setShowInvoicePreview] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<Order>(`/orders/${orderId}`);
      setOrder(res);
    } catch (err) {
      setOrder(null);
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void loadOrder();
  }, [loadOrder]);

  const handleSubmitDraft = async () => {
    setError(null);
    setToast(null);
    setBusyAction("submit");
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/submit`, {
        method: "POST",
      });
      setOrder(updated);
      setToast("Order DRAFT berhasil diajukan ke PENDING_PAYMENT (batas bayar 15 menit).");
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoCode.trim()) {
      return;
    }
    setError(null);
    setToast(null);
    setBusyAction("promo");
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/apply-promo`, {
        method: "POST",
        body: { code: promoCode.trim() },
      });
      setOrder(updated);
      setToast(
        `Kode promo ${promoCode.trim().toUpperCase()} diterapkan (Diskon ${formatRupiah(
          updated.discount
        )}).`
      );
      setPromoCode("");
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemovePromo = async () => {
    setError(null);
    setToast(null);
    setBusyAction("remove-promo");
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/promo`, {
        method: "DELETE",
      });
      setOrder(updated);
      setToast("Kode promo berhasil dilepas dari order.");
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePayOrder = async () => {
    setError(null);
    setToast(null);
    setBusyAction("pay");
    try {
      const res = await apiRequest<OrderPayResult>(`/orders/${orderId}/pay`, {
        method: "POST",
        headers: { "Idempotency-Key": payIdemKey },
        body: payNote.trim() ? { note: payNote.trim() } : {},
      });
      setOrder(res.order);
      setPayIdemKey(generateIdempotencyKey("pay"));
      if (res.attempt_status === "PAID") {
        setToast(
          `Pembayaran berhasil! Sisa saldo wallet: ${formatRupiah(
            res.wallet_balance
          )}.`
        );
      } else {
        setToast(
          `Status attempt pembayaran: ${res.attempt_status}. Status order: ${res.order.status}.`
        );
      }
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelOrder = async () => {
    setError(null);
    setToast(null);
    setBusyAction("cancel");
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/cancel`, {
        method: "POST",
      });
      setOrder(updated);
      setToast("Order berhasil dibatalkan.");
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdvanceStatus = async (targetStatus: OrderStatus) => {
    setError(null);
    setToast(null);
    setBusyAction(`status-${targetStatus}`);
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/status`, {
        method: "POST",
        body: { status: targetStatus },
      });
      setOrder(updated);
      setToast(`Status pemenuhan order diperbarui ke ${updated.status}.`);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequestRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);
    setBusyAction("refund");
    try {
      const refund = await apiRequest<Refund>(`/orders/${orderId}/refund`, {
        method: "POST",
        body: { reason: refundReason },
      });
      setRefundReason("");
      await loadOrder();
      setToast(
        `Pengajuan refund (${refund.id}) sebesar ${formatRupiah(
          refund.amount
        )} berhasil dikirim.`
      );
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const backHref = user?.role === "CUSTOMER" ? "/orders" : "/cs/orders";
  const isStaff = user?.role === "CS" || user?.role === "ADMIN";
  const isEditableUnpaid =
    order && (order.status === "DRAFT" || order.status === "PENDING_PAYMENT");
  const canRequestRefund =
    order &&
    order.total > 0 &&
    (order.status === "PAID" || order.status === "COMPLETED");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={backHref}
          data-testid="order-back-link"
          className="text-xs font-semibold text-slate-700 underline"
        >
          &larr; Kembali ke Daftar Order
        </Link>
        <button
          type="button"
          data-testid="order-refresh-button"
          onClick={() => void loadOrder()}
          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
        >
          Muat Ulang
        </button>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="order" error={error} />

      {loading ? (
        <LoadingState area="order" label="Memuat detail order..." />
      ) : order ? (
        <div className="space-y-4">
          <section
            data-testid="order-detail-card"
            className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <div className="text-xs text-slate-500">Order ID</div>
                <h1
                  data-testid="order-id-heading"
                  className="break-all font-mono text-sm font-bold text-slate-900 sm:text-base"
                >
                  {order.id}
                </h1>
                <div className="mt-1 text-xs text-slate-600">
                  Dibuat: {formatUtcTimestamp(order.created_at)}
                </div>
                {order.expires_at && (
                  <div
                    data-testid="order-expires-text"
                    className="text-xs text-amber-800"
                  >
                    Batas Bayar: {formatUtcTimestamp(order.expires_at)}
                  </div>
                )}
                {order.paid_at && (
                  <div
                    data-testid="order-paid-text"
                    className="text-xs text-emerald-800"
                  >
                    Dibayar: {formatUtcTimestamp(order.paid_at)}
                  </div>
                )}
              </div>

              <div className="text-right">
                <StatusBadge value={order.status} testId="order-status-badge" />
                {isStaff && (
                  <div
                    data-testid="order-owner-id"
                    className="mt-1 font-mono text-[11px] text-slate-500"
                  >
                    Customer: {order.user_id}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table
                data-testid="order-items-table"
                className="min-w-full divide-y divide-slate-200 text-left text-sm"
              >
                <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Product ID</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Harga Satuan</th>
                    <th className="px-3 py-2 text-right">Subtotal Item</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {order.items.map((item) => (
                    <tr
                      key={item.id}
                      data-testid={`order-item-row-${item.id}`}
                    >
                      <td className="px-3 py-2 font-mono text-xs text-slate-700">
                        {item.product_id}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {item.qty}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatRupiah(item.unit_price)}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">
                        {formatRupiah(item.line_total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 ml-auto max-w-xs space-y-1.5 border-t border-slate-200 pt-3 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span
                  data-testid="order-subtotal-amount"
                  data-amount={order.subtotal}
                  className="tabular-nums font-medium"
                >
                  {formatRupiah(order.subtotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Diskon Promo</span>
                <span
                  data-testid="order-discount-amount"
                  data-amount={order.discount}
                  className="tabular-nums font-medium text-emerald-700"
                >
                  {order.discount > 0
                    ? `-${formatRupiah(order.discount)}`
                    : formatRupiah(0)}
                </span>
              </div>
              <div className="flex justify-between border-t border-slate-900 pt-1.5 text-base font-bold">
                <span>Total Bayar</span>
                <span
                  data-testid="order-total-amount"
                  data-amount={order.total}
                  className="tabular-nums"
                >
                  {formatRupiah(order.total)}
                </span>
              </div>
            </div>
          </section>

          {/* Promo & Unpaid Actions */}
          {isEditableUnpaid && (
            <section
              data-testid="order-unpaid-actions-panel"
              className="grid grid-cols-1 gap-4 md:grid-cols-2"
            >
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-bold text-slate-900">Kode Promo</h2>
                <form
                  onSubmit={handleApplyPromo}
                  className="mt-2 flex flex-wrap gap-2"
                >
                  <input
                    type="text"
                    aria-label="Kode Promo"
                    data-testid="order-promo-input"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value)}
                    placeholder="Contoh: HEMAT10"
                    className="flex-1 rounded border border-slate-300 px-3 py-1.5 text-sm uppercase"
                  />
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    data-testid="order-promo-apply"
                    className="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Pakai Promo
                  </button>
                  {order.promo_id && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      data-testid="order-promo-remove"
                      onClick={handleRemovePromo}
                      className="rounded border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-800 disabled:opacity-50"
                    >
                      Lepas Promo
                    </button>
                  )}
                </form>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Tindakan Pembayaran
                </h2>

                {order.status === "DRAFT" ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      data-testid="order-submit-button"
                      onClick={handleSubmitDraft}
                      className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Ajukan Pembayaran (Submit Draft)
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      data-testid="order-cancel-button"
                      onClick={handleCancelOrder}
                      className="rounded border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800 disabled:opacity-50"
                    >
                      Batalkan Order
                    </button>
                  </div>
                ) : (
                  <div className="mt-2 space-y-2">
                    <input
                      type="text"
                      aria-label="Catatan pembayaran"
                      data-testid="order-pay-note-input"
                      value={payNote}
                      onChange={(e) => {
                        setPayNote(e.target.value);
                        setPayIdemKey(generateIdempotencyKey("pay"));
                      }}
                      placeholder="Catatan pembayaran (opsional)"
                      className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        data-testid="order-pay-button"
                        onClick={handlePayOrder}
                        className="rounded bg-emerald-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {busyAction === "pay"
                          ? "Memproses Pembayaran..."
                          : `Bayar dengan Wallet (${formatRupiah(order.total)})`}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        data-testid="order-cancel-button"
                        onClick={handleCancelOrder}
                        className="rounded border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800 disabled:opacity-50"
                      >
                        Batalkan Order
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Invoice Viewer for Paid & Post-Paid Orders */}
          {order.paid_at && (
            <section
              data-testid="order-invoice-panel"
              className="rounded-lg border border-slate-200 bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Faktur / Invoice Resmi
                  </h2>
                  <p className="text-xs text-slate-600">
                    Invoice HTML diterbitkan otomatis saat order lunas.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="order-invoice-preview-toggle"
                    onClick={() => setShowInvoicePreview((prev) => !prev)}
                    className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    {showInvoicePreview
                      ? "Tutup Pratinjau Invoice"
                      : "Lihat Invoice di Halaman"}
                  </button>
                  <a
                    href={`/api/backend/orders/${order.id}/invoice`}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="order-invoice-open-link"
                    className="rounded bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Buka Invoice (Tab Baru)
                  </a>
                </div>
              </div>

              {showInvoicePreview && (
                <div className="mt-3 overflow-hidden rounded border border-slate-300">
                  <iframe
                    title={`Invoice ${order.id}`}
                    data-testid="order-invoice-iframe"
                    src={`/api/backend/orders/${order.id}/invoice`}
                    className="h-[520px] w-full bg-white"
                  />
                </div>
              )}
            </section>
          )}

          {/* Staff Fulfillment Progression (CS / ADMIN) */}
          {isStaff &&
            (order.status === "PAID" || order.status === "PROCESSING") && (
              <section
                data-testid="order-fulfillment-panel"
                className="rounded-lg border border-slate-200 bg-white p-4"
              >
                <h2 className="text-sm font-bold text-slate-900">
                  Progres Pemenuhan Order (Staf CS / Admin)
                </h2>
                <div className="mt-2 flex flex-wrap gap-2">
                  {order.status === "PAID" && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      data-testid="order-fulfillment-process-button"
                      onClick={() => handleAdvanceStatus("PROCESSING")}
                      className="rounded bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Ubah ke PROCESSING
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    data-testid="order-fulfillment-complete-button"
                    onClick={() => handleAdvanceStatus("COMPLETED")}
                    className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Selesaikan (COMPLETED)
                  </button>
                </div>
              </section>
            )}

          {/* Refund Request Form */}
          {canRequestRefund && (
            <section
              data-testid="order-refund-panel"
              className="rounded-lg border border-slate-200 bg-white p-4"
            >
              <h2 className="text-sm font-bold text-slate-900">
                Ajukan Pengembalian Dana (Refund)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Maksimal 7 hari sejak pembayaran. Nominal refund sebesar{" "}
                <strong className="tabular-nums">
                  {formatRupiah(order.total)}
                </strong>{" "}
                dikembalikan ke saldo Wallet setelah disetujui.
              </p>
              <form onSubmit={handleRequestRefund} className="mt-3 space-y-2">
                <textarea
                  rows={2}
                  required
                  aria-label="Alasan pengajuan refund"
                  data-testid="order-refund-reason-input"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder="Tuliskan alasan pengajuan refund..."
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
                />
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  data-testid="order-refund-submit"
                  className="rounded bg-indigo-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
                >
                  {busyAction === "refund"
                    ? "Mengirim Pengajuan..."
                    : "Kirim Pengajuan Refund"}
                </button>
              </form>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <RoleGuard allowedRoles={["CUSTOMER", "CS", "ADMIN"]} area="order">
      <OrderDetailContent orderId={id} />
    </RoleGuard>
  );
}
