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
import {
  formatBpsPercent,
  formatRupiah,
  formatUtcTimestamp,
  toUtcDatetimeLocalInput,
} from "@/lib/format";
import type { DiscountType, PaginatedResponse, Promo } from "@/lib/types";

function defaultValidWindow(): { from: string; to: string } {
  const now = new Date();
  const nextMonth = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  return {
    from: toUtcDatetimeLocalInput(now.toISOString()),
    to: toUtcDatetimeLocalInput(nextMonth.toISOString()),
  };
}

function AdminPromosContent() {
  const [qInput, setQInput] = useState("");
  const [activeFilter, setActiveFilter] = useState<"" | "true" | "false">("");
  const [queryState, setQueryState] = useState<{
    q: string;
    active: "" | "true" | "false";
    page: number;
  }>({
    q: "",
    active: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<Promo> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Create / Edit Form
  const initialWindow = defaultValidWindow();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [discountType, setDiscountType] = useState<DiscountType>("PERCENT");
  const [value, setValue] = useState("1000");
  const [maxDiscount, setMaxDiscount] = useState("25000");
  const [minSpend, setMinSpend] = useState("20000");
  const [quota, setQuota] = useState("100");
  const [validFrom, setValidFrom] = useState(initialWindow.from);
  const [validTo, setValidTo] = useState(initialWindow.to);
  const [active, setActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadPromos = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.q.trim()) {
        params.set("q", queryState.q.trim());
      }
      if (queryState.active !== "") {
        params.set("active", queryState.active);
      }
      const res = await apiRequest<PaginatedResponse<Promo>>(
        `/admin/promos?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadPromos();
  }, [loadPromos]);

  const resetForm = () => {
    const win = defaultValidWindow();
    setEditingId(null);
    setCode("");
    setDiscountType("PERCENT");
    setValue("1000");
    setMaxDiscount("25000");
    setMinSpend("20000");
    setQuota("100");
    setValidFrom(win.from);
    setValidTo(win.to);
    setActive(true);
  };

  const startEdit = (pr: Promo) => {
    setEditingId(pr.id);
    setCode(pr.code);
    setDiscountType(pr.discount_type);
    setValue(String(pr.value));
    setMaxDiscount(pr.max_discount !== null ? String(pr.max_discount) : "");
    setMinSpend(String(pr.min_spend));
    setQuota(String(pr.quota));
    setValidFrom(toUtcDatetimeLocalInput(pr.valid_from));
    setValidTo(toUtcDatetimeLocalInput(pr.valid_to));
    setActive(pr.active);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);
    setSubmitting(true);
    try {
      const payload = {
        code,
        discount_type: discountType,
        value: Math.trunc(Number(value)),
        max_discount:
          discountType === "PERCENT" && maxDiscount.trim() !== ""
            ? Math.trunc(Number(maxDiscount))
            : null,
        min_spend: Math.trunc(Number(minSpend || "0")),
        quota: Math.trunc(Number(quota)),
        valid_from: `${validFrom}:00Z`,
        valid_to: `${validTo}:00Z`,
        active,
      };

      if (editingId) {
        const updated = await apiRequest<Promo>(`/admin/promos/${editingId}`, {
          method: "PUT",
          body: payload,
        });
        setToast(`Promo ${updated.code} berhasil diperbarui.`);
      } else {
        const created = await apiRequest<Promo>("/admin/promos", {
          method: "POST",
          body: payload,
        });
        setToast(`Promo baru ${created.code} berhasil dibuat.`);
      }
      resetForm();
      await loadPromos();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSoftDelete = async (pr: Promo) => {
    setError(null);
    setToast(null);
    try {
      const deleted = await apiRequest<Promo>(`/admin/promos/${pr.id}`, {
        method: "DELETE",
      });
      setToast(`Promo ${deleted.code} dinonaktifkan (active=false).`);
      await loadPromos();
    } catch (err) {
      setError(toApiClientError(err));
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1
          data-testid="admin-promos-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Kelola Kode Promo (Admin)
        </h1>
        <p className="text-xs text-slate-600">
          Untuk tipe PERCENT gunakan satuan basis points integer (1000 bps = 10%, 10000 bps = 100%). Untuk FIXED gunakan integer Rupiah.
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="admin-promos" error={error} />

      <section
        data-testid="admin-promos-form-panel"
        className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      >
        <h2 className="text-sm font-bold text-slate-900">
          {editingId ? "Edit Kode Promo" : "Buat Kode Promo Baru"}
        </h2>
        <form
          onSubmit={handleSubmit}
          data-testid="admin-promos-form"
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div>
            <label
              htmlFor="admin-promos-code-input"
              className="block text-xs font-medium text-slate-700"
            >
              Kode Promo
            </label>
            <input
              id="admin-promos-code-input"
              type="text"
              required
              data-testid="admin-promos-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="PROMO2027"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 font-mono text-sm uppercase"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-type-select"
              className="block text-xs font-medium text-slate-700"
            >
              Tipe Diskon
            </label>
            <select
              id="admin-promos-type-select"
              data-testid="admin-promos-type-select"
              value={discountType}
              onChange={(e) => {
                const nextType = e.target.value as DiscountType;
                setDiscountType(nextType);
                if (nextType === "FIXED") {
                  setMaxDiscount("");
                }
              }}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              <option value="PERCENT">PERCENT (bps 1..10000)</option>
              <option value="FIXED">FIXED (Rupiah)</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="admin-promos-value-input"
              className="block text-xs font-medium text-slate-700"
            >
              {discountType === "PERCENT"
                ? "Nilai (bps, 1000 = 10%)"
                : "Nilai Potongan (Rp)"}
            </label>
            <input
              id="admin-promos-value-input"
              type="number"
              required
              data-testid="admin-promos-value-input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-max-discount-input"
              className="block text-xs font-medium text-slate-700"
            >
              Maks Diskon Rp (Khusus PERCENT)
            </label>
            <input
              id="admin-promos-max-discount-input"
              type="number"
              disabled={discountType === "FIXED"}
              data-testid="admin-promos-max-discount-input"
              value={maxDiscount}
              onChange={(e) => setMaxDiscount(e.target.value)}
              placeholder="Kosongkan bila tanpa batas"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums disabled:bg-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-min-spend-input"
              className="block text-xs font-medium text-slate-700"
            >
              Minimum Belanja (Rp)
            </label>
            <input
              id="admin-promos-min-spend-input"
              type="number"
              required
              data-testid="admin-promos-min-spend-input"
              value={minSpend}
              onChange={(e) => setMinSpend(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-quota-input"
              className="block text-xs font-medium text-slate-700"
            >
              Kuota
            </label>
            <input
              id="admin-promos-quota-input"
              type="number"
              required
              data-testid="admin-promos-quota-input"
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-valid-from-input"
              className="block text-xs font-medium text-slate-700"
            >
              Mulai Berlaku (UTC)
            </label>
            <input
              id="admin-promos-valid-from-input"
              type="datetime-local"
              required
              data-testid="admin-promos-valid-from-input"
              value={validFrom}
              onChange={(e) => setValidFrom(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="admin-promos-valid-to-input"
              className="block text-xs font-medium text-slate-700"
            >
              Berakhir (UTC)
            </label>
            <input
              id="admin-promos-valid-to-input"
              type="datetime-local"
              required
              data-testid="admin-promos-valid-to-input"
              value={validTo}
              onChange={(e) => setValidTo(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                data-testid="admin-promos-active-checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
              />
              Promo Aktif
            </label>

            <div className="flex gap-2">
              {editingId && (
                <button
                  type="button"
                  data-testid="admin-promos-cancel-edit"
                  onClick={resetForm}
                  className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  Batal Edit
                </button>
              )}
              <button
                type="submit"
                disabled={submitting}
                data-testid="admin-promos-submit-button"
                className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting
                  ? "Menyimpan..."
                  : editingId
                  ? "Simpan Promo"
                  : "Buat Promo"}
              </button>
            </div>
          </div>
        </form>
      </section>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQueryState({ q: qInput, active: activeFilter, page: 1 });
        }}
        data-testid="admin-promos-filter-form"
        className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4"
      >
        <div className="min-w-[200px] flex-1">
          <label
            htmlFor="admin-promos-search-input"
            className="block text-xs font-medium text-slate-700"
          >
            Cari Kode Promo
          </label>
          <input
            id="admin-promos-search-input"
            type="text"
            data-testid="admin-promos-search-input"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="HEMAT10"
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="admin-promos-active-filter"
            className="block text-xs font-medium text-slate-700"
          >
            Status Aktif
          </label>
          <select
            id="admin-promos-active-filter"
            data-testid="admin-promos-active-filter"
            value={activeFilter}
            onChange={(e) =>
              setActiveFilter(e.target.value as "" | "true" | "false")
            }
            className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">Semua</option>
            <option value="true">Aktif</option>
            <option value="false">Nonaktif</option>
          </select>
        </div>

        <button
          type="submit"
          data-testid="admin-promos-filter-submit"
          className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
        >
          Filter
        </button>
      </form>

      {loading ? (
        <LoadingState area="admin-promos" label="Memuat kode promo..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState area="admin-promos" title="Belum ada kode promo" />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="admin-promos-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Kode</th>
                  <th className="px-3 py-2.5">Potongan</th>
                  <th className="px-3 py-2.5">Min Belanja</th>
                  <th className="px-3 py-2.5">Kuota</th>
                  <th className="px-3 py-2.5">Masa Berlaku</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((pr) => (
                  <tr
                    key={pr.id}
                    data-testid={`admin-promos-row-${pr.code}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs font-bold text-slate-900">
                      {pr.code}
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums">
                      <div>
                        {pr.discount_type === "PERCENT"
                          ? formatBpsPercent(pr.value)
                          : formatRupiah(pr.value)}
                      </div>
                      {pr.max_discount !== null && (
                        <div className="text-[11px] text-slate-500">
                          Maks {formatRupiah(pr.max_discount)}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums">
                      {formatRupiah(pr.min_spend)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs tabular-nums">
                      {pr.used} / {pr.quota}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-600">
                      <div>{formatUtcTimestamp(pr.valid_from)}</div>
                      <div>s/d {formatUtcTimestamp(pr.valid_to)}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={pr.active ? "ACTIVE" : "INACTIVE"}
                        testId={`admin-promos-status-${pr.code}`}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          data-testid={`admin-promos-edit-${pr.code}`}
                          onClick={() => startEdit(pr)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                        >
                          Edit
                        </button>
                        {pr.active && (
                          <button
                            type="button"
                            data-testid={`admin-promos-delete-${pr.code}`}
                            onClick={() => void handleSoftDelete(pr)}
                            className="rounded border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-800"
                          >
                            Nonaktifkan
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
            area="admin-promos"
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

export default function AdminPromosPage() {
  return (
    <RoleGuard allowedRoles={["ADMIN"]} area="admin-promos">
      <AdminPromosContent />
    </RoleGuard>
  );
}
