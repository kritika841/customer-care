"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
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
  ShieldAlert,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import CancelCallModal from "./CancelCallModal";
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
  isAdmin = false,
  onOpenTicket,
  onRefreshDashboard,
}: {
  canManage: boolean;
  isAdmin?: boolean;
  onOpenTicket: (ticketId: string) => void;
  onRefreshDashboard?: () => void;
}) {
  const [report, setReport] = useState<ScheduledCallsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanBusy, setScanBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Filters
  const [statusFilter, setStatusFilter] = useState<
    | "all"
    | "scheduled"
    | "needs_timing"
    | "overdue"
    | "today"
    | "completed"
    | "missed"
    | "cancelled"
  >("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [search, setSearch] = useState("");

  // New / Pre-filled Schedule Form (call timing is OPTIONAL — agent can leave unset)
  const [formOpen, setFormOpen] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [formTicketId, setFormTicketId] = useState<string | null>(null);
  const [formTicketLabel, setFormTicketLabel] = useState("");
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formOrderCode, setFormOrderCode] = useState("");
  const [formScheduledAt, setFormScheduledAt] = useState("");
  const [formDuration, setFormDuration] = useState(15);
  const [formAgentId, setFormAgentId] = useState("");
  const [formReason, setFormReason] = useState("");
  const [formNotes, setFormNotes] = useState("");

  // Inline Set Time / Reschedule / Notes editor
  const [editingCallId, setEditingCallId] = useState<string | null>(null);
  const [editDateTime, setEditDateTime] = useState("");
  const [editNotes, setEditNotes] = useState("");

  // Cancel Callback Modal (requires mandatory cancellation reason)
  const [cancelTarget, setCancelTarget] = useState<ScheduledCallItem | null>(null);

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
        cancelledForAdmin: res.cancelledForAdmin || [],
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
    setFormScheduledAt("");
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
    setFormScheduledAt("");
    setFormDuration(15);
    setFormAgentId(req.assigneeId || "");
    setFormReason(req.reason || "Customer requested a callback");
    setFormNotes("");
    setFormOpen(true);
  }

  async function scanQueriesWithAi() {
    setScanBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await readJson<{ ok: boolean; scanned: number; scheduled: number; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "scan_ai_callbacks", limit: 80 }),
        }),
      );
      setNotice(
        res.notice ||
          `Scanned ${res.scanned} open queries and scheduled ${res.scheduled} callback(s).`,
      );
      await loadReport();
      onRefreshDashboard?.();
    } catch (err) {
      setError(requestErrorMessage(err, "Failed to scan queries for callbacks"));
    } finally {
      setScanBusy(false);
    }
  }

  async function submitScheduleCall(e: React.FormEvent) {
    e.preventDefault();
    if (!formPhone.trim() && !formName.trim()) {
      setError("Please enter customer phone or name.");
      return;
    }
    setFormBusy(true);
    setError("");
    setNotice("");
    try {
      const iso = formScheduledAt ? new Date(formScheduledAt).toISOString() : null;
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
      scheduledAt?: string | null;
      notes?: string;
      cancelReason?: string;
      markCancelReviewed?: boolean;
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
      setCancelTarget(null);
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
  const cancelledForAdmin: ScheduledCallItem[] = report?.cancelledForAdmin || [];
  const pendingRequests: PendingCallbackRequest[] = report?.pendingRequests || [];
  const agents = report?.agents || [];

  const unreviewedCancelledList = cancelledForAdmin.filter((c) => !c.cancelReviewedAt);
  const showAdminCancelPanel =
    canManage && statusFilter !== "cancelled" && cancelledForAdmin.length > 0;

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
            AI automatically schedules a callback for every query needing a call (no preset timing). Support agents set their own call times, mark calls done, or cancel with a reason shown to admins.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={scanBusy || loading}
            onClick={() => void scanQueriesWithAi()}
            data-testid="scan-ai-callbacks-btn"
            className="h-8 px-3 text-xs border-purple-500/35 text-purple-700 dark:text-purple-300 hover:bg-purple-500/10"
          >
            <Sparkles size={13} className={scanBusy ? "animate-spin" : ""} />
            {scanBusy ? "Scanning Queries…" : "AI Scan Callbacks"}
          </Button>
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
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter("needs_timing")}
          className={`panel p-3.5 text-left transition cursor-pointer hover:border-purple-500/50 ${
            (summary?.needsTiming || 0) > 0 ? "border-purple-500/40 bg-purple-500/[0.04]" : ""
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Needs Time Set</span>
            <Sparkles
              size={14}
              className={
                (summary?.needsTiming || 0) > 0
                  ? "text-purple-600 dark:text-purple-400"
                  : "text-muted-foreground"
              }
            />
          </div>
          <p
            className={`mt-1 text-2xl font-bold font-mono ${
              (summary?.needsTiming || 0) > 0
                ? "text-purple-700 dark:text-purple-300"
                : "text-foreground"
            }`}
          >
            {summary?.needsTiming ?? 0}
          </p>
        </button>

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

        <button
          type="button"
          onClick={() => setStatusFilter("cancelled")}
          data-testid="kpi-cancelled-calls-btn"
          className={`panel p-3.5 text-left transition cursor-pointer hover:border-destructive/50 ${
            canManage && (summary?.unreviewedCancelled || 0) > 0
              ? "border-destructive/45 bg-destructive/[0.05]"
              : ""
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
            <span>Cancelled</span>
            <PhoneOff
              size={14}
              className={
                (summary?.cancelled || 0) > 0 ? "text-destructive" : "text-muted-foreground"
              }
            />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <p className="text-2xl font-bold font-mono text-foreground">
              {summary?.cancelled ?? 0}
            </p>
            {canManage && (summary?.unreviewedCancelled || 0) > 0 && (
              <span className="rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-bold text-destructive">
                {summary?.unreviewedCancelled} new
              </span>
            )}
          </div>
        </button>
      </div>

      {/* Admin / Manager Review Panel: Cancelled Callback Requests & Agent Reasons */}
      {showAdminCancelPanel && (
        <section
          data-testid="admin-cancelled-calls-panel"
          className="panel p-4 border-destructive/35 bg-destructive/[0.03] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldAlert size={16} className="text-destructive shrink-0" />
              <h2 className="text-sm font-bold text-foreground">
                Cancelled Callback Requests — Agent Reasons
                {isAdmin ? " (Admin View)" : ""}
              </h2>
              <span className="rounded-full border border-destructive/35 bg-destructive/10 px-2 py-0.5 text-[10px] font-bold text-destructive">
                {cancelledForAdmin.length} cancelled
              </span>
              {unreviewedCancelledList.length > 0 && (
                <span className="rounded-full bg-destructive px-2 py-0.5 text-[10px] font-bold text-white">
                  {unreviewedCancelledList.length} pending review
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setStatusFilter("cancelled")}
              className="text-xs font-semibold text-primary hover:underline cursor-pointer"
            >
              View all cancelled →
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {(unreviewedCancelledList.length > 0
              ? unreviewedCancelledList
              : cancelledForAdmin
            )
              .slice(0, 6)
              .map((call) => {
                const isBusy = busyId === call.id;
                return (
                  <div
                    key={call.id}
                    data-testid={`admin-cancelled-card-${call.id}`}
                    className="rounded-xl border border-destructive/30 bg-card p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <strong className="text-xs font-bold text-foreground truncate">
                          {call.customerName || "Customer"}
                        </strong>
                        {call.customerPhone && (
                          <span className="font-mono text-[11px] text-primary">
                            {call.customerPhone}
                          </span>
                        )}
                        {call.ticketId && call.ticketNumber != null && (
                          <button
                            type="button"
                            onClick={() => onOpenTicket(call.ticketId!)}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-foreground hover:border-primary hover:text-primary cursor-pointer"
                          >
                            #{String(call.ticketNumber).padStart(4, "0")}
                            <ExternalLink size={9} />
                          </button>
                        )}
                        {call.source === "ai_detected" && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-purple-500/30 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                            <Sparkles size={9} /> AI Scheduled
                          </span>
                        )}
                      </div>
                      {call.cancelReviewedAt ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-semibold text-success">
                          <Check size={10} /> Reviewed
                        </span>
                      ) : (
                        <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[10px] font-bold text-destructive">
                          Unreviewed
                        </span>
                      )}
                    </div>

                    <div className="rounded-lg border border-destructive/25 bg-destructive/[0.06] px-2.5 py-2 space-y-1">
                      <p className="text-[11px] font-semibold text-destructive">
                        Cancellation Reason:
                      </p>
                      <p className="text-xs text-foreground leading-snug">
                        {call.cancelReason || "No reason recorded"}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        Cancelled by{" "}
                        <strong className="text-foreground">
                          {call.cancelledByName || "Support Agent"}
                        </strong>
                        {call.cancelledByRole
                          ? ` (${call.cancelledByRole.replaceAll("_", " ")})`
                          : ""}
                        {call.cancelledAt ? ` · ${formatCallDateTime(call.cancelledAt)}` : ""}
                      </p>
                    </div>

                    {call.reason && (
                      <p className="text-[11px] text-muted-foreground line-clamp-1">
                        Original request: {call.reason}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-border/60">
                      {!call.cancelReviewedAt && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            void mutateCall(call.id, { markCancelReviewed: true })
                          }
                          data-testid={`mark-cancel-reviewed-${call.id}`}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <Check size={11} /> Mark Reviewed
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() =>
                          void mutateCall(call.id, { status: "scheduled", scheduledAt: null })
                        }
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <CalendarClock size={11} /> Restore Call
                      </Button>
                    </div>
                  </div>
                );
              })}
          </div>
        </section>
      )}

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
              Schedule Customer Callback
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

          {/* Optional Quick Slot Buttons */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-muted-foreground mr-1">
              Optional timing:
            </span>
            <button
              type="button"
              onClick={() => setFormScheduledAt("")}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                !formScheduledAt
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-card text-muted-foreground hover:border-primary hover:text-primary"
              }`}
            >
              Set later (Agent decides)
            </button>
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
              <span className="font-semibold text-foreground">
                Call Date &amp; Time <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <input
                type="datetime-local"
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
              ["needs_timing", `Needs Time (${summary?.needsTiming ?? 0})`],
              ["overdue", `Overdue (${summary?.overdue ?? 0})`],
              ["today", `Today (${summary?.dueToday ?? 0})`],
              ["completed", `Completed (${summary?.completed ?? 0})`],
              ["missed", `Missed (${summary?.missed ?? 0})`],
              ["cancelled", `Cancelled (${summary?.cancelled ?? 0})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              data-testid={`call-filter-${key}`}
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
              placeholder="Search phone, customer, order, reason…"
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
              AI automatically schedules calls whenever it detects a customer query needs a callback. Click &ldquo;AI Scan Callbacks&rdquo; to scan open queries or &ldquo;Schedule Call&rdquo; to add one manually.
            </p>
          </div>
        ) : (
          calls.map((call) => {
            const hasTiming = Boolean(call.scheduledAt);
            const timing = describeCallTiming(call.scheduledAt);
            const isActive = call.status === "scheduled";
            const isEditing = editingCallId === call.id;
            const isBusy = busyId === call.id;
            const timingChipCls = !isActive
              ? call.status === "completed"
                ? "border-success/35 bg-success/10 text-success"
                : call.status === "missed"
                  ? "border-destructive/35 bg-destructive/10 text-destructive"
                  : "border-destructive/30 bg-destructive/[0.06] text-destructive"
              : !hasTiming
                ? "border-purple-500/40 bg-purple-500/10 text-purple-800 dark:text-purple-200"
                : timing.tone === "overdue"
                  ? "border-destructive/45 bg-destructive/12 text-destructive"
                  : timing.tone === "soon"
                    ? "border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300"
                    : timing.tone === "today"
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300";

            const fallbackDisplayTime = formatCallDateTime(
              call.scheduledAt || call.cancelledAt || call.completedAt || call.createdAt,
            );

            return (
              <div
                key={call.id}
                data-testid={`scheduled-call-row-${call.id}`}
                className={`panel p-3.5 transition ${
                  isActive && hasTiming && timing.tone === "overdue"
                    ? "border-destructive/45 bg-destructive/[0.03]"
                    : call.status === "cancelled"
                      ? "border-destructive/30 bg-destructive/[0.02]"
                      : isActive && !hasTiming
                        ? "border-purple-500/30"
                        : ""
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  {/* Left: Timing + Status */}
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`shrink-0 rounded-xl border px-3 py-2 text-center min-w-[144px] ${timingChipCls}`}
                    >
                      <p className="text-xs font-bold leading-tight">
                        {isActive
                          ? timing.shortLabel
                          : hasTiming
                            ? formatCallDateTime(call.scheduledAt)
                            : fallbackDisplayTime || "No time set"}
                      </p>
                      <p className="text-[10px] font-semibold mt-0.5">
                        {isActive
                          ? hasTiming
                            ? `${timing.relativeLabel} · ${call.durationMinutes}m`
                            : "Agent to set time"
                          : call.status.toUpperCase()}
                      </p>
                    </div>

                    {/* Center: Customer, Phone, Ticket, Reason, Cancellation Reason */}
                    <div className="min-w-0 space-y-1.5">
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
                            <Sparkles size={9} /> AI Scheduled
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

                      {/* Cancellation Reason Box (always shown for cancelled calls — highlighted for Admin) */}
                      {call.status === "cancelled" && (
                        <div
                          data-testid={`cancelled-reason-${call.id}`}
                          className="rounded-xl border border-destructive/30 bg-destructive/[0.06] px-3 py-2 space-y-1 max-w-2xl"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-destructive">
                              <PhoneOff size={10} /> Cancellation Reason
                            </span>
                            {canManage &&
                              (call.cancelReviewedAt ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-semibold text-success">
                                  <Check size={9} /> Reviewed
                                  {call.cancelReviewedBy ? ` by ${call.cancelReviewedBy}` : ""}
                                </span>
                              ) : (
                                <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[10px] font-bold text-destructive">
                                  Pending Admin Review
                                </span>
                              ))}
                          </div>
                          <p className="text-xs font-medium text-foreground leading-snug">
                            {call.cancelReason || "No reason provided"}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            Cancelled by{" "}
                            <strong className="text-foreground">
                              {call.cancelledByName || "Support Agent"}
                            </strong>
                            {call.cancelledByRole
                              ? ` (${call.cancelledByRole.replaceAll("_", " ")})`
                              : ""}
                            {call.cancelledAt ? ` · ${formatCallDateTime(call.cancelledAt)}` : ""}
                          </p>
                        </div>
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
                              setEditDateTime(
                                call.scheduledAt
                                  ? toDateTimeLocalValue(new Date(call.scheduledAt))
                                  : computeQuickSlot("in1h"),
                              );
                              setEditNotes(call.notes || "");
                            }
                          }}
                          data-testid={`set-time-btn-${call.id}`}
                          className={`h-7 px-2.5 text-[11px] ${
                            !hasTiming ? "border-primary/45 text-primary hover:bg-primary/10" : ""
                          }`}
                        >
                          <Clock size={11} /> {hasTiming ? "Reschedule" : "Set Time"}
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
                          onClick={() => setCancelTarget(call)}
                          data-testid={`cancel-call-btn-${call.id}`}
                          className="h-7 px-2.5 text-[11px] text-destructive hover:bg-destructive/10 hover:border-destructive/40"
                          title="Cancel callback request (reason required)"
                        >
                          <PhoneOff size={11} /> Cancel
                        </Button>
                      </>
                    )}
                    {!isActive && (
                      <>
                        {call.status === "cancelled" && canManage && !call.cancelReviewedAt && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() =>
                              void mutateCall(call.id, { markCancelReviewed: true })
                            }
                            className="h-7 px-2.5 text-[11px] text-success border-success/35 hover:bg-success/10"
                          >
                            <Check size={11} /> Mark Reviewed
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => {
                            setEditingCallId(call.id);
                            setEditDateTime(
                              call.scheduledAt
                                ? toDateTimeLocalValue(new Date(call.scheduledAt))
                                : "",
                            );
                            setEditNotes(call.notes || "");
                          }}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <CalendarClock size={11} /> Re-schedule
                        </Button>
                      </>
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

                {/* Inline Set Time / Reschedule / Call Notes Editor */}
                {isEditing && (
                  <div className="mt-3 pt-3 border-t border-border space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-semibold text-muted-foreground">Quick time:</span>
                      {(
                        [
                          ["in30m", "In 30m"],
                          ["in1h", "In 1h"],
                          ["today5pm", "Today 5 PM"],
                          ["tomorrow11am", "Tomorrow 11 AM"],
                        ] as const
                      ).map(([slotKey, slotLabel]) => (
                        <button
                          key={slotKey}
                          type="button"
                          onClick={() => setEditDateTime(computeQuickSlot(slotKey))}
                          className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-foreground hover:border-primary hover:text-primary cursor-pointer"
                        >
                          {slotLabel}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setEditDateTime("")}
                        className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer"
                      >
                        Clear time
                      </button>
                    </div>
                    <div className="flex flex-wrap items-end gap-2.5">
                      <label className="space-y-1 text-xs">
                        <span className="font-semibold text-foreground">
                          Call Date &amp; Time <span className="font-normal text-muted-foreground">(optional)</span>
                        </span>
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
                          disabled={isBusy}
                          onClick={() =>
                            void mutateCall(call.id, {
                              status: "scheduled",
                              scheduledAt: editDateTime
                                ? new Date(editDateTime).toISOString()
                                : null,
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
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Legacy Unpromoted Pending Callback Requests (if any exist before AI scan) */}
      {pendingRequests.length > 0 && (
        <section className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400" />
              Unqueued Callback Tickets ({pendingRequests.length})
            </h2>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={scanBusy}
              onClick={() => void scanQueriesWithAi()}
              className="h-7 px-2.5 text-[11px]"
            >
              <Sparkles size={11} /> Auto-Schedule All with AI
            </Button>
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
                      <CalendarClock size={12} /> Schedule Call
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Mandatory Cancellation Reason Modal */}
      <CancelCallModal
        key={cancelTarget?.id || "closed"}
        call={cancelTarget}
        busy={Boolean(cancelTarget && busyId === cancelTarget.id)}
        onClose={() => setCancelTarget(null)}
        onConfirm={async (callId, cancelReason) => {
          await mutateCall(callId, { status: "cancelled", cancelReason });
        }}
      />
    </div>
  );
}
