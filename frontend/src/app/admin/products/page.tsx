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
import { formatRupiah } from "@/lib/format";
import type { PaginatedResponse, Product, ProductCategory } from "@/lib/types";

function AdminProductsContent() {
  // Search & Filter
  const [qInput, setQInput] = useState("");
  const [categoryInput, setCategoryInput] = useState<"" | ProductCategory>("");
  const [queryState, setQueryState] = useState<{
    q: string;
    category: "" | ProductCategory;
    page: number;
  }>({
    q: "",
    category: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<Product> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Create / Edit Form State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ProductCategory>("DATA");
  const [price, setPrice] = useState("25000");
  const [validityDays, setValidityDays] = useState("30");
  const [description, setDescription] = useState("");
  const [active, setActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.q.trim()) {
        params.set("q", queryState.q.trim());
      }
      if (queryState.category) {
        params.set("category", queryState.category);
      }
      const res = await apiRequest<PaginatedResponse<Product>>(
        `/products?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const resetForm = () => {
    setEditingId(null);
    setSku("");
    setName("");
    setCategory("DATA");
    setPrice("25000");
    setValidityDays("30");
    setDescription("");
    setActive(true);
  };

  const startEdit = (p: Product) => {
    setEditingId(p.id);
    setSku(p.sku);
    setName(p.name);
    setCategory(p.category);
    setPrice(String(p.price));
    setValidityDays(String(p.validity_days));
    setDescription(p.description ?? "");
    setActive(p.active);
    setError(null);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);
    setSubmitting(true);
    try {
      const payload = {
        sku,
        name,
        category,
        price: Math.trunc(Number(price)),
        validity_days: Math.trunc(Number(validityDays)),
        description: description.trim() ? description.trim() : null,
        active,
      };

      if (editingId) {
        const updated = await apiRequest<Product>(
          `/admin/products/${editingId}`,
          {
            method: "PUT",
            body: payload,
          }
        );
        setToast(`Produk ${updated.sku} berhasil diperbarui.`);
      } else {
        const created = await apiRequest<Product>("/admin/products", {
          method: "POST",
          body: payload,
        });
        setToast(`Produk baru ${created.sku} berhasil ditambahkan.`);
      }
      resetForm();
      await loadProducts();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSoftDelete = async (p: Product) => {
    setError(null);
    setToast(null);
    try {
      const deleted = await apiRequest<Product>(`/admin/products/${p.id}`, {
        method: "DELETE",
      });
      setToast(`Produk ${deleted.sku} dinonaktifkan (soft delete active=false).`);
      await loadProducts();
    } catch (err) {
      setError(toApiClientError(err));
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1
          data-testid="admin-products-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Kelola Katalog Produk (Admin)
        </h1>
        <p className="text-xs text-slate-600">
          Tambah, ubah, atau nonaktifkan (soft delete) produk digital. Seluruh mutasi tercatat di Audit Log.
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="admin-products" error={error} />

      {/* Product Create / Update Form */}
      <section
        data-testid="admin-products-form-panel"
        className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      >
        <h2 className="text-sm font-bold text-slate-900">
          {editingId ? "Edit Produk" : "Tambah Produk Baru"}
        </h2>
        <form
          onSubmit={handleSubmitForm}
          data-testid="admin-products-form"
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          <div>
            <label
              htmlFor="admin-products-sku-input"
              className="block text-xs font-medium text-slate-700"
            >
              SKU (A-Z, 0-9, -, _)
            </label>
            <input
              id="admin-products-sku-input"
              type="text"
              required
              data-testid="admin-products-sku-input"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="DATA-SUPER-20GB"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 font-mono text-sm uppercase"
            />
          </div>

          <div>
            <label
              htmlFor="admin-products-name-input"
              className="block text-xs font-medium text-slate-700"
            >
              Nama Produk
            </label>
            <input
              id="admin-products-name-input"
              type="text"
              required
              data-testid="admin-products-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Paket Data Super 20GB"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="admin-products-category-select"
              className="block text-xs font-medium text-slate-700"
            >
              Kategori
            </label>
            <select
              id="admin-products-category-select"
              data-testid="admin-products-category-select"
              value={category}
              onChange={(e) => setCategory(e.target.value as ProductCategory)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              <option value="DATA">DATA</option>
              <option value="PULSA">PULSA</option>
              <option value="VOUCHER">VOUCHER</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="admin-products-price-input"
              className="block text-xs font-medium text-slate-700"
            >
              Harga (Integer Rupiah &gt; 0)
            </label>
            <input
              id="admin-products-price-input"
              type="number"
              required
              data-testid="admin-products-price-input"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div>
            <label
              htmlFor="admin-products-validity-input"
              className="block text-xs font-medium text-slate-700"
            >
              Masa Aktif (Hari)
            </label>
            <input
              id="admin-products-validity-input"
              type="number"
              required
              data-testid="admin-products-validity-input"
              value={validityDays}
              onChange={(e) => setValidityDays(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
          </div>

          <div>
            <label
              htmlFor="admin-products-description-input"
              className="block text-xs font-medium text-slate-700"
            >
              Deskripsi (Opsional)
            </label>
            <input
              id="admin-products-description-input"
              type="text"
              data-testid="admin-products-description-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Keterangan paket"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-3">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                data-testid="admin-products-active-checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
              />
              Produk Aktif (tampil di katalog Customer & CS)
            </label>

            <div className="flex gap-2">
              {editingId && (
                <button
                  type="button"
                  data-testid="admin-products-cancel-edit"
                  onClick={resetForm}
                  className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  Batal Edit
                </button>
              )}
              <button
                type="submit"
                disabled={submitting}
                data-testid="admin-products-submit-button"
                className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting
                  ? "Menyimpan..."
                  : editingId
                  ? "Simpan Perubahan"
                  : "Tambah Produk"}
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Filter + Table */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQueryState({ q: qInput, category: categoryInput, page: 1 });
        }}
        data-testid="admin-products-filter-form"
        className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4"
      >
        <div className="min-w-[200px] flex-1">
          <label
            htmlFor="admin-products-search-input"
            className="block text-xs font-medium text-slate-700"
          >
            Cari Nama / SKU
          </label>
          <input
            id="admin-products-search-input"
            type="text"
            data-testid="admin-products-search-input"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="SKU atau nama produk"
            className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="admin-products-category-filter"
            className="block text-xs font-medium text-slate-700"
          >
            Kategori
          </label>
          <select
            id="admin-products-category-filter"
            data-testid="admin-products-category-filter"
            value={categoryInput}
            onChange={(e) =>
              setCategoryInput(e.target.value as "" | ProductCategory)
            }
            className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">Semua</option>
            <option value="DATA">DATA</option>
            <option value="PULSA">PULSA</option>
            <option value="VOUCHER">VOUCHER</option>
          </select>
        </div>

        <button
          type="submit"
          data-testid="admin-products-filter-submit"
          className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
        >
          Filter
        </button>
      </form>

      {loading ? (
        <LoadingState area="admin-products" label="Memuat produk..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState area="admin-products" title="Produk tidak ditemukan" />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="admin-products-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">SKU</th>
                  <th className="px-3 py-2.5">Nama</th>
                  <th className="px-3 py-2.5">Kategori</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Harga</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((p) => (
                  <tr
                    key={p.id}
                    data-testid={`admin-products-row-${p.sku}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      {p.sku}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-900">
                      {p.name}
                    </td>
                    <td className="px-3 py-2.5 text-xs font-semibold">
                      {p.category}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge
                        value={p.active ? "ACTIVE" : "INACTIVE"}
                        testId={`admin-products-status-${p.sku}`}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                      {formatRupiah(p.price)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          data-testid={`admin-products-edit-${p.sku}`}
                          onClick={() => startEdit(p)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                        >
                          Edit
                        </button>
                        {p.active && (
                          <button
                            type="button"
                            data-testid={`admin-products-delete-${p.sku}`}
                            onClick={() => void handleSoftDelete(p)}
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
            area="admin-products"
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

export default function AdminProductsPage() {
  return (
    <RoleGuard allowedRoles={["ADMIN"]} area="admin-products">
      <AdminProductsContent />
    </RoleGuard>
  );
}
