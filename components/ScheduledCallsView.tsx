"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  Package,
  Phone,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import {
  describeCallTiming,
  formatCallDateTime,
  formatShortDate,
  getChannelBadge,
  toDateTimeLocalValue,
} from "../lib/support-ui";
import type {
  PendingCallbackRequest,
  ScheduledCallItem,
  ScheduledCallsReport,
  ScheduledCallStatus,
} from "../lib/operations/scheduled-calls";

function computeQuickSlot(
  slot: "in30m" | "in1h" | "today5pm" | "tomorrow11am" | "tomorrow4pm",
): string {
  const now = new Date();
  if (slot === "in30m") {
    return toDateTimeLocalValue(new Date(now.getTime() + 30 * 60_000));
  }
  if (slot === "in1h") {
    return toDateTimeLocalValue(new Date(now.getTime() + 60 * 60_000));
  }
  if (slot === "today5pm") {
    const d = new Date(now);
    d.setHours(17, 0, 0, 0);
    if (d.getTime() <= now.getTime() + 5 * 60_000) {
      d.setDate(d.getDate() + 1);
    }
    return toDateTimeLocalValue(d);
  }
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(slot === "tomorrow11am" ? 11 : 16, 0, 0, 0);
  return toDateTimeLocalValue(d);
}

export default function ScheduledCallsView({
  canManage,
  onOpenTicket,
  onRefreshDashboard,
}: {
  canManage: boolean;
  onOpenTicket: (ticketId: string) => void;
  onRefreshDashboard?: () => void;
}) {
  const [report, setReport] = useState<ScheduledCallsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Filters
  const [statusFilter, setStatusFilter] = useState<
    "all" | "scheduled" | "overdue" | "today" | "completed" | "missed" | "cancelled"
  >("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [search, setSearch] = useState("");

  // New / Pre-filled Schedule Form
  const [formOpen, setFormOpen] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [formTicketId, setFormTicketId] = useState<string | null>(null);
  const [formTicketLabel, setFormTicketLabel] = useState("");
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formOrderCode, setFormOrderCode] = useState("");
  const [formScheduledAt, setFormScheduledAt] = useState(() => computeQuickSlot("in1h"));
  const [formDuration, setFormDuration] = useState(15);
  const [formAgentId, setFormAgentId] = useState("");
  const [formReason, setFormReason] = useState("");
  const [formNotes, setFormNotes] = useState("");

  // Inline Reschedule / Complete Note editor
  const [editingCallId, setEditingCallId] = useState<string | null>(null);
  const [editDateTime, setEditDateTime] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        mode: "scheduled_calls",
        status: statusFilter,
      });
      if (assigneeFilter && assigneeFilter !== "all") {
        params.set("assigneeId", assigneeFilter);
      }
      if (search.trim()) params.set("q", search.trim());
      const res = await readJson<{ ok: boolean } & ScheduledCallsReport>(
        await fetch(`/api/support?${params.toString()}`, { cache: "no-store" }),
      );
      setReport({
        summary: res.summary,
        calls: res.calls || [],
        pendingRequests: res.pendingRequests || [],
        agents: res.agents || [],
      });
    } catch (e) {
      setError(requestErrorMessage(e, "Failed to load call schedule"));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, assigneeFilter, search]);

  useEffect(() => {
    const t = setTimeout(() => void loadReport(), 0);
    return () => clearTimeout(t);
  }, [loadReport]);

  function resetForm() {
    setFormTicketId(null);
    setFormTicketLabel("");
    setFormName("");
    setFormPhone("");
    setFormEmail("");
    setFormOrderCode("");
    setFormScheduledAt(computeQuickSlot("in1h"));
    setFormDuration(15);
    setFormAgentId("");
    setFormReason("");
    setFormNotes("");
  }

  function prefillFromPendingRequest(req: PendingCallbackRequest) {
    setFormTicketId(req.ticketId);
    setFormTicketLabel(`#${String(req.ticketNumber).padStart(4, "0")} · ${req.subject}`);
    setFormName(req.customerName);
    setFormPhone(req.customerPhone);
    setFormEmail(req.customerEmail);
    setFormOrderCode(req.orderCode);
    setFormScheduledAt(computeQuickSlot("in1h"));
    setFormDuration(15);
    setFormAgentId(req.assigneeId || "");
    setFormReason(req.reason || "Customer requested a callback");
    setFormNotes("");
    setFormOpen(true);
  }

  async function submitScheduleCall(e: React.FormEvent) {
    e.preventDefault();
    if (!formScheduledAt) {
      setError("Please select a date & time for the call.");
      return;
    }
    if (!formPhone.trim() && !formName.trim()) {
      setError("Please enter customer phone or name.");
      return;
    }
    setFormBusy(true);
    setError("");
    setNotice("");
    try {
      const iso = new Date(formScheduledAt).toISOString();
      const res = await readJson<{ ok: boolean; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "schedule_call",
            ticketId: formTicketId,
            customerName: formName.trim(),
            customerPhone: formPhone.trim(),
            customerEmail: formEmail.trim(),
            orderCode: formOrderCode.trim(),
            scheduledAt: iso,
            durationMinutes: formDuration,
            assignedAgentId: formAgentId || null,
            reason: formReason.trim(),
            notes: formNotes.trim(),
          }),
        }),
      );
      setNotice(res.notice || "Call scheduled.");
      resetForm();
      setFormOpen(false);
      await loadReport();
      onRefreshDashboard?.();
    } catch (err) {
      setError(requestErrorMessage(err, "Failed to schedule call"));
    } finally {
      setFormBusy(false);
    }
  }

  async function mutateCall(
    callId: string,
    patch: {
      status?: ScheduledCallStatus;
      scheduledAt?: string;
      notes?: string;
    },
  ) {
    setBusyId(callId);
    setError("");
    setNotice("");
    try {
      const res = await readJson<{ ok: boolean; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_scheduled_call",
            callId,
            ...patch,
          }),
        }),
      );
      setNotice(res.notice || "Call updated.");
      setEditingCallId(null);
      await loadReport();
      onRefreshDashboard?.();
    } catch (err) {
      setError(requestErrorMessage(err, "Could not update call"));
    } finally {
      setBusyId("");
    }
  }

  async function removeCall(callId: string) {
    if (!confirm("Delete this scheduled call entry?")) return;
    setBusyId(callId);
    setError("");
    try {
      await readJson(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete_scheduled_call", callId }),
        }),
      );
      setNotice("Scheduled call deleted.");
      await loadReport();
      onRefreshDashboard?.();
    } catch (err) {
      setError(requestErrorMessage(err, "Could not delete call"));
    } finally {
      setBusyId("");
    }
  }

  const summary = report?.summary;
  const calls: ScheduledCallItem[] = report?.calls || [];
  const pendingRequests: PendingCallbackRequest[] = report?.pendingRequests || [];
  const agents = report?.agents || [];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground flex items-center gap-2">
            <PhoneCall size={19} className="text-primary" />
            Call Schedule &amp; Arranged Callbacks
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Track every arranged customer call with exact IST timings, overdue reminders, AI-detected callback times, and unscheduled callback requests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void loadReport()}
            className="h-8 px-3 text-xs"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              if (!formOpen) resetForm();
              setFormOpen((v) => !v);
            }}
            data-testid="open-schedule-call-btn"
            className="h-8 px-3.5 text-xs"
          >
            {formOpen ? <X size={13} /> : <Plus size={13} />}
            {formOpen ? "Close Form" : "Schedule Call"}
          </Button>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} className="underline cursor-pointer">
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
          <button type="button" onClick={() => setNotice("")} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter("overdue")}
          className={`panel p-3.5 text-left transition cursor-pointer hover:border-destructive/50 ${
            (summary?.overdue || 0) > 0 ? "border-destructive/40 bg-destructive/5" : ""
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Overdue / Due Now</span>
            <AlertTriangle
              size={14}
              className={(summary?.overdue || 0) > 0 ? "text-destructive" : "text-muted-foreground"}
            />
          </div>
          <p
            className={`mt-1 text-2xl font-bold font-mono ${
              (summary?.overdue || 0) > 0 ? "text-destructive" : "text-foreground"
            }`}
          >
            {summary?.overdue ?? 0}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter("today")}
          className="panel p-3.5 text-left transition cursor-pointer hover:border-primary/50"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Today&apos;s Calls</span>
            <CalendarClock size={14} className="text-primary" />
          </div>
          <p className="mt-1 text-2xl font-bold font-mono text-foreground">
            {summary?.dueToday ?? 0}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter("scheduled")}
          className="panel p-3.5 text-left transition cursor-pointer hover:border-primary/50"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>All Scheduled</span>
            <Clock size={14} className="text-sky-600 dark:text-sky-400" />
          </div>
          <p className="mt-1 text-2xl font-bold font-mono text-foreground">
            {summary?.totalScheduled ?? 0}
          </p>
        </button>

        <div className="panel p-3.5 text-left">
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Needs Timing Set</span>
            <Phone size={14} className="text-amber-600 dark:text-amber-400" />
          </div>
          <p
            className={`mt-1 text-2xl font-bold font-mono ${
              (summary?.unscheduledRequests || 0) > 0
                ? "text-amber-700 dark:text-amber-300"
                : "text-foreground"
            }`}
          >
            {summary?.unscheduledRequests ?? 0}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter("completed")}
          className="panel p-3.5 text-left transition cursor-pointer hover:border-success/50"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Completed</span>
            <CheckCircle2 size={14} className="text-success" />
          </div>
          <p className="mt-1 text-2xl font-bold font-mono text-success">
            {summary?.completed ?? 0}
          </p>
        </button>
      </div>

      {/* Schedule Call Form */}
      {formOpen && (
        <form
          onSubmit={(e) => void submitScheduleCall(e)}
          className="panel p-4 space-y-3 border-primary/40 bg-primary/5"
          data-testid="schedule-call-form"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <CalendarClock size={16} className="text-primary" />
              Arrange / Schedule Customer Call
            </h2>
            {formTicketLabel && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-card px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                Linked Ticket: {formTicketLabel}
                <button
                  type="button"
                  onClick={() => {
                    setFormTicketId(null);
                    setFormTicketLabel("");
                  }}
                  className="hover:text-destructive cursor-pointer"
                >
                  <X size={11} />
                </button>
              </span>
            )}
          </div>

          {/* Quick Slot Buttons */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-muted-foreground mr-1">Quick timing:</span>
            {(
              [
                ["in30m", "In 30 min"],
                ["in1h", "In 1 hour"],
                ["today5pm", "Today 5:00 PM"],
                ["tomorrow11am", "Tomorrow 11:00 AM"],
                ["tomorrow4pm", "Tomorrow 4:00 PM"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFormScheduledAt(computeQuickSlot(key))}
                className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-foreground hover:border-primary hover:text-primary transition cursor-pointer"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Call Date &amp; Time *</span>
              <input
                type="datetime-local"
                required
                value={formScheduledAt}
                onChange={(e) => setFormScheduledAt(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Customer Phone *</span>
              <input
                type="tel"
                placeholder="e.g. 9955729365"
                value={formPhone}
                onChange={(e) => setFormPhone(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Customer Name</span>
              <input
                type="text"
                placeholder="Customer name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Order ID (optional)</span>
              <input
                type="text"
                placeholder="e.g. SI0727027"
                value={formOrderCode}
                onChange={(e) => setFormOrderCode(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Assigned Agent</span>
              <select
                value={formAgentId}
                onChange={(e) => setFormAgentId(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="">Assign to me / Default</option>
                {agents.map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.name} ({a.role.replace("_", " ")})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-foreground">Duration</span>
              <select
                value={formDuration}
                onChange={(e) => setFormDuration(Number(e.target.value))}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value={10}>10 mins</option>
                <option value={15}>15 mins</option>
                <option value={30}>30 mins</option>
                <option value={45}>45 mins</option>
                <option value={60}>60 mins</option>
              </select>
            </label>

            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="font-semibold text-foreground">Call Agenda / Reason</span>
              <input
                type="text"
                placeholder="e.g. Confirm re-delivery address & Xpressbees issue"
                value={formReason}
                onChange={(e) => setFormReason(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                resetForm();
                setFormOpen(false);
              }}
              className="h-8 px-3 text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={formBusy}
              data-testid="submit-schedule-call-btn"
              className="h-8 px-4 text-xs"
            >
              <CalendarClock size={13} />
              {formBusy ? "Saving…" : "Save Call Schedule"}
            </Button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="panel p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["all", "All"],
              ["scheduled", `Scheduled (${summary?.totalScheduled ?? 0})`],
              ["overdue", `Overdue (${summary?.overdue ?? 0})`],
              ["today", `Today (${summary?.dueToday ?? 0})`],
              ["completed", `Completed (${summary?.completed ?? 0})`],
              ["missed", `Missed (${summary?.missed ?? 0})`],
              ["cancelled", "Cancelled"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                statusFilter === key
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && agents.length > 0 && (
            <select
              aria-label="Filter calls by agent"
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
            >
              <option value="all">All Agents</option>
              <option value="unassigned">Unassigned</option>
              {agents.map((a) => (
                <option key={a.userId} value={a.userId}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-2.5 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search phone, customer, order…"
              className="h-8 w-56 rounded-lg border border-input bg-background pl-8 pr-3 text-xs text-foreground outline-none focus:border-ring"
            />
          </div>
        </div>
      </div>

      {/* Scheduled Calls Timeline List */}
      <div className="space-y-2.5">
        {loading && !report ? (
          <div className="panel py-14 text-center text-xs text-muted-foreground">
            Loading call schedule…
          </div>
        ) : calls.length === 0 ? (
          <div className="panel py-12 px-6 text-center space-y-2">
            <CalendarClock size={26} className="mx-auto text-muted-foreground/50" />
            <p className="text-sm font-semibold text-foreground">
              No calls match this filter yet
            </p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              Schedule a callback using the button above, from any ticket&apos;s right-hand panel, or click &ldquo;Set Call Time&rdquo; on a pending callback request below.
            </p>
          </div>
        ) : (
          calls.map((call) => {
            const timing = describeCallTiming(call.scheduledAt);
            const isActive = call.status === "scheduled";
            const isEditing = editingCallId === call.id;
            const isBusy = busyId === call.id;
            const timingChipCls = !isActive
              ? call.status === "completed"
                ? "border-success/35 bg-success/10 text-success"
                : call.status === "missed"
                  ? "border-destructive/35 bg-destructive/10 text-destructive"
                  : "border-border bg-muted text-muted-foreground"
              : timing.tone === "overdue"
                ? "border-destructive/45 bg-destructive/12 text-destructive"
                : timing.tone === "soon"
                  ? "border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300"
                  : timing.tone === "today"
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300";

            return (
              <div
                key={call.id}
                data-testid={`scheduled-call-row-${call.id}`}
                className={`panel p-3.5 transition ${
                  isActive && timing.tone === "overdue"
                    ? "border-destructive/45 bg-destructive/[0.03]"
                    : ""
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  {/* Left: Timing + Status */}
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`shrink-0 rounded-xl border px-3 py-2 text-center min-w-[140px] ${timingChipCls}`}
                    >
                      <p className="text-xs font-bold leading-tight">
                        {timing.shortLabel || formatCallDateTime(call.scheduledAt)}
                      </p>
                      <p className="text-[10px] font-semibold mt-0.5">
                        {isActive
                          ? `${timing.relativeLabel} · ${call.durationMinutes}m`
                          : call.status.toUpperCase()}
                      </p>
                    </div>

                    {/* Center: Customer, Phone, Ticket, Reason */}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-bold text-foreground truncate">
                          {call.customerName || "Customer"}
                        </strong>
                        {call.customerPhone && (
                          <a
                            href={`tel:${call.customerPhone.replace(/[^\d+]/g, "")}`}
                            className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition"
                          >
                            <Phone size={10} /> {call.customerPhone}
                          </a>
                        )}
                        {call.orderCode && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-foreground">
                            <Package size={10} /> {call.orderCode}
                          </span>
                        )}
                        {call.ticketId && call.ticketNumber != null && (
                          <button
                            type="button"
                            onClick={() => onOpenTicket(call.ticketId!)}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground hover:border-primary hover:text-primary transition cursor-pointer"
                          >
                            #{String(call.ticketNumber).padStart(4, "0")}
                            <ExternalLink size={10} />
                          </button>
                        )}
                        {call.source === "ai_detected" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                            <Sparkles size={9} /> AI Detected
                          </span>
                        )}
                      </div>

                      {call.reason && (
                        <p className="text-xs text-foreground leading-snug">{call.reason}</p>
                      )}
                      {call.notes && (
                        <p className="text-[11px] text-muted-foreground italic">
                          Notes: {call.notes}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                        {call.assignedAgentName && (
                          <span className="inline-flex items-center gap-1">
                            <User size={11} /> {call.assignedAgentName}
                          </span>
                        )}
                        {call.ticketSubject && (
                          <span className="truncate max-w-[320px]">{call.ticketSubject}</span>
                        )}
                        {call.completedAt && (
                          <span className="text-success">
                            Completed {formatShortDate(call.completedAt)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {isActive && (
                      <>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void mutateCall(call.id, { status: "completed" })}
                          className="h-7 px-2.5 text-[11px] bg-success hover:bg-success/90 border-success text-white"
                        >
                          <CheckCircle2 size={12} /> Mark Done
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            if (isEditing) {
                              setEditingCallId(null);
                            } else {
                              setEditingCallId(call.id);
                              setEditDateTime(toDateTimeLocalValue(new Date(call.scheduledAt)));
                              setEditNotes(call.notes || "");
                            }
                          }}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <Clock size={11} /> Reschedule
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void mutateCall(call.id, { status: "missed" })}
                          className="h-7 px-2 text-[11px] text-amber-700 dark:text-amber-300"
                          title="Mark customer missed / unanswered"
                        >
                          <PhoneMissed size={11} /> Missed
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void mutateCall(call.id, { status: "cancelled" })}
                          className="h-7 px-2 text-[11px] text-muted-foreground"
                          title="Cancel scheduled call"
                        >
                          <PhoneOff size={11} />
                        </Button>
                      </>
                    )}
                    {!isActive && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingCallId(call.id);
                          setEditDateTime(computeQuickSlot("in1h"));
                          setEditNotes(call.notes || "");
                        }}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <CalendarClock size={11} /> Re-schedule
                      </Button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void removeCall(call.id)}
                        title="Delete call entry"
                        className="flex size-7 items-center justify-center rounded-lg border border-border text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive transition cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline Reschedule / Call Notes Editor */}
                {isEditing && (
                  <div className="mt-3 pt-3 border-t border-border flex flex-wrap items-end gap-2.5">
                    <label className="space-y-1 text-xs">
                      <span className="font-semibold text-foreground">New Date &amp; Time</span>
                      <input
                        type="datetime-local"
                        value={editDateTime}
                        onChange={(e) => setEditDateTime(e.target.value)}
                        className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-1 text-xs flex-1 min-w-[200px]">
                      <span className="font-semibold text-foreground">Call Notes / Outcome</span>
                      <input
                        type="text"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="e.g. Customer asked to call back after 6 PM"
                        className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground"
                      />
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={isBusy || !editDateTime}
                        onClick={() =>
                          void mutateCall(call.id, {
                            status: "scheduled",
                            scheduledAt: new Date(editDateTime).toISOString(),
                            notes: editNotes.trim(),
                          })
                        }
                        className="h-8 px-3 text-xs"
                      >
                        Save Schedule
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setEditingCallId(null)}
                        className="h-8 px-2.5 text-xs"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Pending Callback Requests (Tickets needing a Call Time) */}
      {pendingRequests.length > 0 && (
        <section className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400" />
              Pending Callback Requests — Timing Not Set Yet ({pendingRequests.length})
            </h2>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {pendingRequests.map((req) => {
              const ch = getChannelBadge(req.channel);
              return (
                <div
                  key={req.ticketId}
                  className="panel p-3.5 border-amber-500/35 bg-amber-500/[0.04] flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`size-2 rounded-full shrink-0 ${ch.dotClass}`} />
                        <strong className="text-xs font-bold text-foreground truncate">
                          {req.customerName}
                        </strong>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          #{String(req.ticketNumber).padStart(4, "0")}
                        </span>
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {formatShortDate(req.requestedAt)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2">{req.reason}</p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {req.customerPhone && (
                        <span className="inline-flex items-center gap-1 font-mono text-primary">
                          <Phone size={10} /> {req.customerPhone}
                        </span>
                      )}
                      {req.orderCode && (
                        <span className="inline-flex items-center gap-1 font-mono text-muted-foreground">
                          <Package size={10} /> {req.orderCode}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => onOpenTicket(req.ticketId)}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      Open Ticket
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => prefillFromPendingRequest(req)}
                      className="h-7 px-3 text-[11px]"
                    >
                      <CalendarClock size={12} /> Set Call Time
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
