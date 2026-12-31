"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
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
import {
  formatRupiah,
  formatUtcTimestamp,
  generateIdempotencyKey,
} from "@/lib/format";
import type {
  CustomerSummary,
  Order,
  OrderStatus,
  PaginatedResponse,
  Product,
  Refund,
} from "@/lib/types";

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

function CsOrdersInner() {
  const searchParams = useSearchParams();
  const prefilledCustomerId = searchParams.get("customer_id") ?? "";
  const prefilledFilterCustomer = searchParams.get("filter_customer_id") ?? "";

  // Reference options for CS order creation
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  // Create on-behalf order state
  const [targetCustomerId, setTargetCustomerId] = useState(prefilledCustomerId);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [qty, setQty] = useState<number>(1);
  const [asDraft, setAsDraft] = useState<boolean>(false);
  const [creating, setCreating] = useState<boolean>(false);

  // Order list filter state
  const [filterStatus, setFilterStatus] = useState<"" | OrderStatus>("");
  const [filterCustomerId, setFilterCustomerId] = useState(
    prefilledFilterCustomer
  );
  const [queryState, setQueryState] = useState<{
    status: "" | OrderStatus;
    customerId: string;
    page: number;
  }>({
    status: "",
    customerId: prefilledFilterCustomer,
    page: 1,
  });

  const [ordersData, setOrdersData] =
    useState<PaginatedResponse<Order> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Refund modal on behalf of customer
  const [refundOrderId, setRefundOrderId] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (prefilledCustomerId) {
      setTargetCustomerId(prefilledCustomerId);
    }
  }, [prefilledCustomerId]);

  useEffect(() => {
    const loadReferenceLists = async () => {
      try {
        const [custRes, prodRes] = await Promise.all([
          apiRequest<PaginatedResponse<CustomerSummary>>(
            "/customers?status=ACTIVE&page_size=50"
          ),
          apiRequest<PaginatedResponse<Product>>("/products?page_size=100"),
        ]);
        setCustomers(custRes.items);
        const activeProducts = prodRes.items.filter((p) => p.active);
        setProducts(activeProducts);
        if (activeProducts.length > 0) {
          setSelectedProductId((prev) => prev || activeProducts[0].id);
        }
      } catch {
        // Handled by primary orders load if unauthorized
      }
    };
    void loadReferenceLists();
  }, []);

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
      if (queryState.customerId.trim()) {
        params.set("customer_id", queryState.customerId.trim());
      }
      const res = await apiRequest<PaginatedResponse<Order>>(
        `/orders?${params.toString()}`
      );
      setOrdersData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const handleCreateOnBehalf = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);
    setCreating(true);
    try {
      const created = await apiRequest<Order>("/orders", {
        method: "POST",
        headers: { "Idempotency-Key": generateIdempotencyKey("cs-ord") },
        body: {
          customer_id: targetCustomerId.trim() || null,
          items: [{ product_id: selectedProductId, qty }],
          as_draft: asDraft,
        },
      });
      setToast(
        `Order ${created.id} atas nama customer berhasil dibuat (${created.status}, Total ${formatRupiah(
          created.total
        )}).`
      );
      await loadOrders();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setCreating(false);
    }
  };

  const handleAdvanceStatus = async (
    orderId: string,
    targetStatus: OrderStatus
  ) => {
    setError(null);
    setToast(null);
    setBusyOrderId(orderId);
    try {
      const updated = await apiRequest<Order>(`/orders/${orderId}/status`, {
        method: "POST",
        body: { status: targetStatus },
      });
      setToast(`Order ${updated.id} diperbarui ke status ${updated.status}.`);
      await loadOrders();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleSubmitRefundOnBehalf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundOrderId) {
      return;
    }
    setError(null);
    setToast(null);
    setBusyOrderId(refundOrderId);
    try {
      const rf = await apiRequest<Refund>(`/orders/${refundOrderId}/refund`, {
        method: "POST",
        body: { reason: refundReason },
      });
      setToast(
        `Refund ${rf.id} atas nama customer berhasil diajukan (${formatRupiah(
          rf.amount
        )}).`
      );
      setRefundOrderId(null);
      setRefundReason("");
      await loadOrders();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setBusyOrderId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1
          data-testid="cs-orders-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Kelola Order & Pembuatan Order Atas Nama Customer
        </h1>
        <p className="text-xs text-slate-600">
          Buat order untuk pelanggan, pantau seluruh transaksi, majukan pemenuhan, atau ajukan refund atas nama customer.
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="cs-orders" error={error} />

      {/* Section 1: Create Order on behalf of Customer */}
      <section
        data-testid="cs-orders-create-panel"
        className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      >
        <h2 className="text-sm font-bold text-slate-900">
          Buat Order Baru Atas Nama Customer
        </h2>
        <form
          onSubmit={handleCreateOnBehalf}
          data-testid="cs-orders-create-form"
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div>
            <label
              htmlFor="cs-orders-customer-select"
              className="block text-xs font-medium text-slate-700"
            >
              Pilih Customer Aktif (Pintasan)
            </label>
            <select
              id="cs-orders-customer-select"
              data-testid="cs-orders-customer-select"
              value={
                customers.some((c) => c.id === targetCustomerId)
                  ? targetCustomerId
                  : ""
              }
              onChange={(e) => setTargetCustomerId(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              <option value="">-- Pilih dari daftar / isi UUID manual --</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.email} ({c.full_name})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="cs-orders-customer-id-input"
              className="block text-xs font-medium text-slate-700"
            >
              Customer ID (UUID Wajib)
            </label>
            <input
              id="cs-orders-customer-id-input"
              type="text"
              required
              data-testid="cs-orders-customer-id-input"
              value={targetCustomerId}
              onChange={(e) => setTargetCustomerId(e.target.value)}
              placeholder="UUID Customer"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="cs-orders-product-select"
              className="block text-xs font-medium text-slate-700"
            >
              Produk Digital
            </label>
            <select
              id="cs-orders-product-select"
              required
              data-testid="cs-orders-product-select"
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  [{p.sku}] {p.name} — {formatRupiah(p.price)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="cs-orders-qty-input"
              className="block text-xs font-medium text-slate-700"
            >
              Jumlah (Qty)
            </label>
            <input
              id="cs-orders-qty-input"
              type="number"
              min={1}
              max={10000}
              required
              data-testid="cs-orders-qty-input"
              value={qty}
              onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                data-testid="cs-orders-draft-checkbox"
                checked={asDraft}
                onChange={(e) => setAsDraft(e.target.checked)}
              />
              Buat sebagai DRAFT
            </label>

            <button
              type="submit"
              disabled={creating || !selectedProductId}
              data-testid="cs-orders-create-submit"
              className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {creating ? "Membuat Order..." : "Buat Order untuk Customer"}
            </button>
          </div>
        </form>
      </section>

      {/* Section 2: All Orders Table */}
      <section className="space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQueryState({
              status: filterStatus,
              customerId: filterCustomerId,
              page: 1,
            });
          }}
          data-testid="cs-orders-filter-form"
          className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-4"
        >
          <div>
            <label
              htmlFor="cs-orders-status-select"
              className="block text-xs font-medium text-slate-700"
            >
              Filter Status
            </label>
            <select
              id="cs-orders-status-select"
              data-testid="cs-orders-status-select"
              value={filterStatus}
              onChange={(e) =>
                setFilterStatus(e.target.value as "" | OrderStatus)
              }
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

          <div className="sm:col-span-2">
            <label
              htmlFor="cs-orders-filter-customer-input"
              className="block text-xs font-medium text-slate-700"
            >
              Filter Customer ID (Opsional)
            </label>
            <input
              id="cs-orders-filter-customer-input"
              type="text"
              data-testid="cs-orders-filter-customer-input"
              value={filterCustomerId}
              onChange={(e) => setFilterCustomerId(e.target.value)}
              placeholder="UUID Customer"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              data-testid="cs-orders-filter-submit"
              className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
            >
              Filter
            </button>
            <button
              type="button"
              data-testid="cs-orders-filter-reset"
              onClick={() => {
                setFilterStatus("");
                setFilterCustomerId("");
                setQueryState({ status: "", customerId: "", page: 1 });
              }}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Reset
            </button>
          </div>
        </form>

        {loading ? (
          <LoadingState area="cs-orders" label="Memuat seluruh order..." />
        ) : !ordersData || ordersData.items.length === 0 ? (
          <EmptyState
            area="cs-orders"
            title="Tidak ada data order"
            description="Belum ada order yang sesuai dengan filter."
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table
                data-testid="cs-orders-table"
                className="min-w-full divide-y divide-slate-200 text-left text-sm"
              >
                <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Order ID</th>
                    <th className="px-3 py-2.5">Customer ID</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-3 py-2.5 text-right">Aksi Staf</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ordersData.items.map((ord) => (
                    <tr
                      key={ord.id}
                      data-testid={`cs-orders-row-${ord.id}`}
                      className="hover:bg-slate-50"
                    >
                      <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                        <div>{ord.id}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatUtcTimestamp(ord.created_at)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                        {ord.user_id}
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge
                          value={ord.status}
                          testId={`cs-orders-status-${ord.id}`}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                        {formatRupiah(ord.total)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <Link
                            href={`/orders/${ord.id}`}
                            data-testid={`cs-orders-detail-${ord.id}`}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                          >
                            Detail
                          </Link>
                          {ord.status === "PAID" && (
                            <button
                              type="button"
                              disabled={busyOrderId === ord.id}
                              data-testid={`cs-orders-process-${ord.id}`}
                              onClick={() =>
                                void handleAdvanceStatus(ord.id, "PROCESSING")
                              }
                              className="rounded bg-amber-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              PROCESSING
                            </button>
                          )}
                          {(ord.status === "PAID" ||
                            ord.status === "PROCESSING") && (
                            <button
                              type="button"
                              disabled={busyOrderId === ord.id}
                              data-testid={`cs-orders-complete-${ord.id}`}
                              onClick={() =>
                                void handleAdvanceStatus(ord.id, "COMPLETED")
                              }
                              className="rounded bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              COMPLETED
                            </button>
                          )}
                          {(ord.status === "PAID" ||
                            ord.status === "COMPLETED") &&
                            ord.total > 0 && (
                              <button
                                type="button"
                                data-testid={`cs-orders-refund-open-${ord.id}`}
                                onClick={() => {
                                  setRefundOrderId(ord.id);
                                  setRefundReason("");
                                }}
                                className="rounded bg-indigo-700 px-2.5 py-1 text-xs font-semibold text-white"
                              >
                                Ajukan Refund
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <PaginationControls
              area="cs-orders"
              page={ordersData.page}
              totalPages={ordersData.total_pages}
              total={ordersData.total}
              onPageChange={(nextPage) =>
                setQueryState((prev) => ({ ...prev, page: nextPage }))
              }
            />
          </>
        )}
      </section>

      {refundOrderId && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="cs-orders-refund-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-lg">
            <h3 className="text-base font-bold text-slate-900">
              Ajukan Refund Atas Nama Customer
            </h3>
            <p className="mt-1 font-mono text-xs text-slate-600">
              Order: {refundOrderId}
            </p>
            <form
              onSubmit={handleSubmitRefundOnBehalf}
              className="mt-3 space-y-3"
            >
              <textarea
                rows={3}
                required
                aria-label="Alasan pengajuan refund dari pelanggan"
                data-testid="cs-orders-refund-reason-input"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Alasan pengajuan refund dari pelanggan..."
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  data-testid="cs-orders-refund-cancel"
                  onClick={() => setRefundOrderId(null)}
                  className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={busyOrderId !== null}
                  data-testid="cs-orders-refund-submit"
                  className="rounded bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Kirim Pengajuan Refund
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CsOrdersPage() {
  return (
    <RoleGuard allowedRoles={["CS", "ADMIN"]} area="cs-orders">
      <Suspense fallback={<LoadingState area="cs-orders" />}>
        <CsOrdersInner />
      </Suspense>
    </RoleGuard>
  );
}
