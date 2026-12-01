"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Inbox,
  PackageX,
  Phone,
  RefreshCw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import { formatShortDate, getChannelBadge } from "../lib/support-ui";
import type {
  DelayedOrderRow,
  DelayedOrdersReport,
  DelayQueryTicketRow,
} from "../lib/operations/delayed-orders";

function formatInr(amount: number): string {
  return `₹${Math.round(amount || 0).toLocaleString("en-IN")}`;
}

function formatDateCompact(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function daysBadgeTone(days: number): string {
  if (days >= 15) {
    return "border-destructive/40 bg-destructive/15 text-destructive font-bold";
  }
  if (days >= 11) {
    return "border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300 font-bold";
  }
  return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold";
}

function statusBadgeTone(status: string): string {
  const s = status.toUpperCase();
  if (s.includes("LOST") || s.includes("RTO") || s.includes("FAILURE")) {
    return "border-destructive/35 bg-destructive/10 text-destructive";
  }
  if (s.includes("ATTEMPT") || s.includes("NDR")) {
    return "border-orange-500/35 bg-orange-500/10 text-orange-700 dark:text-orange-300";
  }
  if (s.includes("OUT FOR DELIVERY")) {
    return "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  return "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300";
}

export default function DelayedOrdersView({
  canManage,
  onOpenTicket,
  onTrackOrder,
  onRefreshDashboard,
}: {
  canManage: boolean;
  onOpenTicket: (ticketId: string) => void;
  onTrackOrder: (target: {
    awb?: string;
    orderId?: number | null;
    orderCode?: string;
    ticketId?: string;
    courier?: string;
    trackingUrl?: string;
  }) => void;
  onRefreshDashboard?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"shipments" | "queries">("shipments");
  const [minDays, setMinDays] = useState<number>(7);
  const [lookbackDays, setLookbackDays] = useState<number>(60);
  const [aggregator, setAggregator] = useState<string>("all");
  const [courier, setCourier] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [includeRtoAndLost, setIncludeRtoAndLost] = useState<boolean>(false);
  const [onlyWithTicket, setOnlyWithTicket] = useState<boolean>(false);
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");

  const [report, setReport] = useState<DelayedOrdersReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [notice, setNotice] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [copiedState, setCopiedState] = useState<boolean>(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const buildQueryParams = useCallback(
    (overrides?: {
      format?: "xlsx" | "csv";
      aggregator?: string;
      ids?: number[];
    }) => {
      const params = new URLSearchParams({
        minDays: String(minDays),
        lookbackDays: String(lookbackDays),
        aggregator: overrides?.aggregator ?? aggregator,
        courier,
        status,
      });
      if (includeRtoAndLost) params.set("includeRtoAndLost", "1");
      if (onlyWithTicket) params.set("onlyWithTicket", "1");
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (overrides?.format) params.set("format", overrides.format);
      if (overrides?.ids && overrides.ids.length > 0) {
        params.set("ids", overrides.ids.join(","));
      }
      return params;
    },
    [minDays, lookbackDays, aggregator, courier, status, includeRtoAndLost, onlyWithTicket, debouncedSearch],
  );

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = buildQueryParams();
      params.set("mode", "delayed_orders");
      const res = await readJson<DelayedOrdersReport & { ok?: boolean }>(
        await fetch(`/api/support?${params.toString()}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(25000),
        }),
      );
      setReport(res);
      setSelectedIds((prev) => {
        const valid = new Set((res.orders || []).map((o) => o.id));
        return prev.filter((id) => valid.has(id));
      });
    } catch (e) {
      setError(requestErrorMessage(e, "Could not load delayed shipments data"));
    } finally {
      setLoading(false);
    }
  }, [buildQueryParams]);

  useEffect(() => {
    const timer = setTimeout(() => void loadReport(), 0);
    return () => clearTimeout(timer);
  }, [loadReport]);

  async function handleSyncShopify() {
    setSyncing(true);
    setError("");
    setNotice("");
    try {
      const res = await readJson<{ ok: boolean; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "sync_delayed_orders",
            lookbackDays: lookbackDays > 0 ? Math.max(45, lookbackDays) : 90,
            maxPages: 25,
          }),
          signal: AbortSignal.timeout(180000),
        }),
      );
      setNotice(res.notice || "Live shipment statuses synced from Shopify.");
      await loadReport();
      onRefreshDashboard?.();
    } catch (e) {
      setError(requestErrorMessage(e, "Failed to sync live statuses from Shopify"));
    } finally {
      setSyncing(false);
    }
  }

  function triggerDownload(format: "xlsx" | "csv", overrideAggregator?: string) {
    const idsToExport =
      !overrideAggregator && selectedIds.length > 0 ? selectedIds : undefined;
    const params = buildQueryParams({
      format,
      aggregator: overrideAggregator,
      ids: idsToExport,
    });
    const url = `/api/support/delayed-orders/export?${params.toString()}`;
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function copyEscalationList() {
    const rows = report?.orders || [];
    const targetRows =
      selectedIds.length > 0
        ? rows.filter((r) => selectedIds.includes(r.id))
        : rows;
    if (targetRows.length === 0) return;

    const header =
      "Order ID\tAWB\tAggregator\tCourier\tStatus\tShipped Date\tDays Delayed\tCustomer\tPhone\tCity\tState\tAmount";
    const lines = targetRows.map((o) =>
      [
        o.orderCode,
        o.awb || "N/A",
        o.aggregator,
        o.rawCourier || o.courier,
        o.status,
        formatDateCompact(o.shippedAt),
        `${o.daysSinceShipped}d`,
        o.customerName,
        o.customerPhone,
        o.customerCity,
        o.customerState,
        formatInr(o.total),
      ].join("\t"),
    );
    try {
      await navigator.clipboard.writeText(`${header}\n${lines.join("\n")}`);
      setCopiedState(true);
      setNotice(
        `Copied ${targetRows.length} delayed order(s) (tab-separated) — paste directly into Excel, Google Sheets, email, or WhatsApp.`,
      );
      setTimeout(() => setCopiedState(false), 2500);
    } catch {
      setError("Could not access clipboard. Use Export .xlsx or Export .csv instead.");
    }
  }

  const orders: DelayedOrderRow[] = report?.orders || [];
  const delayTickets: DelayQueryTicketRow[] = report?.delayTickets || [];
  const summary = report?.summary;
  const allChecked = orders.length > 0 && selectedIds.length === orders.length;

  const toggleSelectAll = () => {
    if (allChecked) {
      setSelectedIds([]);
    } else {
      setSelectedIds(orders.map((o) => o.id));
    }
  };

  const toggleRow = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div className="space-y-4" data-testid="delayed-orders-view">
      {/* Header + Export Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border bg-card p-4 shadow-xs">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
              <PackageX size={17} />
            </span>
            <div>
              <h1 className="text-base font-bold text-foreground">
                Order Receiving Delays &amp; Aggregator Escalation
              </h1>
              <p className="text-xs text-muted-foreground">
                Shipped orders still undelivered after {minDays}+ days &amp; customer delay queries — export aggregator-ready escalation sheets in 1 click.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={syncing || loading}
              onClick={() => void handleSyncShopify()}
              className="h-8 px-3 text-xs"
              data-testid="sync-delayed-orders-btn"
              title="Pull live shipped dates, AWBs, RTO, and delivery statuses from Shopify & Velocity Shipping API"
            >
              <RefreshCw size={13} className={syncing ? "animate-spin" : ""} />
              {syncing ? "Syncing Shopify & Velocity…" : "Sync Live Statuses"}
            </Button>
          )}

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || orders.length === 0}
            onClick={() => void copyEscalationList()}
            className="h-8 px-3 text-xs"
            data-testid="copy-delayed-orders-btn"
          >
            {copiedState ? <Check size={13} className="text-success" /> : <Copy size={13} />}
            {selectedIds.length > 0 ? `Copy ${selectedIds.length} Selected` : "Copy for Sheet"}
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || orders.length === 0}
            onClick={() => triggerDownload("csv")}
            className="h-8 px-3 text-xs"
            data-testid="export-delayed-csv-btn"
          >
            <Download size={13} />
            {selectedIds.length > 0 ? `Export ${selectedIds.length} (.csv)` : "Export .csv"}
          </Button>

          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={loading || orders.length === 0}
            onClick={() => triggerDownload("xlsx")}
            className="h-8 px-3.5 text-xs"
            data-testid="export-delayed-xlsx-btn"
          >
            <FileSpreadsheet size={13} />
            {selectedIds.length > 0
              ? `Export ${selectedIds.length} Selected (.xlsx)`
              : `Export Aggregator Sheet (.xlsx)`}
          </Button>
        </div>
      </div>

      {/* Notices / Errors */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError("")}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/10 px-4 py-2.5 text-xs font-medium text-success"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice("")}
            className="underline font-semibold cursor-pointer"
          >
            OK
          </button>
        </div>
      )}

      {/* Helpful banner if unenriched SELF FULFILLED orders exist in lookback window */}
      {canManage && (summary?.unenrichedSelfFulfilledCount || 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>{summary?.unenrichedSelfFulfilledCount.toLocaleString()}</strong> recent{" "}
              <code className="font-mono">SELF FULFILLED</code> order(s) in the database have not yet synced their Velocity/Shopify shipped date &amp; live delivery status. Click{" "}
              <strong>Sync Live Statuses</strong> to backfill exact AWBs, shipped dates, and undelivered orders.
            </span>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={syncing}
            onClick={() => void handleSyncShopify()}
            className="h-7 px-2.5 text-[11px] shrink-0"
          >
            <RefreshCw size={11} className={syncing ? "animate-spin" : ""} /> Sync Now
          </Button>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>Undelivered ≥ {minDays} Days</span>
            <Clock size={14} className="text-amber-500" />
          </div>
          <p className="text-2xl font-bold font-mono text-foreground">
            {loading ? "…" : (summary?.totalDelayed ?? 0).toLocaleString()}
          </p>
          <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-300">
              7–10d: {summary?.sevenToTenDays ?? 0}
            </span>
            <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-orange-700 dark:text-orange-300">
              11–15d: {summary?.elevenToFifteenDays ?? 0}
            </span>
            <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-destructive font-semibold">
              15+d: {summary?.overFifteenDays ?? 0}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>At-Risk Order Value</span>
            <Truck size={14} className="text-primary" />
          </div>
          <p className="text-2xl font-bold font-mono text-foreground">
            {loading ? "…" : formatInr(summary?.totalAtRiskValue || 0)}
          </p>
          <p className="text-[11px] text-muted-foreground font-mono">
            COD: {formatInr(summary?.totalCodValue || 0)} · Prepaid:{" "}
            {formatInr(summary?.totalPrepaidValue || 0)}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab("queries")}
          className="text-left rounded-xl border border-border bg-card p-3.5 space-y-1.5 hover:border-primary/40 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>Delay Customer Queries</span>
            <Inbox size={14} className="text-primary" />
          </div>
          <p className="text-2xl font-bold font-mono text-foreground">
            {loading ? "…" : (summary?.openDelayTickets ?? 0).toLocaleString()}
            <span className="text-xs font-normal text-muted-foreground ml-1.5">
              open / {summary?.totalDelayTickets ?? 0} total
            </span>
          </p>
          <p className="text-[11px] text-muted-foreground">
            {summary?.withCustomerQueries ?? 0} delayed shipment(s) have active tickets
          </p>
        </button>

        {/* Per-Aggregator 1-Click Export Card */}
        <div className="rounded-xl border border-border bg-card p-3.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>By Aggregator (1-Click Sheet)</span>
            <FileSpreadsheet size={14} className="text-success" />
          </div>
          {summary && summary.byAggregator.length > 0 ? (
            <div className="space-y-1 max-h-20 overflow-y-auto pr-0.5">
              {summary.byAggregator.map((ag) => (
                <div
                  key={ag.name}
                  className="flex items-center justify-between gap-2 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setAggregator((curr) => (curr === ag.name ? "all" : ag.name))
                    }
                    className={`truncate font-medium cursor-pointer hover:underline ${
                      aggregator === ag.name ? "text-primary font-bold" : "text-foreground"
                    }`}
                  >
                    {ag.name}{" "}
                    <span className="font-mono text-muted-foreground">({ag.count})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerDownload("xlsx", ag.name)}
                    title={`Export ${ag.name} escalation sheet (.xlsx)`}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer shrink-0"
                  >
                    <Download size={10} /> .xlsx
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground pt-1">
              {loading ? "Loading aggregators…" : "No delayed shipments in current filter."}
            </p>
          )}
        </div>
      </div>

      {/* Sub-tabs: Shipped & Undelivered (7+ Days) vs Delay Customer Queries */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex items-center gap-1.5" role="tablist" aria-label="Delivery delay sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "shipments"}
            onClick={() => setActiveTab("shipments")}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
              activeTab === "shipments"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "bg-card border border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            <Truck size={14} />
            Shipped &amp; Undelivered ({minDays}+ Days)
            <span
              className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                activeTab === "shipments"
                  ? "bg-white/20 text-primary-foreground"
                  : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
              }`}
            >
              {summary?.totalDelayed ?? 0}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "queries"}
            onClick={() => setActiveTab("queries")}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
              activeTab === "queries"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "bg-card border border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            <Inbox size={14} />
            Order Delay Queries (Tickets)
            <span
              className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                activeTab === "queries"
                  ? "bg-white/20 text-primary-foreground"
                  : "bg-primary/15 text-primary"
              }`}
            >
              {summary?.totalDelayTickets ?? 0}
            </span>
          </button>
        </div>

        {/* Search Input shared across both tabs */}
        <div className="relative flex items-center w-full sm:w-72">
          <Search size={13} className="absolute left-3 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search order ID, AWB, phone, city…"
            aria-label="Search delayed orders and queries"
            className="h-8 w-full rounded-full border border-input bg-card pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label="Clear filter search"
              className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: SHIPPED & UNDELIVERED (7+ DAYS) */}
      {activeTab === "shipments" && (
        <div className="space-y-3">
          {/* Filter Controls Bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 text-xs">
            <label className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">Min Days:</span>
              <select
                aria-label="Minimum days since shipped"
                value={minDays}
                onChange={(e) => setMinDays(Number(e.target.value))}
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value={5}>≥ 5 days</option>
                <option value={7}>≥ 7 days (Default)</option>
                <option value={10}>≥ 10 days</option>
                <option value={14}>≥ 14 days</option>
                <option value={30}>≥ 30 days</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">Window:</span>
              <select
                aria-label="Shipped lookback window"
                value={lookbackDays}
                onChange={(e) => setLookbackDays(Number(e.target.value))}
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value={30}>Last 30 days</option>
                <option value={60}>Last 60 days</option>
                <option value={90}>Last 90 days</option>
                <option value={0}>All time</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">Aggregator:</span>
              <select
                aria-label="Filter by aggregator"
                value={aggregator}
                onChange={(e) => setAggregator(e.target.value)}
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="all">All Aggregators</option>
                {(report?.filterOptions.aggregators || []).map((ag) => (
                  <option key={ag} value={ag}>
                    {ag}
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">Courier:</span>
              <select
                aria-label="Filter by courier"
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="all">All Couriers</option>
                {(report?.filterOptions.couriers || []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">Status:</span>
              <select
                aria-label="Filter by shipment status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="all">All Undelivered</option>
                {(report?.filterOptions.statuses || []).map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none ml-1">
              <input
                type="checkbox"
                checked={includeRtoAndLost}
                onChange={(e) => setIncludeRtoAndLost(e.target.checked)}
                className="size-3.5 rounded border-input accent-primary cursor-pointer"
              />
              <span className="text-[11px] text-foreground">Include RTO / Lost</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyWithTicket}
                onChange={(e) => setOnlyWithTicket(e.target.checked)}
                className="size-3.5 rounded border-input accent-primary cursor-pointer"
              />
              <span className="text-[11px] text-foreground">Has Customer Ticket</span>
            </label>

            {(aggregator !== "all" ||
              courier !== "all" ||
              status !== "all" ||
              includeRtoAndLost ||
              onlyWithTicket ||
              searchInput) && (
              <button
                type="button"
                onClick={() => {
                  setAggregator("all");
                  setCourier("all");
                  setStatus("all");
                  setIncludeRtoAndLost(false);
                  setOnlyWithTicket(false);
                  setSearchInput("");
                }}
                className="ml-auto text-[11px] font-semibold text-primary hover:underline cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>

          {/* Selection Strip */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2 text-xs">
              <span className="font-semibold text-foreground">
                {selectedIds.length} delayed order(s) selected for aggregator escalation export
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-[11px] font-medium text-muted-foreground hover:text-foreground underline cursor-pointer"
                >
                  Clear selection
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => triggerDownload("csv")}
                  className="h-7 px-2.5 text-[11px]"
                >
                  <Download size={11} /> Export Selected (.csv)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => triggerDownload("xlsx")}
                  className="h-7 px-2.5 text-[11px]"
                >
                  <FileSpreadsheet size={11} /> Export Selected (.xlsx)
                </Button>
              </div>
            </div>
          )}

          {/* Delayed Shipments Table */}
          <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1040px] text-left text-xs border-collapse">
                <thead className="bg-muted/50 text-[10px] font-bold uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="px-3 py-2.5 w-10 text-center">
                      <input
                        type="checkbox"
                        aria-label="Select all delayed orders"
                        checked={allChecked}
                        onChange={toggleSelectAll}
                        className="size-3.5 rounded border-input accent-primary cursor-pointer"
                      />
                    </th>
                    <th className="px-3 py-2.5">Order ID &amp; Items</th>
                    <th className="px-3 py-2.5">AWB · Aggregator · Courier</th>
                    <th className="px-3 py-2.5">Status &amp; NDR</th>
                    <th className="px-3 py-2.5">Shipped &amp; Delay</th>
                    <th className="px-3 py-2.5">Customer &amp; Destination</th>
                    <th className="px-3 py-2.5 text-right">Amount</th>
                    <th className="px-3 py-2.5">Support Query</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-muted-foreground">
                        Loading delayed shipments…
                      </td>
                    </tr>
                  ) : orders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-muted-foreground space-y-1">
                        <p className="font-medium text-foreground">
                          No undelivered shipments shipped ≥ {minDays} days ago match your current filters.
                        </p>
                        <p className="text-[11px]">
                          Try adjusting the minimum days / lookback window or click{" "}
                          <strong>Sync Live Statuses</strong> above to pull latest fulfillment updates from Shopify.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    orders.map((ord) => {
                      const isChecked = selectedIds.includes(ord.id);
                      return (
                        <tr
                          key={ord.id}
                          className={`transition hover:bg-muted/30 ${
                            isChecked ? "bg-primary/5" : ""
                          }`}
                        >
                          <td className="px-3 py-3 text-center align-top">
                            <input
                              type="checkbox"
                              aria-label={`Select order ${ord.orderCode}`}
                              checked={isChecked}
                              onChange={() => toggleRow(ord.id)}
                              className="size-3.5 rounded border-input accent-primary cursor-pointer mt-0.5"
                            />
                          </td>

                          <td className="px-3 py-3 align-top max-w-[220px]">
                            <strong className="font-mono font-bold text-foreground block">
                              {ord.orderCode}
                            </strong>
                            <span className="text-[10px] text-muted-foreground block">
                              Ordered {formatDateCompact(ord.orderDate)}
                            </span>
                            {ord.itemsSummary && (
                              <p
                                className="mt-1 text-[11px] text-muted-foreground line-clamp-2"
                                title={ord.itemsSummary}
                              >
                                {ord.itemsSummary}
                              </p>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5">
                                {ord.awb ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onTrackOrder({
                                        awb: ord.awb,
                                        orderId: ord.id,
                                        orderCode: ord.orderCode,
                                        ticketId: ord.latestTicketId || undefined,
                                        courier: ord.rawCourier || ord.courier,
                                        trackingUrl: ord.trackingUrl,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
                                    title="Inspect live shipment tracking timeline"
                                  >
                                    <Truck size={10} /> {ord.awb}
                                  </button>
                                ) : (
                                  <span className="font-mono text-[10.5px] text-muted-foreground">
                                    No AWB
                                  </span>
                                )}
                                {ord.trackingUrl && (
                                  <a
                                    href={ord.trackingUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Open tracking URL"
                                    className="rounded-full border border-border p-1 text-muted-foreground hover:text-primary hover:border-primary/40 transition"
                                  >
                                    <ExternalLink size={10} />
                                  </a>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                                <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-semibold text-foreground">
                                  {ord.aggregator}
                                </span>
                                <span className="text-muted-foreground">
                                  {ord.rawCourier || ord.courier}
                                </span>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-3 align-top max-w-[210px]">
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusBadgeTone(ord.status)}`}
                            >
                              {ord.status}
                            </span>
                            {ord.ndrReason && (
                              <p className="mt-1 text-[10.5px] text-destructive leading-snug">
                                NDR: {ord.ndrReason}
                                {ord.ndrAttempts > 0 ? ` (${ord.ndrAttempts}x)` : ""}
                              </p>
                            )}
                            {ord.lastUpdatedAt && (
                              <span className="mt-0.5 block text-[10px] text-muted-foreground">
                                Last scan: {formatDateCompact(ord.lastUpdatedAt)}
                              </span>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${daysBadgeTone(ord.daysSinceShipped)}`}
                            >
                              <Clock size={10} /> {ord.daysSinceShipped} days
                            </span>
                            <span className="mt-1 block text-[10.5px] text-muted-foreground">
                              {ord.shippedDateSource === "shipped_at" ? "Shipped" : "Ordered"}:{" "}
                              {formatDateCompact(ord.shippedAt)}
                            </span>
                          </td>

                          <td className="px-3 py-3 align-top max-w-[210px]">
                            <strong className="font-semibold text-foreground block truncate">
                              {ord.customerName || "Customer"}
                            </strong>
                            {ord.customerPhone && (
                              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-primary">
                                <Phone size={10} /> {ord.customerPhone}
                              </span>
                            )}
                            {(ord.customerCity || ord.customerState) && (
                              <span className="block text-[10.5px] text-muted-foreground truncate">
                                {[ord.customerCity, ord.customerState].filter(Boolean).join(", ")}
                              </span>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                            <strong className="font-mono font-bold text-foreground block">
                              {formatInr(ord.total)}
                            </strong>
                            <span
                              className={`inline-block mt-0.5 rounded px-1.5 py-0.2 text-[10px] font-semibold uppercase ${
                                /cod/i.test(ord.paymentMethod)
                                  ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                  : "bg-success/15 text-success"
                              }`}
                            >
                              {ord.paymentMethod || "N/A"}
                            </span>
                          </td>

                          <td className="px-3 py-3 align-top">
                            {ord.latestTicketId ? (
                              <button
                                type="button"
                                onClick={() => onOpenTicket(ord.latestTicketId!)}
                                className="inline-flex flex-col items-start rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 text-left hover:bg-primary/20 transition cursor-pointer"
                              >
                                <span className="font-mono text-[10.5px] font-bold text-primary">
                                  #{String(ord.latestTicketNumber || 0).padStart(4, "0")}
                                  {ord.ticketCount > 1 ? ` (+${ord.ticketCount - 1})` : ""}
                                </span>
                                <span className="text-[10px] capitalize text-muted-foreground">
                                  {ord.latestTicketStatus}
                                </span>
                              </button>
                            ) : (
                              <span className="text-[10.5px] text-muted-foreground">
                                No ticket yet
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ORDER RECEIVING DELAY CUSTOMER QUERIES (TICKETS) */}
      {activeTab === "queries" && (
        <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-xs border-collapse">
              <thead className="bg-muted/50 text-[10px] font-bold uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="px-3.5 py-2.5">Ticket &amp; Customer</th>
                  <th className="px-3.5 py-2.5">Delay Query</th>
                  <th className="px-3.5 py-2.5">Linked Shipment &amp; Aggregator</th>
                  <th className="px-3.5 py-2.5">Delivery Age</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                      Loading order receiving delay queries…
                    </td>
                  </tr>
                ) : delayTickets.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                      No order receiving delay queries found matching your search.
                    </td>
                  </tr>
                ) : (
                  delayTickets.map((tk) => {
                    const ch = getChannelBadge(tk.channel);
                    return (
                      <tr
                        key={tk.id}
                        onClick={() => onOpenTicket(tk.id)}
                        className="hover:bg-muted/30 transition cursor-pointer"
                      >
                        <td className="px-3.5 py-3 align-top max-w-[200px]">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`size-2 rounded-full shrink-0 ${ch.dotClass}`}
                              title={ch.shortLabel}
                            />
                            <strong className="font-semibold text-foreground truncate">
                              {tk.externalUsername || tk.customerName || tk.customerEmail || "Customer"}
                            </strong>
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground mt-0.5">
                            #{String(tk.ticketNumber).padStart(4, "0")} ·{" "}
                            {formatShortDate(tk.lastMessageAt)}
                          </div>
                          {tk.customerPhone && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-primary mt-0.5">
                              <Phone size={9} /> {tk.customerPhone}
                            </span>
                          )}
                        </td>

                        <td className="px-3.5 py-3 align-top max-w-[300px]">
                          <strong className="font-semibold text-foreground block truncate">
                            {tk.subject}
                          </strong>
                          {tk.lastInboundExcerpt && (
                            <p className="mt-0.5 text-[11px] text-muted-foreground line-clamp-2">
                              {tk.lastInboundExcerpt}
                            </p>
                          )}
                        </td>

                        <td className="px-3.5 py-3 align-top">
                          {tk.orderCode ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5">
                                <strong className="font-mono text-foreground">{tk.orderCode}</strong>
                                {tk.orderStatus && (
                                  <span
                                    className={`rounded-full border px-2 py-0.2 text-[9.5px] font-bold ${statusBadgeTone(tk.orderStatus)}`}
                                  >
                                    {tk.orderStatus}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                {tk.awb && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onTrackOrder({
                                        awb: tk.awb,
                                        orderId: tk.orderId,
                                        orderCode: tk.orderCode,
                                        ticketId: tk.id,
                                        courier: tk.courier,
                                        trackingUrl: tk.trackingUrl,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-mono font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
                                  >
                                    <Truck size={9} /> {tk.awb}
                                  </button>
                                )}
                                {tk.aggregator && (
                                  <span className="text-muted-foreground">
                                    {tk.aggregator} · {tk.courier}
                                  </span>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">
                              No linked order yet
                            </span>
                          )}
                        </td>

                        <td className="px-3.5 py-3 align-top whitespace-nowrap">
                          {tk.daysSinceShipped !== null ? (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] ${daysBadgeTone(tk.daysSinceShipped)}`}
                            >
                              <Clock size={10} /> {tk.daysSinceShipped}d undelivered
                            </span>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
                        </td>

                        <td className="px-3.5 py-3 align-top whitespace-nowrap">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                              tk.status === "resolved"
                                ? "bg-success/15 text-success"
                                : tk.status === "escalated"
                                  ? "bg-destructive/15 text-destructive"
                                  : "bg-muted text-foreground"
                            }`}
                          >
                            {tk.status}
                          </span>
                        </td>

                        <td className="px-3.5 py-3 align-top text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenTicket(tk.id);
                            }}
                            className="h-7 px-2.5 text-[11px]"
                          >
                            Open Ticket →
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
