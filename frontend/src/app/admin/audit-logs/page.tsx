"use client";

import React, { useCallback, useEffect, useState } from "react";
import { RoleGuard } from "@/components/AuthProvider";
import {
  ApiErrorAlert,
  EmptyState,
  LoadingState,
  PaginationControls,
} from "@/components/Feedback";
import { type ApiClientError, apiRequest, toApiClientError } from "@/lib/api-client";
import { formatUtcTimestamp } from "@/lib/format";
import type { AuditLogEntry, PaginatedResponse } from "@/lib/types";

function AdminAuditLogsContent() {
  const [actionInput, setActionInput] = useState("");
  const [entityTypeInput, setEntityTypeInput] = useState("");
  const [entityIdInput, setEntityIdInput] = useState("");
  const [actorIdInput, setActorIdInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");

  const [queryState, setQueryState] = useState<{
    action: string;
    entityType: string;
    entityId: string;
    actorId: string;
    dateFrom: string;
    dateTo: string;
    page: number;
  }>({
    action: "",
    entityType: "",
    entityId: "",
    actorId: "",
    dateFrom: "",
    dateTo: "",
    page: 1,
  });

  const [data, setData] = useState<PaginatedResponse<AuditLogEntry> | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", String(queryState.page));
      params.set("page_size", "20");
      if (queryState.action.trim()) {
        params.set("action", queryState.action.trim());
      }
      if (queryState.entityType.trim()) {
        params.set("entity_type", queryState.entityType.trim());
      }
      if (queryState.entityId.trim()) {
        params.set("entity_id", queryState.entityId.trim());
      }
      if (queryState.actorId.trim()) {
        params.set("actor_id", queryState.actorId.trim());
      }
      if (queryState.dateFrom) {
        params.set("date_from", `${queryState.dateFrom}T00:00:00Z`);
      }
      if (queryState.dateTo) {
        params.set("date_to", `${queryState.dateTo}T23:59:59Z`);
      }

      const res = await apiRequest<PaginatedResponse<AuditLogEntry>>(
        `/admin/audit-logs?${params.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(toApiClientError(err));
    } finally {
      setLoading(false);
    }
  }, [queryState]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setQueryState({
      action: actionInput,
      entityType: entityTypeInput,
      entityId: entityIdInput,
      actorId: actorIdInput,
      dateFrom: dateFromInput,
      dateTo: dateToInput,
      page: 1,
    });
  };

  const handleReset = () => {
    setActionInput("");
    setEntityTypeInput("");
    setEntityIdInput("");
    setActorIdInput("");
    setDateFromInput("");
    setDateToInput("");
    setQueryState({
      action: "",
      entityType: "",
      entityId: "",
      actorId: "",
      dateFrom: "",
      dateTo: "",
      page: 1,
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h1
          data-testid="admin-audit-heading-text"
          className="text-xl font-bold text-slate-900"
        >
          Audit Log Sistem (Read-Only Append-Only)
        </h1>
        <p className="text-xs text-slate-600">
          Catatan forensik immutable untuk login Admin, perubahan produk/promo/user, dan keputusan refund (BR-10).
        </p>
      </div>

      <ApiErrorAlert area="admin-audit" error={error} />

      <form
        onSubmit={handleFilter}
        data-testid="admin-audit-filter-form"
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-3"
      >
        <div>
          <label
            htmlFor="admin-audit-action-input"
            className="block text-xs font-medium text-slate-700"
          >
            Action (Contoh: PRODUCT_CREATE)
          </label>
          <input
            id="admin-audit-action-input"
            type="text"
            data-testid="admin-audit-action-input"
            value={actionInput}
            onChange={(e) => setActionInput(e.target.value)}
            placeholder="ADMIN_LOGIN, REFUND_APPROVE..."
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-entity-type-input"
            className="block text-xs font-medium text-slate-700"
          >
            Entity Type
          </label>
          <input
            id="admin-audit-entity-type-input"
            type="text"
            data-testid="admin-audit-entity-type-input"
            value={entityTypeInput}
            onChange={(e) => setEntityTypeInput(e.target.value)}
            placeholder="PRODUCT, PROMO, USER, REFUND..."
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-entity-id-input"
            className="block text-xs font-medium text-slate-700"
          >
            Entity ID
          </label>
          <input
            id="admin-audit-entity-id-input"
            type="text"
            data-testid="admin-audit-entity-id-input"
            value={entityIdInput}
            onChange={(e) => setEntityIdInput(e.target.value)}
            placeholder="UUID Entitas"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-actor-id-input"
            className="block text-xs font-medium text-slate-700"
          >
            Actor ID (UUID)
          </label>
          <input
            id="admin-audit-actor-id-input"
            type="text"
            data-testid="admin-audit-actor-id-input"
            value={actorIdInput}
            onChange={(e) => setActorIdInput(e.target.value)}
            placeholder="UUID Aktor"
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-date-from-input"
            className="block text-xs font-medium text-slate-700"
          >
            Dari Tanggal (UTC)
          </label>
          <input
            id="admin-audit-date-from-input"
            type="date"
            data-testid="admin-audit-date-from-input"
            value={dateFromInput}
            onChange={(e) => setDateFromInput(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-date-to-input"
            className="block text-xs font-medium text-slate-700"
          >
            Sampai Tanggal (UTC)
          </label>
          <input
            id="admin-audit-date-to-input"
            type="date"
            data-testid="admin-audit-date-to-input"
            value={dateToInput}
            onChange={(e) => setDateToInput(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-end gap-2 sm:col-span-3">
          <button
            type="submit"
            data-testid="admin-audit-filter-submit"
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
          >
            Filter Audit Log
          </button>
          <button
            type="button"
            data-testid="admin-audit-filter-reset"
            onClick={handleReset}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingState area="admin-audit" label="Memuat audit log..." />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          area="admin-audit"
          title="Tidak ada catatan audit log"
          description="Belum ada aktivitas yang cocok dengan filter pencarian."
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table
              data-testid="admin-audit-table"
              className="min-w-full divide-y divide-slate-200 text-left text-sm"
            >
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Waktu (UTC)</th>
                  <th className="px-3 py-2.5">Action</th>
                  <th className="px-3 py-2.5">Entity</th>
                  <th className="px-3 py-2.5">Actor ID</th>
                  <th className="px-3 py-2.5 text-right">Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((log) => {
                  const isOpen = expandedId === log.id;
                  return (
                    <React.Fragment key={log.id}>
                      <tr
                        data-testid={`admin-audit-row-${log.id}`}
                        className="hover:bg-slate-50"
                      >
                        <td className="px-3 py-2.5 text-xs text-slate-600">
                          {formatUtcTimestamp(log.created_at)}
                        </td>
                        <td
                          data-testid={`admin-audit-action-${log.id}`}
                          className="px-3 py-2.5 font-mono text-xs font-bold text-slate-900"
                        >
                          {log.action}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                          {log.entity_type}
                          {log.entity_id ? ` (${log.entity_id})` : ""}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                          {log.actor_id ?? "SYSTEM"}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            data-testid={`admin-audit-toggle-${log.id}`}
                            onClick={() =>
                              setExpandedId(isOpen ? null : log.id)
                            }
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                          >
                            {isOpen ? "Tutup JSON" : "Lihat JSON"}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr data-testid={`admin-audit-payload-${log.id}`}>
                          <td colSpan={5} className="bg-slate-50 px-4 py-3">
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <div>
                                <div className="text-xs font-semibold text-slate-700">
                                  Before Payload:
                                </div>
                                <pre className="mt-1 overflow-x-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-800">
                                  {JSON.stringify(log.before_payload, null, 2)}
                                </pre>
                              </div>
                              <div>
                                <div className="text-xs font-semibold text-slate-700">
                                  After Payload:
                                </div>
                                <pre className="mt-1 overflow-x-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-800">
                                  {JSON.stringify(log.after_payload, null, 2)}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <PaginationControls
            area="admin-audit"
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

export default function AdminAuditLogsPage() {
  return (
    <RoleGuard allowedRoles={["ADMIN"]} area="admin-audit">
      <AdminAuditLogsContent />
    </RoleGuard>
  );
}
