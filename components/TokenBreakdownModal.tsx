"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  Coins,
  Cpu,
  Database,
  FileStack,
  Layers,
  MessageSquare,
  Package,
  ShieldCheck,
  Sparkles,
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

const CONTEXT_SEGMENTS = [
  {
    key: "systemPromptTokens" as const,
    label: "System & Persona Rules",
    barClass: "bg-indigo-500",
    dotClass: "bg-indigo-500",
  },
  {
    key: "adminMemoryTokens" as const,
    label: "AI Memory (Admin Rules)",
    barClass: "bg-purple-500",
    dotClass: "bg-purple-500",
  },
  {
    key: "storeKnowledgeTokens" as const,
    label: "Store Knowledge (RAG)",
    barClass: "bg-emerald-500",
    dotClass: "bg-emerald-500",
  },
  {
    key: "ordersContextTokens" as const,
    label: "Live Orders & Customer 360",
    barClass: "bg-amber-500",
    dotClass: "bg-amber-500",
  },
  {
    key: "threadHistoryTokens" as const,
    label: "Conversation History / Summary",
    barClass: "bg-sky-500",
    dotClass: "bg-sky-500",
  },
  {
    key: "latestMessageTokens" as const,
    label: "Latest Message / Instruction",
    barClass: "bg-rose-500",
    dotClass: "bg-rose-500",
  },
];

function formatWhen(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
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
  const [selectedId, setSelectedId] = useState<string>(
    initialLogId || logs[0]?.id || "",
  );

  const activeLog =
    logs.find((l) => l.id === selectedId) || logs[0] || null;
  const details: AiTokenTraceDetails = activeLog?.details || {};
  const breakdown = details.contextBreakdown;
  const fed = details.fedContext;
  const thinking = details.thinking;

  const totalChatTokens = logs.reduce((s, l) => s + (l.totalTokens || 0), 0);
  const totalChatCost = logs.reduce((s, l) => s + (l.estimatedCostUsd || 0), 0);

  const breakdownSum = breakdown
    ? Math.max(
        1,
        (breakdown.systemPromptTokens || 0) +
          (breakdown.adminMemoryTokens || 0) +
          (breakdown.storeKnowledgeTokens || 0) +
          (breakdown.ordersContextTokens || 0) +
          (breakdown.threadHistoryTokens || 0) +
          (breakdown.latestMessageTokens || 0),
      )
    : 0;

  const ragChunks = fed?.ragChunks || [];
  const adminMemoryChunks = ragChunks.filter((c) => c.category === "admin_memory");
  const storeKnowledgeChunks = ragChunks.filter((c) => c.category !== "admin_memory");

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
        className="relative z-10 w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-border bg-card shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 border-b border-border px-5 py-3.5 bg-muted/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex size-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
              <Coins size={16} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground truncate">{title}</h3>
              <p className="text-[11px] text-muted-foreground">
                Full AI Context Fed, Memory Used, Reasoning Trace &amp; Token Consumption
                {logs.length > 1
                  ? ` · ${logs.length} requests · ${formatTokensCompact(totalChatTokens)} tok · ${formatCostUsd(totalChatCost)} (${formatCostInr(totalChatCost)})`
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

        {/* Multi-request selector bar if > 1 log */}
        {logs.length > 1 && (
          <div className="shrink-0 border-b border-border bg-background/60 px-4 py-2 flex items-center gap-1.5 overflow-x-auto">
            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0 mr-1">
              AI Calls:
            </span>
            {logs.map((l) => {
              const active = l.id === activeLog?.id;
              return (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setSelectedId(l.id)}
                  className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span className="capitalize">{l.operationType.replaceAll("_", " ")}</span>
                  <span className="font-mono text-[10px] opacity-85">
                    {formatTokensCompact(l.totalTokens)} tok
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {loading ? (
            <div className="py-12 text-center text-muted-foreground">
              Loading AI token &amp; context breakdown…
            </div>
          ) : !activeLog ? (
            <div className="py-12 text-center text-muted-foreground">
              No AI token consumption records found yet.
            </div>
          ) : (
            <>
              {/* 1. Token Consumption Summary Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Input Fed
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-foreground">
                    {activeLog.inputTokens.toLocaleString()}
                  </p>
                  <span className="text-[10px] font-mono text-muted-foreground block">
                    {typeof details.cacheReadTokens === "number" && details.cacheReadTokens > 0
                      ? `Cache read: ${details.cacheReadTokens.toLocaleString()}`
                      : typeof details.cacheWriteTokens === "number" && details.cacheWriteTokens > 0
                        ? `Cache write: ${details.cacheWriteTokens.toLocaleString()}`
                        : details.isEstimated
                          ? "Estimated prompt tokens"
                          : "Exact provider count"}
                  </span>
                </div>

                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Output Generated
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-foreground">
                    {activeLog.outputTokens.toLocaleString()}
                  </p>
                  <span className="text-[10px] text-muted-foreground block capitalize">
                    {activeLog.operationType.replaceAll("_", " ")}
                  </span>
                </div>

                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Total Consumed
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-primary">
                    {activeLog.totalTokens.toLocaleString()}
                  </p>
                  <span className="text-[10px] text-muted-foreground block truncate" title={activeLog.model}>
                    {formatChatModelLabel(activeLog.model)}
                  </span>
                </div>

                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Request Spend
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-amber-800 dark:text-amber-300">
                    {formatCostUsd(activeLog.estimatedCostUsd)}
                  </p>
                  <span className="text-[10px] font-mono text-amber-700/80 dark:text-amber-300/80 block">
                    {formatCostInr(activeLog.estimatedCostUsd)} · {formatWhen(activeLog.createdAt)}
                  </span>
                </div>
              </div>

              {/* 2. Prompt Information Breakdown (How Much Information Was Fed Per Category) */}
              <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                    <Layers size={14} className="text-primary" />
                    What Information Was Fed Into This AI Call
                  </h4>
                  {breakdown?.wasCompacted && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                      <FileStack size={10} /> Compacted:{" "}
                      {(breakdown.rawThreadTokens || 0).toLocaleString()} raw →{" "}
                      {(breakdown.threadHistoryTokens || 0).toLocaleString()} fed tok
                    </span>
                  )}
                </div>

                {breakdown ? (
                  <>
                    {/* Visual Stacked Context Bar */}
                    <div className="h-3 w-full rounded-full bg-muted overflow-hidden flex">
                      {CONTEXT_SEGMENTS.map((seg) => {
                        const val = Number(breakdown[seg.key] || 0);
                        if (val <= 0) return null;
                        const pct = Math.max(1.5, (val / breakdownSum) * 100);
                        return (
                          <div
                            key={seg.key}
                            className={`${seg.barClass} h-full transition-all`}
                            style={{ width: `${pct}%` }}
                            title={`${seg.label}: ${val.toLocaleString()} tokens (${Math.round((val / breakdownSum) * 100)}%)`}
                          />
                        );
                      })}
                    </div>

                    {/* Per-Category Numeric Breakdown Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {CONTEXT_SEGMENTS.map((seg) => {
                        const val = Number(breakdown[seg.key] || 0);
                        const pct = breakdownSum > 0 ? Math.round((val / breakdownSum) * 100) : 0;
                        return (
                          <div
                            key={seg.key}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2"
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <span className={`size-2.5 rounded-full shrink-0 ${seg.dotClass}`} />
                              <span className="text-[11px] font-medium text-foreground truncate">
                                {seg.label}
                              </span>
                            </span>
                            <span className="font-mono text-[11px] font-semibold text-foreground shrink-0">
                              {val.toLocaleString()}{" "}
                              <span className="text-[10px] font-normal text-muted-foreground">
                                ({pct}%)
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Cache stats if Anthropic caching was active */}
                    {(typeof details.cacheReadTokens === "number" ||
                      typeof details.cacheWriteTokens === "number") && (
                      <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-mono text-muted-foreground border-t border-border/60">
                        <span>
                          Uncached In:{" "}
                          <strong className="text-foreground">
                            {(details.uncachedInputTokens ?? activeLog.inputTokens).toLocaleString()}
                          </strong>
                        </span>
                        <span>
                          Cache Read:{" "}
                          <strong className="text-success">
                            {(details.cacheReadTokens || 0).toLocaleString()}
                          </strong>
                        </span>
                        <span>
                          Cache Write:{" "}
                          <strong className="text-foreground">
                            {(details.cacheWriteTokens || 0).toLocaleString()}
                          </strong>
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    This request was logged before detailed prompt-slice tracing was enabled (Total
                    input: {activeLog.inputTokens.toLocaleString()} tokens, output:{" "}
                    {activeLog.outputTokens.toLocaleString()} tokens). New AI runs will display the
                    complete per-section token breakdown here.
                  </p>
                )}
              </section>

              {/* 3. How the AI Thought (Reasoning, Decision, Guardrails & Memory Ops) */}
              <section className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                    <Cpu size={14} className="text-primary" />
                    How the AI Thought &amp; Decided
                  </h4>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(thinking?.decision || details.decision) && (
                      <span className="rounded-full border border-primary/35 bg-primary/15 px-2.5 py-0.5 text-[10px] font-bold uppercase text-primary">
                        {(thinking?.decision || details.decision || "").replaceAll("_", " ")}
                      </span>
                    )}
                    {typeof (thinking?.confidence ?? details.confidence) === "number" && (
                      <span className="rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[10px] font-semibold text-foreground">
                        Confidence: {Math.round(Number(thinking?.confidence ?? details.confidence) * 100)}%
                      </span>
                    )}
                    {thinking?.mandatoryEscalation?.triggered && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-destructive/35 bg-destructive/15 px-2 py-0.5 text-[10px] font-bold text-destructive">
                        <AlertTriangle size={10} /> Guardrail Escalation:{" "}
                        {(thinking.mandatoryEscalation.category || "").replaceAll("_", " ")}
                      </span>
                    )}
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
                          : `Blocked: ${thinking.safetyCheck.reason}`}
                      </span>
                    )}
                  </div>
                </div>

                {thinking?.reasoning ? (
                  <div className="rounded-lg border border-border bg-card p-3 text-xs text-foreground leading-relaxed whitespace-pre-line">
                    {thinking.reasoning}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    {details.skipReason ||
                      (details.learnedToMemory
                        ? "Saved generalized rule to AI memory."
                        : "No extended reasoning trace recorded for this legacy request.")}
                  </p>
                )}

                {thinking?.grammarFixesSummary && (
                  <p className="text-[11px] text-success flex items-center gap-1.5">
                    <Sparkles size={12} /> <strong>Paraphrase Changes:</strong>{" "}
                    {thinking.grammarFixesSummary}
                  </p>
                )}

                {thinking?.noResponseDomainFlagged && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                    <strong>No-Response Domain Flagged:</strong> {thinking.noResponseDomainFlagged}
                    {thinking.noResponseDomainReason ? ` — ${thinking.noResponseDomainReason}` : ""}
                  </div>
                )}

                {/* AI Memory Operations Executed */}
                {thinking?.memoryOperations && thinking.memoryOperations.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300 flex items-center gap-1">
                      <BrainCircuit size={12} /> AI Memory Updates Executed
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {thinking.memoryOperations.map((op, i) => (
                        <span
                          key={`${op.op}-${i}`}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                            op.op === "create"
                              ? "border-success/35 bg-success/10 text-success"
                              : op.op === "update"
                                ? "border-purple-500/35 bg-purple-500/10 text-purple-700 dark:text-purple-300"
                                : op.op === "delete"
                                  ? "border-destructive/35 bg-destructive/10 text-destructive"
                                  : "border-border bg-muted text-muted-foreground"
                          }`}
                        >
                          <strong className="uppercase">{op.op}:</strong>
                          <span>{op.summary}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Cited Docs & Tags */}
                {((thinking?.citedDocumentTitles?.length || 0) > 0 ||
                  (thinking?.suggestedTags?.length || 0) > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {thinking?.citedDocumentTitles?.map((docTitle, i) => (
                      <span
                        key={`cite-${i}`}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300"
                      >
                        <CheckCircle2 size={10} /> Cited: {docTitle}
                      </span>
                    ))}
                    {thinking?.suggestedTags?.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-border bg-card px-2 py-0.5 font-medium text-muted-foreground"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                {thinking?.customerReplyPreview && (
                  <div className="rounded-lg border border-success/25 bg-success/5 p-3 space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-success">
                      Generated Response
                    </span>
                    <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                      {thinking.customerReplyPreview}
                    </p>
                  </div>
                )}

                {thinking?.questionForAdmin && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                      Question Escalated to Admin
                    </span>
                    <p className="text-xs text-foreground">{thinking.questionForAdmin}</p>
                  </div>
                )}
              </section>

              {/* 4. What Went Into / Came From AI Memory & Store Knowledge */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {/* AI Memory Fed */}
                <section className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-purple-800 dark:text-purple-300 flex items-center gap-1.5">
                      <BrainCircuit size={14} /> AI Memory Fed
                    </h4>
                    <span className="font-mono text-[10px] text-purple-700 dark:text-purple-300">
                      {adminMemoryChunks.length > 0
                        ? `${adminMemoryChunks.length} chunk(s) · ${(breakdown?.adminMemoryTokens || 0).toLocaleString()} tok`
                        : fed?.existingMemoriesCount !== undefined
                          ? `${fed.existingMemoriesCount} existing memories · ${(breakdown?.existingMemoriesTokens || 0).toLocaleString()} tok`
                          : "0 AI Memory chunks"}
                    </span>
                  </div>

                  {adminMemoryChunks.length > 0 ? (
                    <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                      {adminMemoryChunks.map((chunk, idx) => (
                        <div
                          key={`${chunk.documentId}-${idx}`}
                          className="rounded-lg border border-purple-500/25 bg-card p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-[11px] font-bold text-foreground truncate">
                              {chunk.title}
                            </strong>
                            <span className="font-mono text-[10px] text-purple-700 dark:text-purple-300 shrink-0">
                              {chunk.tokens} tok
                              {chunk.rrfScore ? ` · RRF ${chunk.rrfScore}` : ""}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground line-clamp-3 leading-relaxed">
                            {chunk.excerpt}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : fed?.existingMemoriesTitles && fed.existingMemoriesTitles.length > 0 ? (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-muted-foreground">
                        AI inspected these stored memories to decide create / update / delete:
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {fed.existingMemoriesTitles.map((t, idx) => (
                          <span
                            key={`mem-title-${idx}`}
                            className="rounded-full border border-purple-500/25 bg-card px-2 py-0.5 text-[10px] font-medium text-foreground"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      No learned Admin Memory chunks were retrieved for this call.
                    </p>
                  )}
                </section>

                {/* Store Knowledge RAG Chunks Fed */}
                <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <BookOpen size={14} /> Store Knowledge Fed (RAG)
                    </h4>
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                      {storeKnowledgeChunks.length} chunk(s) ·{" "}
                      {(breakdown?.storeKnowledgeTokens || 0).toLocaleString()} tok
                    </span>
                  </div>

                  {storeKnowledgeChunks.length > 0 ? (
                    <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                      {storeKnowledgeChunks.map((chunk, idx) => (
                        <div
                          key={`${chunk.documentId}-${idx}`}
                          className="rounded-lg border border-emerald-500/25 bg-card p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 text-[9px] font-bold uppercase text-emerald-700 dark:text-emerald-300 shrink-0">
                                {chunk.category}
                              </span>
                              <strong className="text-[11px] font-bold text-foreground truncate">
                                {chunk.title}
                              </strong>
                            </div>
                            <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                              {chunk.tokens} tok
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground line-clamp-3 leading-relaxed">
                            {chunk.excerpt}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      No policy/product/FAQ RAG chunks were fed in this request.
                    </p>
                  )}
                </section>
              </div>

              {/* 5. Live Orders, Customer Query & Inputs Fed */}
              {(fed?.customerQueryExcerpt ||
                fed?.declineReason ||
                fed?.draftInputExcerpt ||
                fed?.instruction ||
                (fed?.orders && fed.orders.length > 0)) && (
                <section className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                    <Database size={14} className="text-primary" />
                    Customer Input &amp; Live Order Data Fed
                  </h4>

                  {fed.orders && fed.orders.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {fed.orders.map((ord, idx) => (
                        <span
                          key={`${ord.orderCode}-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-card px-2.5 py-1 font-mono text-[10px] text-foreground"
                        >
                          <Package size={11} className="text-amber-600" />
                          <strong>{ord.orderCode}</strong>
                          <span className="text-muted-foreground">{ord.status}</span>
                          {ord.awb ? <span>AWB: {ord.awb}</span> : null}
                          {ord.verified === false ? (
                            <span className="text-destructive font-sans font-bold">Unverified</span>
                          ) : null}
                        </span>
                      ))}
                    </div>
                  )}

                  {fed.customerQueryExcerpt && (
                    <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                        <MessageSquare size={10} /> Customer Query Fed
                      </span>
                      <p className="text-[11px] text-foreground whitespace-pre-line">
                        {fed.customerQueryExcerpt}
                      </p>
                    </div>
                  )}

                  {fed.declineReason && (
                    <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Decline Reason Fed
                      </span>
                      <p className="text-[11px] text-foreground">{fed.declineReason}</p>
                    </div>
                  )}

                  {fed.draftInputExcerpt && (
                    <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Human Input / Draft Fed
                      </span>
                      <p className="text-[11px] text-foreground whitespace-pre-line">
                        {fed.draftInputExcerpt}
                      </p>
                    </div>
                  )}

                  {fed.instruction && (
                    <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Instruction Fed
                      </span>
                      <p className="text-[11px] text-foreground">{fed.instruction}</p>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
