"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RoleGuard } from "@/components/AuthProvider";
import {
  ApiErrorAlert,
  EmptyState,
  LoadingState,
  PaginationControls,
  ToastBanner,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatRupiah, generateIdempotencyKey } from "@/lib/format";
import type {
  Order,
  PaginatedResponse,
  Product,
  ProductCategory,
  ProductSort,
} from "@/lib/types";

interface CartItem {
  product: Product;
  qty: number;
}

function CatalogContent() {
  const router = useRouter();

  // Filter form inputs
  const [qInput, setQInput] = useState("");
  const [categoryInput, setCategoryInput] = useState<"" | ProductCategory>("");
  const [minPriceInput, setMinPriceInput] = useState("");
  const [maxPriceInput, setMaxPriceInput] = useState("");
  const [sortInput, setSortInput] = useState<ProductSort>("name");

  // Active query parameters
  const [queryState, setQueryState] = useState<{
    q: string;
    category: "" | ProductCategory;
    minPrice: string;
    maxPrice: string;
    sort: ProductSort;
    page: number;
  }>({
    q: "",
    category: "",
    minPrice: "",
    maxPrice: "",
    sort: "name",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<Product> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Multi-item quick order cart
  const [cart, setCart] = useState<Record<string, CartItem>>({});
  const [asDraft, setAsDraft] = useState(false);
  const [creatingOrder, setCreatingOrder] = useState(false);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "12");
      params.set("sort", queryState.sort);
      if (queryState.q.trim()) {
        params.set("q", queryState.q.trim());
      }
      if (queryState.category) {
        params.set("category", queryState.category);
      }
      if (queryState.minPrice.trim() !== "") {
        params.set("min_price", queryState.minPrice.trim());
      }
      if (queryState.maxPrice.trim() !== "") {
        params.set("max_price", queryState.maxPrice.trim());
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

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setQueryState({
      q: qInput,
      category: categoryInput,
      minPrice: minPriceInput,
      maxPrice: maxPriceInput,
      sort: sortInput,
      page: 1,
    });
  };

  const handleFilterReset = () => {
    setQInput("");
    setCategoryInput("");
    setMinPriceInput("");
    setMaxPriceInput("");
    setSortInput("name");
    setQueryState({
      q: "",
      category: "",
      minPrice: "",
      maxPrice: "",
      sort: "name",
      page: 1,
    });
  };

  const addToCart = (product: Product) => {
    setCart((prev) => {
      const existing = prev[product.id];
      return {
        ...prev,
        [product.id]: {
          product,
          qty: existing ? existing.qty + 1 : 1,
        },
      };
    });
    setToast(`${product.name} ditambahkan ke keranjang order.`);
  };

  const handleQuickBuySingle = async (product: Product) => {
    setError(null);
    setCreatingOrder(true);
    try {
      const created = await apiRequest<Order>("/orders", {
        method: "POST",
        headers: { "Idempotency-Key": generateIdempotencyKey("ord") },
        body: {
          items: [{ product_id: product.id, qty: 1 }],
          as_draft: false,
        },
      });
      router.push(`/orders/${created.id}`);
    } catch (err) {
      setError(toApiClientError(err));
      setCreatingOrder(false);
    }
  };

  const handleCartCheckout = async () => {
    const cartEntries = Object.values(cart);
    if (cartEntries.length === 0) {
      return;
    }
    setError(null);
    setCreatingOrder(true);
    try {
      const created = await apiRequest<Order>("/orders", {
        method: "POST",
        headers: { "Idempotency-Key": generateIdempotencyKey("ord") },
        body: {
          items: cartEntries.map((entry) => ({
            product_id: entry.product.id,
            qty: entry.qty,
          })),
          as_draft: asDraft,
        },
      });
      setCart({});
      router.push(`/orders/${created.id}`);
    } catch (err) {
      setError(toApiClientError(err));
      setCreatingOrder(false);
    }
  };

  const cartEntries = Object.values(cart);
  const cartSubtotal = cartEntries.reduce(
    (sum, item) => sum + item.product.price * item.qty,
    0
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1
            data-testid="catalog-heading-text"
            className="text-xl font-bold text-slate-900"
          >
            Katalog Paket & Produk Digital
          </h1>
          <p className="text-xs text-slate-600">
            Pilih paket data, pulsa, atau voucher digital dengan harga Rupiah pasti.
          </p>
        </div>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="catalog" error={error} />

      {cartEntries.length > 0 && (
        <section
          data-testid="catalog-cart-panel"
          className="rounded-lg border border-slate-900 bg-white p-4 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900">
              Keranjang Order ({cartEntries.length} produk — Estimasi{" "}
              <span className="tabular-nums">{formatRupiah(cartSubtotal)}</span>)
            </h2>
            <button
              type="button"
              data-testid="catalog-cart-clear"
              onClick={() => setCart({})}
              className="text-xs font-medium text-red-700 underline"
            >
              Kosongkan
            </button>
          </div>

          <ul className="mt-2 divide-y divide-slate-100 text-xs">
            {cartEntries.map(({ product, qty }) => (
              <li
                key={product.id}
                data-testid={`catalog-cart-item-${product.sku}`}
                className="flex flex-wrap items-center justify-between gap-2 py-1.5"
              >
                <span>
                  <strong>{product.name}</strong> (<code>{product.sku}</code>)
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    aria-label={`Jumlah ${product.sku}`}
                    data-testid={`catalog-cart-qty-${product.sku}`}
                    value={qty}
                    onChange={(e) => {
                      const nextQty = Math.max(1, Number(e.target.value) || 1);
                      setCart((prev) => ({
                        ...prev,
                        [product.id]: { product, qty: nextQty },
                      }));
                    }}
                    className="w-16 rounded border border-slate-300 px-2 py-0.5 text-right tabular-nums"
                  />
                  <span className="tabular-nums font-semibold">
                    {formatRupiah(product.price * qty)}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                data-testid="catalog-cart-draft-checkbox"
                checked={asDraft}
                onChange={(e) => setAsDraft(e.target.checked)}
              />
              Simpan sebagai DRAFT (tanpa timer 15 menit dulu)
            </label>
            <button
              type="button"
              disabled={creatingOrder}
              data-testid="catalog-cart-checkout-button"
              onClick={handleCartCheckout}
              className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {creatingOrder ? "Membuat Order..." : "Buat Order dari Keranjang"}
            </button>
          </div>
        </section>
      )}

      <form
        onSubmit={handleFilterSubmit}
        data-testid="catalog-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="lg:col-span-2">
          <label
            htmlFor="catalog-search-input"
            className="block text-xs font-medium text-slate-700"
          >
            Cari Nama / SKU
          </label>
          <input
            id="catalog-search-input"
            type="text"
            data-testid="catalog-search-input"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="Contoh: DATA atau PULSA-REG"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="catalog-category-select"
            className="block text-xs font-medium text-slate-700"
          >
            Kategori
          </label>
          <select
            id="catalog-category-select"
            data-testid="catalog-category-select"
            value={categoryInput}
            onChange={(e) => setCategoryInput(e.target.value as "" | ProductCategory)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="">Semua Kategori</option>
            <option value="DATA">DATA</option>
            <option value="PULSA">PULSA</option>
            <option value="VOUCHER">VOUCHER</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="catalog-min-price-input"
            className="block text-xs font-medium text-slate-700"
          >
            Harga Min (Rp)
          </label>
          <input
            id="catalog-min-price-input"
            type="number"
            min={0}
            data-testid="catalog-min-price-input"
            value={minPriceInput}
            onChange={(e) => setMinPriceInput(e.target.value)}
            placeholder="0"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums"
          />
        </div>

        <div>
          <label
            htmlFor="catalog-max-price-input"
            className="block text-xs font-medium text-slate-700"
          >
            Harga Maks (Rp)
          </label>
          <input
            id="catalog-max-price-input"
            type="number"
            min={0}
            data-testid="catalog-max-price-input"
            value={maxPriceInput}
            onChange={(e) => setMaxPriceInput(e.target.value)}
            placeholder="1000000"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm tabular-nums"
          />
        </div>

        <div>
          <label
            htmlFor="catalog-sort-select"
            className="block text-xs font-medium text-slate-700"
          >
            Urutkan
          </label>
          <select
            id="catalog-sort-select"
            data-testid="catalog-sort-select"
            value={sortInput}
            onChange={(e) => setSortInput(e.target.value as ProductSort)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="name">Nama (A-Z)</option>
            <option value="price_asc">Harga Termurah</option>
            <option value="price_desc">Harga Termahal</option>
          </select>
        </div>

        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-6">
          <button
            type="submit"
            data-testid="catalog-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Terapkan Filter
          </button>
          <button
            type="button"
            data-testid="catalog-filter-reset"
            onClick={handleFilterReset}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="catalog" label="Memuat produk katalog..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="catalog"
          title="Tidak ada produk yang cocok"
          description="Ubah kata kunci pencarian atau rentang filter harga."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="catalog-products-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">SKU</th>
                  <th className="px-3 py-2.5">Nama Produk</th>
                  <th className="px-3 py-2.5">Kategori</th>
                  <th className="px-3 py-2.5">Masa Aktif</th>
                  <th className="px-3 py-2.5 text-right">Harga</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((product) => (
                  <tr
                    key={product.id}
                    data-testid={`catalog-row-${product.sku}`}
                    className="hover:bg-slate-50"
                  >
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                      {product.sku}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-900">
                      <Link
                        href={`/catalog/${product.id}`}
                        data-testid={`catalog-detail-link-${product.sku}`}
                        className="underline hover:text-slate-700"
                      >
                        {product.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-xs font-semibold text-slate-700">
                      {product.category}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {product.validity_days} hari
                    </td>
                    <td
                      data-testid={`catalog-price-${product.sku}`}
                      data-amount={product.price}
                      className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900"
                    >
                      {formatRupiah(product.price)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          data-testid={`catalog-add-cart-${product.sku}`}
                          onClick={() => addToCart(product)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100"
                        >
                          + Keranjang
                        </button>
                        <button
                          type="button"
                          disabled={creatingOrder}
                          data-testid={`catalog-buy-now-${product.sku}`}
                          onClick={() => handleQuickBuySingle(product)}
                          className="rounded bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          Beli
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="catalog"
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

export default function CatalogPage() {
  return (
    <RoleGuard allowedRoles={["CUSTOMER"]} area="catalog">
      <CatalogContent />
    </RoleGuard>
  );
}
