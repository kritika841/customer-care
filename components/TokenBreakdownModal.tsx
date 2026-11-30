"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  Coins,
  Cpu,
  FileStack,
  Layers,
  MessageSquare,
  Package,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import {
  formatChatModelLabel,
  formatCostInr,
  formatCostUsd,
  formatTokensCompact,
  type AiTokenTraceDetails,
} from "../lib/support-ui";

export type InspectableTokenLog = {
  id: string;
  ticketId?: string | null;
  ticketNumber?: number | null;
  subject?: string;
  customerName?: string;
  messageId?: string | null;
  operationType: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  details?: AiTokenTraceDetails | null;
  createdAt: string;
};

const OPERATION_LABELS: Record<string, string> = {
  triage: "Auto-Draft Reply",
  paraphrase: "Crafted Reply",
  decline_learning: "Memory Update",
  memory_command: "Admin Memory Edit",
  admin_rephrase: "Escalation Reply",
  compaction: "Thread Summary",
  domain_scan: "Domain Scan",
  simulate: "Simulator Test",
  embedding: "Search Embedding",
};

const DECISION_LABELS: Record<string, { label: string; tone: "success" | "amber" | "primary" }> = {
  auto_reply: { label: "Drafted Customer Reply", tone: "success" },
  craft_reply: { label: "Crafted Reply from Agent Instruction", tone: "success" },
  paraphrase: { label: "Crafted Reply from Agent Instruction", tone: "success" },
  human_action_required: { label: "Escalated for Human Action", tone: "amber" },
  ask_admin_context: { label: "Asked Admin for Missing Info", tone: "amber" },
  decline_learning: { label: "Processed Decline Teaching", tone: "primary" },
  memory_command: { label: "Updated AI Memory", tone: "primary" },
};

const CONTEXT_BUCKETS = [
  {
    key: "latestMessageTokens" as const,
    label: "Customer Question & Agent Instruction",
    barClass: "bg-rose-500",
    dotClass: "bg-rose-500",
  },
  {
    key: "threadHistoryTokens" as const,
    label: "Past Conversation History",
    barClass: "bg-sky-500",
    dotClass: "bg-sky-500",
  },
  {
    key: "adminMemoryTokens" as const,
    label: "Admin AI Memory Rules",
    barClass: "bg-purple-500",
    dotClass: "bg-purple-500",
  },
  {
    key: "storeKnowledgeTokens" as const,
    label: "Store Policies & Catalog (RAG)",
    barClass: "bg-emerald-500",
    dotClass: "bg-emerald-500",
  },
  {
    key: "ordersContextTokens" as const,
    label: "Live Order & Customer Profile",
    barClass: "bg-amber-500",
    dotClass: "bg-amber-500",
  },
  {
    key: "systemPromptTokens" as const,
    label: "Satmi AI Persona & Guardrails",
    barClass: "bg-indigo-500",
    dotClass: "bg-indigo-500",
  },
];

function friendlyOpLabel(op: string): string {
  return OPERATION_LABELS[op] || op.replaceAll("_", " ");
}

function formatWhen(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function TokenBreakdownModal({
  title,
  logs,
  initialLogId,
  loading = false,
  onClose,
}: {
  title: string;
  logs: InspectableTokenLog[];
  initialLogId?: string | null;
  loading?: boolean;
  onClose: () => void;
}) {
  const decisionLogs = logs.filter((l) => l.operationType !== "embedding");
  const embeddingLogs = logs.filter((l) => l.operationType === "embedding");

  const defaultSelectedId = (() => {
    if (initialLogId && logs.some((l) => l.id === initialLogId)) return initialLogId;
    return decisionLogs[0]?.id || logs[0]?.id || "";
  })();

  const [selectedId, setSelectedId] = useState<string>(defaultSelectedId);
  const [showEmbeddings, setShowEmbeddings] = useState<boolean>(
    decisionLogs.length === 0 ||
      Boolean(
        initialLogId &&
          embeddingLogs.some((e) => e.id === initialLogId),
      ),
  );

  const visibleLogs = showEmbeddings ? logs : decisionLogs.length > 0 ? decisionLogs : logs;
  const activeLog =
    visibleLogs.find((l) => l.id === selectedId) ||
    logs.find((l) => l.id === selectedId) ||
    visibleLogs[0] ||
    null;

  const details: AiTokenTraceDetails = activeLog?.details || {};
  const breakdown = details.contextBreakdown;
  const fed = details.fedContext;
  const thinking = details.thinking;

  const totalChatTokens = logs.reduce((s, l) => s + (l.totalTokens || 0), 0);
  const totalChatCost = logs.reduce((s, l) => s + (l.estimatedCostUsd || 0), 0);

  const breakdownSum = breakdown
    ? Math.max(
        1,
        CONTEXT_BUCKETS.reduce((sum, b) => sum + Number(breakdown[b.key] || 0), 0),
      )
    : 0;

  const ragChunks = fed?.ragChunks || [];
  const adminMemoryChunks = ragChunks.filter((c) => c.category === "admin_memory");
  const storeKnowledgeChunks = ragChunks.filter((c) => c.category !== "admin_memory");

  const rawDecision = String(thinking?.decision || details.decision || activeLog?.operationType || "");
  const decisionMeta = DECISION_LABELS[rawDecision] || {
    label: friendlyOpLabel(rawDecision || activeLog?.operationType || "AI Decision"),
    tone: "primary" as const,
  };
  const confidenceVal =
    typeof (thinking?.confidence ?? details.confidence) === "number"
      ? Math.round(Number(thinking?.confidence ?? details.confidence) * 100)
      : null;

  const activeTotalTok = Math.max(1, activeLog?.totalTokens || 1);
  const inputSharePct = activeLog
    ? Math.min(98, Math.max(2, Math.round((activeLog.inputTokens / activeTotalTok) * 100)))
    : 0;
  const outputSharePct = 100 - inputSharePct;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5">
      <button
        type="button"
        aria-label="Close token breakdown modal"
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px] cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        data-testid="token-breakdown-modal"
        className="relative z-10 w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border border-border bg-card shadow-float overflow-hidden"
      >
        {/* Clean Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 border-b border-border px-5 py-3.5 bg-muted/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex size-8 items-center justify-center rounded-xl bg-primary/15 text-primary shrink-0">
              <BrainCircuit size={17} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground truncate">
                AI Decision Process · {title}
              </h3>
              <p className="text-[11px] text-muted-foreground">
                How Satmi AI read context, thought through the query, wrote its answer &amp; used tokens
                {logs.length > 1
                  ? ` · Chat total: ${formatTokensCompact(totalChatTokens)} tok (${formatCostInr(totalChatCost)})`
                  : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close token breakdown modal"
            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Simplified AI Decision Selector (Hides noisy internal embeddings by default) */}
        {(visibleLogs.length > 1 || embeddingLogs.length > 0) && (
          <div className="shrink-0 border-b border-border bg-background/60 px-4 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto max-w-full py-0.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0 mr-1">
                Decisions:
              </span>
              {visibleLogs.map((l, idx) => {
                const active = l.id === activeLog?.id;
                return (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => setSelectedId(l.id)}
                    title={`${friendlyOpLabel(l.operationType)} · ${formatWhen(l.createdAt)}`}
                    className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      active
                        ? "border-primary bg-primary text-primary-foreground shadow-xs"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span className="opacity-70 font-mono text-[10px]">#{idx + 1}</span>
                    <span>{friendlyOpLabel(l.operationType)}</span>
                    <span className="font-mono text-[10px] opacity-85">
                      {formatTokensCompact(l.totalTokens)} tok
                    </span>
                  </button>
                );
              })}
            </div>

            {embeddingLogs.length > 0 && decisionLogs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowEmbeddings((v) => !v)}
                className="text-[10px] font-medium text-muted-foreground hover:text-foreground underline cursor-pointer shrink-0"
              >
                {showEmbeddings
                  ? "Hide search embeddings"
                  : `+ ${embeddingLogs.length} internal embedding call${embeddingLogs.length === 1 ? "" : "s"}`}
              </button>
            )}
          </div>
        )}

        {/* Body: 4-Step Visual Decision Pipeline */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {loading ? (
            <div className="py-12 text-center text-muted-foreground">
              Loading AI decision process &amp; token breakdown…
            </div>
          ) : !activeLog ? (
            <div className="py-12 text-center text-muted-foreground">
              No AI decisions recorded for this conversation yet.
            </div>
          ) : (
            <>
              {/* At-a-Glance Summary Strip */}
              <div className="rounded-xl border border-border bg-muted/25 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                      decisionMeta.tone === "success"
                        ? "border-success/35 bg-success/15 text-success"
                        : decisionMeta.tone === "amber"
                          ? "border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "border-primary/35 bg-primary/15 text-primary"
                    }`}
                  >
                    {decisionMeta.tone === "success" ? (
                      <CheckCircle2 size={12} />
                    ) : decisionMeta.tone === "amber" ? (
                      <AlertTriangle size={12} />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    {decisionMeta.label}
                  </span>

                  {confidenceVal !== null && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-semibold text-foreground">
                      <span>Confidence:</span>
                      <span className="font-mono text-primary">{confidenceVal}%</span>
                    </span>
                  )}

                  <span className="text-[11px] text-muted-foreground">
                    {formatChatModelLabel(activeLog.model)} · {formatWhen(activeLog.createdAt)}
                  </span>
                </div>

                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-bold text-amber-800 dark:text-amber-300">
                    <Coins size={12} />
                    {activeLog.totalTokens.toLocaleString()} tok ·{" "}
                    {formatCostInr(activeLog.estimatedCostUsd)}{" "}
                    <span className="font-normal opacity-80">
                      ({formatCostUsd(activeLog.estimatedCostUsd)})
                    </span>
                  </span>
                </div>
              </div>

              {/* Connected 4-Step Vertical Decision Flow */}
              <div className="relative space-y-4 before:hidden sm:before:block before:absolute before:left-[15px] before:top-6 before:bottom-6 before:w-0.5 before:bg-border/80">
                {/* STEP 1: WHAT INFORMATION WAS FED TO AI */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-primary bg-card text-xs font-bold text-primary shadow-xs">
                    1
                  </span>
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                        <Layers size={14} className="text-primary" />
                        <span>Step 1 · What Information Was Fed to AI</span>
                      </h4>
                      <div className="flex items-center gap-2">
                        {breakdown?.wasCompacted && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                            <FileStack size={10} /> Thread compacted:{" "}
                            {(breakdown.rawThreadTokens || 0).toLocaleString()} →{" "}
                            {(breakdown.threadHistoryTokens || 0).toLocaleString()} tok
                          </span>
                        )}
                        <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                          {activeLog.inputTokens.toLocaleString()} input tok
                        </span>
                      </div>
                    </div>

                    {/* Visual Stacked Context Bar */}
                    {breakdown ? (
                      <div className="space-y-2.5">
                        <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden flex">
                          {CONTEXT_BUCKETS.map((seg) => {
                            const val = Number(breakdown[seg.key] || 0);
                            if (val <= 0) return null;
                            const pct = Math.max(2, (val / breakdownSum) * 100);
                            return (
                              <div
                                key={seg.key}
                                className={`${seg.barClass} h-full`}
                                style={{ width: `${pct}%` }}
                                title={`${seg.label}: ${val.toLocaleString()} tok (${Math.round((val / breakdownSum) * 100)}%)`}
                              />
                            );
                          })}
                        </div>

                        {/* Clean plain-English breakdown chips */}
                        <div className="flex flex-wrap gap-1.5">
                          {CONTEXT_BUCKETS.map((seg) => {
                            const val = Number(breakdown[seg.key] || 0);
                            if (val <= 0) return null;
                            const pct = Math.round((val / breakdownSum) * 100);
                            return (
                              <span
                                key={seg.key}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-muted/25 px-2.5 py-1 text-[11px]"
                              >
                                <span className={`size-2 rounded-full ${seg.dotClass}`} />
                                <span className="text-foreground font-medium">{seg.label}:</span>
                                <span className="font-mono font-bold text-foreground">
                                  {formatTokensCompact(val)}
                                </span>
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  ({pct}%)
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        Fed {activeLog.inputTokens.toLocaleString()} input tokens to the model.
                      </p>
                    )}

                    {/* Exact Inputs Fed (Customer Query, Agent Instruction, Live Orders) */}
                    <div className="space-y-2 pt-1">
                      {fed?.customerQueryExcerpt && (
                        <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                            <MessageSquare size={10} /> Customer Asked
                          </span>
                          <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                            {fed.customerQueryExcerpt}
                          </p>
                        </div>
                      )}

                      {(fed?.draftInputExcerpt || fed?.instruction) && (
                        <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-primary flex items-center gap-1">
                            <UserCheck size={10} /> Agent Told AI
                          </span>
                          <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                            {fed.draftInputExcerpt || fed.instruction}
                          </p>
                          {fed.declineReason && (
                            <p className="text-[11px] text-muted-foreground">
                              <strong>Decline reason:</strong> {fed.declineReason}
                            </p>
                          )}
                        </div>
                      )}

                      {fed?.orders && fed.orders.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
                            Orders Fed:
                          </span>
                          {fed.orders.map((ord, idx) => (
                            <span
                              key={`${ord.orderCode}-${idx}`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-2.5 py-1 font-mono text-[10px] text-foreground"
                            >
                              <Package size={11} className="text-amber-600" />
                              <strong>{ord.orderCode}</strong>
                              <span className="text-muted-foreground">{ord.status}</span>
                              {ord.awb ? <span>AWB: {ord.awb}</span> : null}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Expandable AI Memory & Store Knowledge Used */}
                      {(adminMemoryChunks.length > 0 ||
                        (fed?.existingMemoriesTitles?.length || 0) > 0 ||
                        storeKnowledgeChunks.length > 0) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(adminMemoryChunks.length > 0 ||
                            (fed?.existingMemoriesTitles?.length || 0) > 0) && (
                            <details className="rounded-lg border border-purple-500/30 bg-purple-500/5 px-3 py-2">
                              <summary className="cursor-pointer flex items-center justify-between gap-2 text-[11px] font-semibold text-purple-800 dark:text-purple-300 list-none">
                                <span className="inline-flex items-center gap-1.5">
                                  <BrainCircuit size={12} />
                                  AI Memory Used (
                                  {adminMemoryChunks.length || fed?.existingMemoriesTitles?.length || 0})
                                </span>
                                <ChevronDown size={12} />
                              </summary>
                              <div className="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-1">
                                {adminMemoryChunks.length > 0
                                  ? adminMemoryChunks.map((chunk, i) => (
                                      <div
                                        key={`${chunk.documentId}-${i}`}
                                        className="rounded border border-purple-500/20 bg-card p-2 space-y-0.5"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <strong className="text-[11px] text-foreground truncate">
                                            {chunk.title}
                                          </strong>
                                          <span className="font-mono text-[10px] text-purple-700 dark:text-purple-300 shrink-0">
                                            {chunk.tokens} tok
                                          </span>
                                        </div>
                                        <p className="text-[11px] text-muted-foreground line-clamp-2">
                                          {chunk.excerpt}
                                        </p>
                                      </div>
                                    ))
                                  : fed?.existingMemoriesTitles?.map((memTitle, i) => (
                                      <span
                                        key={`mem-${i}`}
                                        className="inline-block mr-1 mb-1 rounded-full border border-purple-500/25 bg-card px-2 py-0.5 text-[10px] text-foreground"
                                      >
                                        {memTitle}
                                      </span>
                                    ))}
                              </div>
                            </details>
                          )}

                          {storeKnowledgeChunks.length > 0 && (
                            <details className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
                              <summary className="cursor-pointer flex items-center justify-between gap-2 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 list-none">
                                <span className="inline-flex items-center gap-1.5">
                                  <BookOpen size={12} />
                                  Store Docs Used ({storeKnowledgeChunks.length})
                                </span>
                                <ChevronDown size={12} />
                              </summary>
                              <div className="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-1">
                                {storeKnowledgeChunks.map((chunk, i) => (
                                  <div
                                    key={`${chunk.documentId}-${i}`}
                                    className="rounded border border-emerald-500/20 bg-card p-2 space-y-0.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <strong className="text-[11px] text-foreground truncate">
                                        {chunk.title}
                                      </strong>
                                      <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                                        {chunk.tokens} tok
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-muted-foreground line-clamp-2">
                                      {chunk.excerpt}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* STEP 2: HOW THE AI THOUGHT */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-primary bg-card text-xs font-bold text-primary shadow-xs">
                    2
                  </span>
                  <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                        <Cpu size={14} className="text-primary" />
                        <span>Step 2 · How the AI Thought</span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {thinking?.safetyCheck && (
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              thinking.safetyCheck.safe
                                ? "border-success/35 bg-success/10 text-success"
                                : "border-destructive/35 bg-destructive/10 text-destructive"
                            }`}
                          >
                            <ShieldCheck size={10} />
                            {thinking.safetyCheck.safe
                              ? "Safety Check Passed"
                              : `Guardrail: ${thinking.safetyCheck.reason}`}
                          </span>
                        )}
                        {thinking?.mandatoryEscalation?.triggered && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-destructive/35 bg-destructive/10 px-2 py-0.5 text-[10px] font-bold text-destructive">
                            <AlertTriangle size={10} />
                            Escalated: {(thinking.mandatoryEscalation.category || "").replaceAll("_", " ")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-lg border border-border bg-card p-3 text-xs text-foreground leading-relaxed whitespace-pre-line">
                      {thinking?.reasoning ||
                        details.skipReason ||
                        (details.learnedToMemory
                          ? "Analyzed the correction and saved the general rule into AI Memory."
                          : "Evaluated the customer context and generated a response using Satmi store guidelines.")}
                    </div>

                    {thinking?.grammarFixesSummary && (
                      <p className="text-[11px] text-success flex items-center gap-1.5">
                        <Sparkles size={11} className="shrink-0" />
                        <span>
                          <strong>Crafting note:</strong> {thinking.grammarFixesSummary}
                        </span>
                      </p>
                    )}

                    {thinking?.noResponseDomainFlagged && (
                      <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                        <strong>Flagged No-Response Domain:</strong> {thinking.noResponseDomainFlagged}
                        {thinking.noResponseDomainReason ? ` — ${thinking.noResponseDomainReason}` : ""}
                      </p>
                    )}

                    {((thinking?.citedDocumentTitles?.length || 0) > 0 ||
                      (thinking?.memoryOperations?.length || 0) > 0) && (
                      <div className="flex flex-wrap gap-1.5">
                        {thinking?.citedDocumentTitles?.map((docTitle, i) => (
                          <span
                            key={`cite-${i}`}
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                          >
                            <CheckCircle2 size={10} /> Used: {docTitle}
                          </span>
                        ))}
                        {thinking?.memoryOperations?.map((op, i) => (
                          <span
                            key={`op-${i}`}
                            className="inline-flex items-center gap-1 rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300"
                          >
                            <BrainCircuit size={10} /> {op.op.toUpperCase()}: {op.summary}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                {/* STEP 3: ANSWER / ACTION THE AI GAVE */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-success bg-card text-xs font-bold text-success shadow-xs">
                    3
                  </span>
                  <div className="rounded-xl border border-success/30 bg-success/5 p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                        <Send size={13} className="text-success" />
                        <span>Step 3 · Answer / Action AI Produced</span>
                      </h4>
                      <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                        {activeLog.outputTokens.toLocaleString()} output tok
                      </span>
                    </div>

                    {thinking?.customerReplyPreview ? (
                      <div className="rounded-xl border border-border bg-card p-3 text-xs text-foreground whitespace-pre-line leading-relaxed">
                        {thinking.customerReplyPreview}
                      </div>
                    ) : thinking?.questionForAdmin ? (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                          Asked Admin for Help
                        </span>
                        <p className="text-xs text-foreground leading-relaxed">
                          {thinking.questionForAdmin}
                        </p>
                      </div>
                    ) : thinking?.memoryOperations?.length ? (
                      <p className="text-xs text-foreground">
                        Applied {thinking.memoryOperations.length} AI Memory operation(s) shown in Step 2.
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        Completed {friendlyOpLabel(activeLog.operationType).toLowerCase()} ({activeLog.outputTokens.toLocaleString()} output tokens).
                      </p>
                    )}
                  </div>
                </section>

                {/* STEP 4: SIMPLE TOKEN & COST CONSUMPTION SUMMARY */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-amber-500 bg-card text-xs font-bold text-amber-600 dark:text-amber-400 shadow-xs">
                    4
                  </span>
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                        <Coins size={14} className="text-amber-600 dark:text-amber-400" />
                        <span>Step 4 · Tokens Consumed &amp; Cost</span>
                      </h4>
                      <span className="font-mono text-xs font-bold text-amber-800 dark:text-amber-300">
                        {formatCostInr(activeLog.estimatedCostUsd)} ({formatCostUsd(activeLog.estimatedCostUsd)})
                      </span>
                    </div>

                    {/* Visual Input vs Output Bar */}
                    <div className="space-y-1.5">
                      <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden flex">
                        <div
                          className="bg-primary h-full"
                          style={{ width: `${inputSharePct}%` }}
                          title={`Information Fed (Input): ${activeLog.inputTokens.toLocaleString()} tok`}
                        />
                        <div
                          className="bg-success h-full"
                          style={{ width: `${outputSharePct}%` }}
                          title={`Answer Written (Output): ${activeLog.outputTokens.toLocaleString()} tok`}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="size-2 rounded-full bg-primary" />
                          <span className="font-sans text-muted-foreground">Fed to AI:</span>
                          <strong className="text-foreground">
                            {activeLog.inputTokens.toLocaleString()} tok
                          </strong>
                          <span className="text-muted-foreground">({inputSharePct}%)</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="size-2 rounded-full bg-success" />
                          <span className="font-sans text-muted-foreground">AI Answer:</span>
                          <strong className="text-foreground">
                            {activeLog.outputTokens.toLocaleString()} tok
                          </strong>
                          <span className="text-muted-foreground">({outputSharePct}%)</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="font-sans text-muted-foreground">Total:</span>
                          <strong className="text-primary">
                            {activeLog.totalTokens.toLocaleString()} tok
                          </strong>
                        </span>
                      </div>
                    </div>

                    {(typeof details.cacheReadTokens === "number" && details.cacheReadTokens > 0) && (
                      <p className="text-[11px] text-success font-medium">
                        Prompt cache reused {details.cacheReadTokens.toLocaleString()} tokens at reduced cost.
                      </p>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
