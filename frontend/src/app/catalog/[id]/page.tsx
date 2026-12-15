"use client";

import React, { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RoleGuard } from "@/components/AuthProvider";
import { ApiErrorAlert, LoadingState } from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatRupiah, generateIdempotencyKey } from "@/lib/format";
import type { Order, Product } from "@/lib/types";

function ProductDetailContent({ productId }: { productId: string }) {
  const router = useRouter();
  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);

  const [qty, setQty] = useState<number>(1);
  const [asDraft, setAsDraft] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const loadProduct = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<Product>(`/products/${productId}`);
      setProduct(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    void loadProduct();
  }, [loadProduct]);

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const created = await apiRequest<Order>("/orders", {
        method: "POST",
        headers: { "Idempotency-Key": generateIdempotencyKey("ord") },
        body: {
          items: [{ product_id: product.id, qty }],
          as_draft: asDraft,
        },
      });
      router.push(`/orders/${created.id}`);
    } catch (err) {
      setError(toApiClientError(err));
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <Link
          href="/catalog"
          data-testid="product-back-link"
          className="text-xs font-semibold text-slate-700 underline"
        >
          &larr; Kembali ke Katalog
        </Link>
      </div>

      <ApiErrorAlert area="product" error={error} />

      {loading ? (
        <LoadingState area="product" label="Memuat detail produk..." />
      ) : product ? (
        <section
          data-testid="product-detail-card"
          className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span
                data-testid="product-category-badge"
                className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-800"
              >
                {product.category}
              </span>
              <h1
                data-testid="product-name-heading"
                className="mt-2 text-xl font-bold text-slate-900"
              >
                {product.name}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-slate-600">
                SKU: <span data-testid="product-sku-text">{product.sku}</span>
              </p>
            </div>
            <div className="text-right">
              <div
                data-testid="product-price-text"
                data-amount={product.price}
                className="text-2xl font-bold tabular-nums text-slate-900"
              >
                {formatRupiah(product.price)}
              </div>
              <div
                data-testid="product-validity-text"
                className="text-xs text-slate-600"
              >
                Masa aktif {product.validity_days} hari
              </div>
            </div>
          </div>

          <p
            data-testid="product-description-text"
            className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-700"
          >
            {product.description || "Produk digital resmi NusaBill."}
          </p>

          <form
            onSubmit={handleCreateOrder}
            className="mt-6 space-y-4 border-t border-slate-200 pt-4"
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="product-qty"
                  className="block text-xs font-medium text-slate-700"
                >
                  Jumlah (Qty)
                </label>
                <input
                  id="product-qty"
                  type="number"
                  min={1}
                  max={10000}
                  required
                  data-testid="product-qty-input"
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </div>

              <div className="flex flex-col justify-end">
                <div className="text-xs text-slate-600">Estimasi Subtotal:</div>
                <div
                  data-testid="product-subtotal-preview"
                  className="text-lg font-bold tabular-nums text-slate-900"
                >
                  {formatRupiah(product.price * qty)}
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                data-testid="product-draft-checkbox"
                checked={asDraft}
                onChange={(e) => setAsDraft(e.target.checked)}
              />
              Buat dalam status DRAFT terlebih dahulu
            </label>

            <button
              type="submit"
              disabled={submitting}
              data-testid="product-order-submit"
              className="rounded bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? "Memproses Order..." : "Buat Order Sekarang"}
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

export default function ProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <RoleGuard allowedRoles={["CUSTOMER"]} area="product">
      <ProductDetailContent productId={id} />
    </RoleGuard>
  );
}
