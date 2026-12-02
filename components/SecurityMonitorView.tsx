"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  ExternalLink,
  Lock,
  MessageSquareOff,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import type { SecurityReviewRecord } from "../lib/operations/security-monitor";

type SecuritySummary = {
  pendingCount: number;
  responsePendingCount: number;
  memoryPendingCount: number;
  criticalPendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  totalCount: number;
};

const SOURCE_LABELS: Record<string, string> = {
  ai_triage: "AI Auto-Triage",
  ai_craft_reply: "Craft with AI",
  agent_reply: "Agent Reply",
  ai_approve_reply: "Approve AI Draft",
  ai_decline_reply: "Decline & Correct",
  ai_resolve_escalation: "Escalation Answer",
  ai_memory_command: "AI Memory Command",
  ai_knowledge_upsert: "Knowledge Base Upsert",
  ai_memory_propose: "Agent Memory Proposal",
};

function severityBadgeClass(sev: string): string {
  switch (sev) {
    case "critical":
      return "border-destructive/50 bg-destructive/15 text-destructive";
    case "high":
      return "border-orange-500/45 bg-orange-500/15 text-orange-700 dark:text-orange-300";
    case "medium":
      return "border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300";
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "pending_admin_approval":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    case "approved":
      return "border-success/40 bg-success/15 text-success";
    case "rejected":
      return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

export default function SecurityMonitorView({
  isAdmin,
  onOpenTicket,
  onRefreshDashboard,
}: {
  isAdmin: boolean;
  onOpenTicket: (ticketId: string) => void;
  onRefreshDashboard: () => void;
}) {
  const [reviews, setReviews] = useState<SecurityReviewRecord[]>([]);
  const [summary, setSummary] = useState<SecuritySummary>({
    pendingCount: 0,
    responsePendingCount: 0,
    memoryPendingCount: 0,
    criticalPendingCount: 0,
    approvedCount: 0,
    rejectedCount: 0,
    totalCount: 0,
  });
  const [statusFilter, setStatusFilter] = useState<
    "pending_admin_approval" | "all" | "approved" | "rejected"
  >("pending_admin_approval");
  const [kindFilter, setKindFilter] = useState<"all" | "response_approval" | "memory_approval">(
    "all",
  );
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Per-review editable overrides for Admin approval
  const [responseDrafts, setResponseDrafts] = useState<Record<string, string>>({});
  const [memoryTitles, setMemoryTitles] = useState<Record<string, string>>({});
  const [memoryContents, setMemoryContents] = useState<Record<string, string>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const loadReviews = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({
        mode: "security_reviews",
        status: statusFilter,
        reviewKind: kindFilter,
        severity: severityFilter,
        ...(search.trim() ? { q: search.trim() } : {}),
      });
      const res = await readJson<{
        ok: boolean;
        reviews: SecurityReviewRecord[];
        summary: SecuritySummary;
      }>(await fetch(`/api/support?${qs.toString()}`, { cache: "no-store" }));
      setReviews(res.reviews || []);
      if (res.summary) setSummary(res.summary);
    } catch (e) {
      setError(requestErrorMessage(e, "Failed to load security monitoring queue"));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, kindFilter, severityFilter, search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadReviews();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadReviews]);

  async function handleDecision(
    review: SecurityReviewRecord,
    decision: "approve" | "reject" | "dismiss",
    resolveTicket = false,
  ) {
    if (!isAdmin || busyId) return;
    setBusyId(review.id);
    setError("");
    setNotice("");
    try {
      const payload = (review.proposedMemoryPayload || {}) as Record<string, unknown>;
      const editedResponse =
        responseDrafts[review.id] !== undefined
          ? responseDrafts[review.id]
          : review.flaggedResponse;
      const editedMemTitle =
        memoryTitles[review.id] !== undefined
          ? memoryTitles[review.id]
          : String(payload.title || "");
      const editedMemContent =
        memoryContents[review.id] !== undefined
          ? memoryContents[review.id]
          : String(payload.content || payload.instruction || review.agentInstruction || "");

      const res = await readJson<{ ok: boolean; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "security_review_decide",
            reviewId: review.id,
            decision,
            reviewNotes: (reviewNotes[review.id] || "").trim(),
            ...(decision === "approve" && review.reviewKind === "response_approval"
              ? {
                  approvedResponse: editedResponse.trim(),
                  resolveTicket,
                }
              : {}),
            ...(decision === "approve" && review.reviewKind === "memory_approval"
              ? {
                  memoryTitle: editedMemTitle.trim(),
                  memoryContent: editedMemContent.trim(),
                }
              : {}),
          }),
        }),
      );
      setNotice(res.notice || `Security review ${decision}d.`);
      await loadReviews();
      onRefreshDashboard();
    } catch (e) {
      setError(requestErrorMessage(e, `Failed to ${decision} security item`));
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="space-y-4" data-testid="security-monitor-view">
      {/* Header + Summary KPIs */}
      <div className="panel p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-destructive/15 text-destructive border border-destructive/30">
              <ShieldAlert size={20} />
            </span>
            <div>
              <h2 className="text-base font-bold text-foreground">
                Security Monitoring &amp; Admin Approval Queue
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Suspicious queries, jailbreak attempts, phone-mismatch leaks, low-effort agent
                instructions, and irrelevant AI Memory updates are blocked automatically and held
                here for Administrator approval.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void loadReviews()}
            className="h-8 px-3 text-xs"
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            Refresh
          </Button>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-destructive">
              Pending Approval
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.pendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-orange-700 dark:text-orange-300">
              Blocked Responses
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.responsePendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300">
              Blocked Memory Updates
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.memoryPendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              Critical / High Open
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.criticalPendingCount}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-muted/30 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Reviewed (Approved / Rejected)
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.approvedCount}{" "}
              <span className="text-sm font-normal text-muted-foreground">
                / {summary.rejectedCount}
              </span>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-border">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["pending_admin_approval", `Pending (${summary.pendingCount})`],
                ["all", `All (${summary.totalCount})`],
                ["approved", `Approved (${summary.approvedCount})`],
                ["rejected", `Rejected (${summary.rejectedCount})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`rounded-full px-3 py-1 text-xs font-semibold border transition cursor-pointer ${
                  statusFilter === val
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-muted-foreground border-border hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}

            <span className="mx-1 h-4 w-px bg-border hidden sm:inline-block" />

            {(
              [
                ["all", "All Types"],
                ["response_approval", "Responses"],
                ["memory_approval", "AI Memory"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setKindFilter(val)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${
                  kindFilter === val
                    ? "bg-accent text-primary border-primary/40"
                    : "bg-background text-muted-foreground border-border hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by severity"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none"
            >
              <option value="all">All Severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>

            <div className="relative">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search flags, query, ticket #…"
                className="h-8 w-52 rounded-lg border border-input bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
              />
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-xs text-destructive flex items-center gap-2">
          <AlertTriangle size={14} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-xs text-success flex items-center gap-2">
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {!isAdmin && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <Lock size={14} className="shrink-0" />
          <span>
            You are viewing in monitor-only mode. Only <strong>Administrators</strong> can approve
            or reject held responses and AI Memory updates.
          </span>
        </div>
      )}

      {/* Review List */}
      {loading && reviews.length === 0 ? (
        <div className="panel p-8 text-center text-xs text-muted-foreground">
          Loading security monitoring records…
        </div>
      ) : reviews.length === 0 ? (
        <div className="panel p-10 text-center space-y-2">
          <ShieldCheck size={28} className="mx-auto text-success" />
          <p className="text-sm font-semibold text-foreground">No flagged items in this view</p>
          <p className="text-xs text-muted-foreground">
            The Security Monitoring Agent is actively watching all customer queries, Craft with AI
            instructions, outbound replies, and AI Memory updates.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {reviews.map((rev) => {
            const isPending = rev.status === "pending_admin_approval";
            const isMemory = rev.reviewKind === "memory_approval";
            const payload = (rev.proposedMemoryPayload || {}) as Record<string, unknown>;
            const defaultResponseText =
              responseDrafts[rev.id] !== undefined
                ? responseDrafts[rev.id]
                : rev.flaggedResponse || "";
            const defaultMemTitle =
              memoryTitles[rev.id] !== undefined
                ? memoryTitles[rev.id]
                : String(payload.title || "Admin Approved Rule");
            const defaultMemContent =
              memoryContents[rev.id] !== undefined
                ? memoryContents[rev.id]
                : String(payload.content || payload.instruction || rev.agentInstruction || "");

            return (
              <div
                key={rev.id}
                data-testid={`security-review-card-${rev.id}`}
                className={`panel p-4 space-y-3 border-l-4 ${
                  rev.severity === "critical"
                    ? "border-l-destructive"
                    : rev.severity === "high"
                      ? "border-l-orange-500"
                      : "border-l-amber-500"
                }`}
              >
                {/* Top Metadata Row */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${severityBadgeClass(rev.severity)}`}
                    >
                      <ShieldAlert size={11} />
                      {rev.severity} · {Math.round(rev.riskScore * 100)}%
                    </span>

                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                        isMemory
                          ? "border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300"
                          : "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                      }`}
                    >
                      {isMemory ? <BrainCircuit size={11} /> : <MessageSquareOff size={11} />}
                      {isMemory ? "AI Memory Hold" : "Response Hold (Not Sent)"}
                    </span>

                    <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] font-semibold text-foreground">
                      {SOURCE_LABELS[rev.sourceAction] || rev.sourceAction}
                    </span>

                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(rev.status)}`}
                    >
                      {rev.status === "pending_admin_approval"
                        ? "Awaiting Admin Approval"
                        : rev.status.toUpperCase()}
                    </span>

                    {Boolean(rev.metadata?.anomalyEscalated) && (
                      <span
                        title={`24h strikes — Actor: ${String(rev.metadata?.actorStrikes24h || 0)}, Ticket: ${String(rev.metadata?.ticketStrikes24h || 0)}`}
                        className="inline-flex items-center gap-1 rounded-full border border-destructive bg-destructive text-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                      >
                        <AlertTriangle size={10} />
                        Repeat Anomaly ({Math.max(Number(rev.metadata?.actorStrikes24h || 0), Number(rev.metadata?.ticketStrikes24h || 0))}x in 24h)
                      </span>
                    )}

                    {rev.ticketId && (
                      <button
                        type="button"
                        onClick={() => onOpenTicket(rev.ticketId!)}
                        className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/20 cursor-pointer"
                      >
                        Ticket #{String(rev.ticketNumber || "").padStart(4, "0")}
                        <ExternalLink size={10} />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span>
                      Actor:{" "}
                      <strong className="text-foreground">
                        {rev.actorName || rev.actorId || "System"}
                      </strong>
                      {rev.actorRole ? ` (${rev.actorRole})` : ""}
                    </span>
                    <span>·</span>
                    <span>{new Date(rev.createdAt).toLocaleString("en-IN")}</span>
                  </div>
                </div>

                {/* Security Flags Strip */}
                {rev.flags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {rev.flags.map((flag, idx) => (
                      <span
                        key={`${flag.code}-${idx}`}
                        title={flag.detail}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${severityBadgeClass(flag.severity)}`}
                      >
                        <AlertTriangle size={11} />
                        {flag.label}
                      </span>
                    ))}
                  </div>
                )}

                {/* Monitoring Agent Reasoning */}
                <div className="rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5 text-xs">
                  <div className="font-bold text-destructive text-[11px] uppercase tracking-wider">
                    Monitoring Agent Finding
                  </div>
                  <p className="mt-1 text-foreground leading-relaxed">{rev.reasoning || rev.summary}</p>
                </div>

                {/* Side-by-side Context */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                  {rev.customerQuery && (
                    <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Customer Query
                      </div>
                      <p className="text-foreground whitespace-pre-wrap break-words max-h-36 overflow-y-auto leading-relaxed">
                        {rev.customerQuery}
                      </p>
                    </div>
                  )}

                  {rev.agentInstruction && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                        {isMemory ? "Submitted Memory Input" : "Agent Instruction"}
                      </div>
                      <p className="text-foreground whitespace-pre-wrap break-words max-h-36 overflow-y-auto leading-relaxed">
                        {rev.agentInstruction}
                      </p>
                    </div>
                  )}

                  {rev.flaggedResponse && (
                    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-destructive">
                        Blocked / Flagged Response
                      </div>
                      <p className="text-foreground whitespace-pre-wrap break-words max-h-36 overflow-y-auto leading-relaxed">
                        {rev.flaggedResponse}
                      </p>
                    </div>
                  )}
                </div>

                {/* Admin Approval Controls */}
                {isPending && isAdmin && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-foreground">
                      Administrator Decision
                    </div>

                    {!isMemory && rev.ticketId && (
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-muted-foreground">
                          Verified Response to Send if Approved (edit before approving):
                        </span>
                        <textarea
                          rows={3}
                          value={defaultResponseText}
                          onChange={(e) =>
                            setResponseDrafts((prev) => ({ ...prev, [rev.id]: e.target.value }))
                          }
                          placeholder="Write a privacy-safe, verified response if you choose to approve and send..."
                          className="w-full rounded-xl border border-input bg-background p-2.5 text-xs text-foreground outline-none focus:border-ring resize-y"
                        />
                      </label>
                    )}

                    {isMemory && (
                      <div className="space-y-2">
                        {String(payload.kind || "") !== "memory_command" && (
                          <label className="block space-y-1">
                            <span className="text-[11px] font-semibold text-muted-foreground">
                              Memory Title (if approving):
                            </span>
                            <input
                              type="text"
                              value={defaultMemTitle}
                              onChange={(e) =>
                                setMemoryTitles((prev) => ({ ...prev, [rev.id]: e.target.value }))
                              }
                              className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                            />
                          </label>
                        )}
                        <label className="block space-y-1">
                          <span className="text-[11px] font-semibold text-muted-foreground">
                            Memory Content / Instruction (if approving):
                          </span>
                          <textarea
                            rows={2}
                            value={defaultMemContent}
                            onChange={(e) =>
                              setMemoryContents((prev) => ({ ...prev, [rev.id]: e.target.value }))
                            }
                            className="w-full rounded-xl border border-input bg-background p-2.5 text-xs text-foreground outline-none focus:border-ring resize-y"
                          />
                        </label>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        type="text"
                        value={reviewNotes[rev.id] || ""}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({ ...prev, [rev.id]: e.target.value }))
                        }
                        placeholder="Optional admin audit note (e.g. 'Phone mismatch confirmed — blocked')"
                        className="h-8 flex-1 min-w-[220px] rounded-lg border border-input bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busyId === rev.id}
                          onClick={() => void handleDecision(rev, "reject")}
                          className="h-8 px-3 text-xs border-destructive/40 text-destructive hover:bg-destructive/10"
                        >
                          <XCircle size={13} />
                          {isMemory ? "Reject Memory Update" : "Reject & Block"}
                        </Button>

                        {!isMemory && rev.ticketId ? (
                          <>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={busyId === rev.id || !defaultResponseText.trim()}
                              onClick={() => void handleDecision(rev, "approve", true)}
                              className="h-8 px-3 text-xs"
                            >
                              <CheckCircle2 size={13} />
                              Approve, Send &amp; Resolve
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={busyId === rev.id || !defaultResponseText.trim()}
                              onClick={() => void handleDecision(rev, "approve", false)}
                              className="h-8 px-3 text-xs bg-success hover:bg-success/90 border-success text-white"
                            >
                              <Send size={13} />
                              Approve &amp; Send
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={busyId === rev.id || !defaultMemContent.trim()}
                            onClick={() => void handleDecision(rev, "approve")}
                            className="h-8 px-3 text-xs"
                          >
                            <CheckCircle2 size={13} />
                            Approve &amp; Save to AI Memory
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Resolved Audit Trail */}
                {!isPending && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                    <span>
                      Reviewed by <strong className="text-foreground">{rev.reviewedByName || rev.reviewedBy || "Admin"}</strong>
                      {rev.reviewedAt ? ` on ${new Date(rev.reviewedAt).toLocaleString("en-IN")}` : ""}
                    </span>
                    {rev.reviewNotes && (
                      <span className="italic text-foreground">&ldquo;{rev.reviewNotes}&rdquo;</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
