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
  formatRupiah,
  formatUtcTimestamp,
  generateIdempotencyKey,
} from "@/lib/format";
import type {
  LedgerEntry,
  LedgerType,
  PaginatedResponse,
  TopupResult,
  Wallet,
} from "@/lib/types";

function WalletContent() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [ledger, setLedger] = useState<PaginatedResponse<LedgerEntry> | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [topupAmount, setTopupAmount] = useState<string>("50000");
  const [topupIdemKey, setTopupIdemKey] = useState(() =>
    generateIdempotencyKey("topup")
  );
  const [topupSubmitting, setTopupSubmitting] = useState(false);

  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<"" | LedgerType>("");
  const [page, setPage] = useState(1);

  const loadWalletAndLedger = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("page_size", "20");
      if (ledgerTypeFilter) {
        params.set("type", ledgerTypeFilter);
      }

      const [walletRes, ledgerRes] = await Promise.all([
        apiRequest<Wallet>("/me/wallet"),
        apiRequest<PaginatedResponse<LedgerEntry>>(
          `/me/ledger?${params.toString()}`
        ),
      ]);
      setWallet(walletRes);
      setLedger(ledgerRes);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [page, ledgerTypeFilter]);

  useEffect(() => {
    void loadWalletAndLedger();
  }, [loadWalletAndLedger]);

  const handleTopup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);
    setTopupSubmitting(true);
    try {
      const parsedAmount = Number(topupAmount);
      const res = await apiRequest<TopupResult>("/wallet/topup", {
        method: "POST",
        headers: { "Idempotency-Key": topupIdemKey },
        body: { amount: Math.trunc(parsedAmount) },
      });
      setTopupIdemKey(generateIdempotencyKey("topup"));
      setToast(
        `Top-up ${formatRupiah(res.amount)} berhasil! Saldo kini ${formatRupiah(
          res.wallet_balance
        )}.`
      );
      await loadWalletAndLedger();
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setTopupSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1
          data-testid="wallet-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Saldo & Mutasi Wallet
        </h1>
        <p className="text-xs text-slate-600">
          Top-up instan minimal Rp 10.000, maksimal Rp 10.000.000 per transaksi (batas harian Rp 20.000.000 UTC).
        </p>
      </div>

      <ToastBanner message={toast} onDismiss={() => setToast(null)} />
      <ApiErrorAlert area="wallet" error={error} />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section
          data-testid="wallet-balance-card"
          className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
        >
          <div className="text-xs font-medium uppercase text-slate-500">
            Saldo Aktif Saat Ini
          </div>
          <div
            data-testid="wallet-balance-amount"
            data-amount={wallet?.balance ?? 0}
            className="mt-2 text-3xl font-bold tabular-nums text-slate-900"
          >
            {wallet ? formatRupiah(wallet.balance) : "..."}
          </div>
          {wallet && (
            <div className="mt-2 text-xs text-slate-500">
              Diperbarui: {formatUtcTimestamp(wallet.updated_at)}
            </div>
          )}
        </section>

        <section
          data-testid="wallet-topup-card"
          className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-sm font-bold text-slate-900">Top-Up Saldo</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[50_000, 100_000, 500_000].map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`wallet-preset-${preset}`}
                onClick={() => {
                  setTopupAmount(String(preset));
                  setTopupIdemKey(generateIdempotencyKey("topup"));
                }}
                className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium tabular-nums text-slate-800 hover:bg-slate-100"
              >
                {formatRupiah(preset)}
              </button>
            ))}
          </div>

          <form onSubmit={handleTopup} className="mt-3 flex flex-wrap gap-2">
            <input
              type="number"
              required
              aria-label="Nominal Top-Up Rupiah"
              data-testid="wallet-topup-amount-input"
              value={topupAmount}
              onChange={(e) => {
                setTopupAmount(e.target.value);
                setTopupIdemKey(generateIdempotencyKey("topup"));
              }}
              placeholder="Nominal Rupiah"
              className="flex-1 rounded border border-slate-300 px-3 py-1.5 text-sm tabular-nums"
            />
            <button
              type="submit"
              disabled={topupSubmitting}
              data-testid="wallet-topup-submit"
              className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {topupSubmitting ? "Memproses..." : "Top-Up Sekarang"}
            </button>
          </form>
        </section>
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            Riwayat Mutasi Buku Besar (Wallet Ledger)
          </h2>
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter Tipe Mutasi Wallet"
              data-testid="wallet-ledger-type-select"
              value={ledgerTypeFilter}
              onChange={(e) => {
                setLedgerTypeFilter(e.target.value as "" | LedgerType);
                setPage(1);
              }}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
            >
              <option value="">Semua Tipe Mutasi</option>
              <option value="TOPUP">TOPUP</option>
              <option value="PURCHASE">PURCHASE</option>
              <option value="REFUND">REFUND</option>
              <option value="ADJUSTMENT">ADJUSTMENT</option>
            </select>
          </div>
        </div>

        {loading ? (
          <LoadingState area="wallet" label="Memuat saldo dan mutasi..." />
        ) : !ledger || ledger.items.length === 0 ? (
          <EmptyState
            area="wallet"
            title="Belum ada mutasi saldo"
            description="Lakukan top-up pertama Anda untuk mulai bertransaksi."
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table
                data-testid="wallet-ledger-table"
                className="min-w-full divide-y divide-slate-200 text-left text-sm"
              >
                <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Waktu</th>
                    <th className="px-3 py-2.5">Tipe</th>
                    <th className="px-3 py-2.5">Referensi</th>
                    <th className="px-3 py-2.5">Keterangan</th>
                    <th className="px-3 py-2.5 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ledger.items.map((entry) => (
                    <tr
                      key={entry.id}
                      data-testid={`wallet-ledger-row-${entry.id}`}
                    >
                      <td className="px-3 py-2.5 text-xs text-slate-600">
                        {formatUtcTimestamp(entry.created_at)}
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge
                          value={entry.type}
                          testId={`wallet-ledger-type-${entry.id}`}
                        />
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                        {entry.ref_type}: {entry.ref_id.slice(0, 8)}...
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700">
                        {entry.description || "-"}
                      </td>
                      <td
                        data-testid={`wallet-ledger-amount-${entry.id}`}
                        data-amount={entry.amount}
                        className={`px-3 py-2.5 text-right font-semibold tabular-nums ${
                          entry.amount >= 0 ? "text-emerald-700" : "text-red-700"
                        }`}
                      >
                        {entry.amount > 0
                          ? `+${formatRupiah(entry.amount)}`
                          : formatRupiah(entry.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <PaginationControls
              area="wallet"
              page={ledger.page}
              totalPages={ledger.total_pages}
              total={ledger.total}
              onPageChange={setPage}
            />
          </>
        )}
      </section>
    </div>
  );
}

export default function WalletPage() {
  return (
    <RoleGuard allowedRoles={["CUSTOMER"]} area="wallet">
      <WalletContent />
    </RoleGuard>
  );
}
