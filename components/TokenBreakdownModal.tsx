"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  Cpu,
  Database,
  FileStack,
  Layers,
  MessageSquare,
  Package,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import {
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
    label: "System Prompt & Persona Rules",
    barClass: "bg-indigo-500",
    dotClass: "bg-indigo-500",
  },
  {
    key: "adminMemoryTokens" as const,
    label: "Admin AI Memory (RAG)",
    barClass: "bg-purple-500",
    dotClass: "bg-purple-500",
  },
  {
    key: "storeKnowledgeTokens" as const,
    label: "Store Knowledge / Catalog (RAG)",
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
    label: "Conversation History / Compaction",
    barClass: "bg-sky-500",
    dotClass: "bg-sky-500",
  },
  {
    key: "latestMessageTokens" as const,
    label: "Latest Message / Instruction",
    barClass: "bg-rose-500",
    dotClass: "bg-rose-500",
  },
  {
    key: "existingMemoriesTokens" as const,
    label: "Existing Memory Catalog",
    barClass: "bg-fuchsia-500",
    dotClass: "bg-fuchsia-500",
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

function formatScore(val?: number, digits = 3) {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  return val.toFixed(digits);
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
  const [callFilter, setCallFilter] = useState<"all" | "llm" | "embedding">("all");
  const [selectedId, setSelectedId] = useState<string>(
    initialLogId || logs[0]?.id || "",
  );

  const llmLogs = logs.filter((l) => l.operationType !== "embedding");
  const embeddingLogs = logs.filter((l) => l.operationType === "embedding");
  const filteredLogs =
    callFilter === "llm"
      ? llmLogs
      : callFilter === "embedding"
        ? embeddingLogs
        : logs;

  const activeLog =
    filteredLogs.find((l) => l.id === selectedId) ||
    logs.find((l) => l.id === selectedId) ||
    filteredLogs[0] ||
    logs[0] ||
    null;

  const details: AiTokenTraceDetails = activeLog?.details || {};
  const ragPipeline = details.ragPipeline;
  const breakdown = details.contextBreakdown;
  const fed = details.fedContext;
  const thinking = details.thinking;

  const totalChatTokens = logs.reduce((s, l) => s + (l.totalTokens || 0), 0);
  const totalChatCost = logs.reduce((s, l) => s + (l.estimatedCostUsd || 0), 0);

  const breakdownSum = breakdown
    ? Math.max(
        1,
        CONTEXT_SEGMENTS.reduce((sum, seg) => sum + Number(breakdown[seg.key] || 0), 0),
      )
    : 0;

  const ragChunks = fed?.ragChunks || [];
  const adminMemoryChunks = ragChunks.filter((c) => c.category === "admin_memory");
  const storeKnowledgeChunks = ragChunks.filter((c) => c.category !== "admin_memory");

  const pinned = fed?.pinnedFacts || {};
  const pinnedOrderCodes = pinned.orderCodes || [];
  const pinnedPhones = pinned.phones || [];
  const pinnedAwbs = pinned.awbNumbers || [];
  const pinnedSizes = pinned.mentionedSizes || [];
  const hasPinnedFacts =
    pinnedOrderCodes.length > 0 ||
    pinnedPhones.length > 0 ||
    pinnedAwbs.length > 0 ||
    pinnedSizes.length > 0;

  const rawDecision = String(thinking?.decision || details.decision || "");
  const rawConfidence =
    typeof thinking?.confidence === "number"
      ? thinking.confidence
      : typeof details.confidence === "number"
        ? details.confidence
        : null;

  const activeTotalTok = Math.max(1, activeLog?.totalTokens || 1);
  const inputSharePct = activeLog
    ? Math.min(98, Math.max(2, Math.round((activeLog.inputTokens / activeTotalTok) * 100)))
    : 0;
  const outputSharePct = 100 - inputSharePct;

  const hasStage2StoreOrCompaction = Boolean(
    (fed?.orders && fed.orders.length > 0) ||
      ragPipeline?.customer360 ||
      ragPipeline?.phoneMismatchDetected ||
      breakdown?.wasCompacted ||
      typeof breakdown?.rawThreadTokens === "number" ||
      typeof breakdown?.recentMessagesCount === "number" ||
      ragPipeline?.summaryExcerpt,
  );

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
        className="relative z-10 w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl border border-border bg-card shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 border-b border-border px-5 py-3.5 bg-muted/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex size-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
              <BrainCircuit size={17} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground truncate">{title}</h3>
              <p className="text-[11px] text-muted-foreground">
                Full RAG Pipeline Trace · Context Fed, Retrieval Scores, Reasoning Process &amp; Token Consumption
                {logs.length > 1
                  ? ` · ${logs.length} AI calls (${llmLogs.length} LLM, ${embeddingLogs.length} embedding) · ${formatTokensCompact(totalChatTokens)} tok · ${formatCostUsd(totalChatCost)} (${formatCostInr(totalChatCost)})`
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

        {/* Multi-request AI Call Selector Bar (shows ALL pipeline calls with optional filter) */}
        {logs.length > 1 && (
          <div className="shrink-0 border-b border-border bg-background/60 px-4 py-2 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto max-w-full py-0.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0 mr-1">
                  Pipeline Calls:
                </span>
                {filteredLogs.map((l, idx) => {
                  const active = l.id === activeLog?.id;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setSelectedId(l.id)}
                      title={`${l.operationType} · ${l.model} · ${formatWhen(l.createdAt)}`}
                      className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                        active
                          ? "border-primary bg-primary text-primary-foreground shadow-xs"
                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span className="font-mono text-[10px] opacity-70">#{idx + 1}</span>
                      <span className="font-mono">{l.operationType}</span>
                      <span className="font-mono text-[10px] opacity-85">
                        {formatTokensCompact(l.totalTokens)} tok
                      </span>
                    </button>
                  );
                })}
              </div>

              {embeddingLogs.length > 0 && llmLogs.length > 0 && (
                <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-[10px] font-semibold shrink-0">
                  {(
                    [
                      ["all", `All (${logs.length})`],
                      ["llm", `LLM (${llmLogs.length})`],
                      ["embedding", `Embedding (${embeddingLogs.length})`],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setCallFilter(val);
                        const nextList =
                          val === "llm" ? llmLogs : val === "embedding" ? embeddingLogs : logs;
                        if (nextList.length && !nextList.some((x) => x.id === selectedId)) {
                          setSelectedId(nextList[0].id);
                        }
                      }}
                      className={`rounded-md px-2 py-0.5 transition cursor-pointer ${
                        callFilter === val
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {loading ? (
            <div className="py-12 text-center text-muted-foreground">
              Loading full RAG pipeline trace &amp; token consumption breakdown…
            </div>
          ) : !activeLog ? (
            <div className="py-12 text-center text-muted-foreground">
              No AI token consumption records found yet.
            </div>
          ) : (
            <>
              {/* Top Token & Model Accounting KPI Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Input Tokens Fed
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-foreground">
                    {activeLog.inputTokens.toLocaleString()}
                  </p>
                  <span className="text-[10px] font-mono text-muted-foreground block">
                    {typeof details.cacheReadTokens === "number" && details.cacheReadTokens > 0
                      ? `cache_read: ${details.cacheReadTokens.toLocaleString()}${
                          typeof details.uncachedInputTokens === "number"
                            ? ` · uncached: ${details.uncachedInputTokens.toLocaleString()}`
                            : ""
                        }`
                      : typeof details.cacheWriteTokens === "number" && details.cacheWriteTokens > 0
                        ? `cache_write: ${details.cacheWriteTokens.toLocaleString()}`
                        : details.isEstimated
                          ? "Estimated prompt tokens"
                          : "Provider-exact prompt count"}
                  </span>
                </div>

                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Output Tokens Generated
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-foreground">
                    {activeLog.outputTokens.toLocaleString()}
                  </p>
                  <span className="text-[10px] font-mono text-muted-foreground block">
                    op: {activeLog.operationType}
                  </span>
                </div>

                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Total Tokens Consumed
                  </span>
                  <p className="mt-0.5 text-lg font-bold font-mono text-primary">
                    {activeLog.totalTokens.toLocaleString()}
                  </p>
                  <span
                    className="text-[10px] font-mono text-muted-foreground block truncate"
                    title={`${activeLog.provider} / ${activeLog.model}`}
                  >
                    {activeLog.provider} · {activeLog.model}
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

              {/* Connected End-to-End RAG Pipeline Flow */}
              <div className="relative space-y-4 before:hidden sm:before:block before:absolute before:left-[15px] before:top-6 before:bottom-6 before:w-0.5 before:bg-border/80">
                {/* STAGE 1: QUERY INTAKE, ENTITY EXTRACTION & HYBRID RAG RETRIEVAL */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-primary bg-card text-xs font-bold font-mono text-primary shadow-xs">
                    1
                  </span>
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                        <Search size={14} className="text-primary" />
                        <span>Stage 1 · Query Input, Entity Extraction &amp; Hybrid RAG Retrieval</span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        {ragPipeline?.embeddingModel && (
                          <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-foreground">
                            embed: {ragPipeline.embeddingModel}
                            {typeof ragPipeline.embeddingTokens === "number"
                              ? ` (${ragPipeline.embeddingTokens} tok)`
                              : ""}
                          </span>
                        )}
                        {typeof ragPipeline?.topRrfScore === "number" && (
                          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                            top RRF: {formatScore(ragPipeline.topRrfScore, 4)}
                          </span>
                        )}
                        {typeof ragPipeline?.topVectorSimilarity === "number" && (
                          <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-indigo-700 dark:text-indigo-300">
                            top Vec: {formatScore(ragPipeline.topVectorSimilarity, 3)}
                          </span>
                        )}
                        {typeof ragPipeline?.topLexicalScore === "number" && (
                          <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-sky-700 dark:text-sky-300">
                            top Lex: {formatScore(ragPipeline.topLexicalScore, 3)}
                          </span>
                        )}
                        {typeof ragPipeline?.hasStrongKnowledgeMatch === "boolean" && (
                          <span
                            className={`rounded-full border px-2 py-0.5 font-semibold ${
                              ragPipeline.hasStrongKnowledgeMatch
                                ? "border-success/35 bg-success/10 text-success"
                                : "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            }`}
                          >
                            strong_kb_match: {String(ragPipeline.hasStrongKnowledgeMatch)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Raw Query / Human Inputs Fed */}
                    {(fed?.customerQueryExcerpt ||
                      ragPipeline?.retrievalQuery ||
                      details.query ||
                      fed?.declineReason ||
                      fed?.draftInputExcerpt ||
                      fed?.instruction ||
                      details.instruction) && (
                      <div className="space-y-2">
                        {(fed?.customerQueryExcerpt || ragPipeline?.retrievalQuery || details.query) && (
                          <div className="rounded-lg border border-border bg-muted/20 p-2.5 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                              <MessageSquare size={10} /> Customer Query / Retrieval Query Fed
                            </span>
                            <p className="text-[11px] text-foreground whitespace-pre-line leading-relaxed">
                              {fed?.customerQueryExcerpt || ragPipeline?.retrievalQuery || details.query}
                            </p>
                          </div>
                        )}

                        {fed?.declineReason && (
                          <div className="rounded-lg border border-border bg-muted/20 p-2.5 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                              Decline Reason Fed
                            </span>
                            <p className="text-[11px] text-foreground">{fed.declineReason}</p>
                          </div>
                        )}

                        {fed?.draftInputExcerpt && (
                          <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-primary">
                              Agent Instruction / Draft Input Fed
                            </span>
                            <p className="text-[11px] text-foreground whitespace-pre-line leading-relaxed">
                              {fed.draftInputExcerpt}
                            </p>
                          </div>
                        )}

                        {(fed?.instruction || details.instruction) && (
                          <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-primary">
                              Admin / Memory Instruction Fed
                            </span>
                            <p className="text-[11px] text-foreground whitespace-pre-line">
                              {fed?.instruction || details.instruction}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Extracted Hints & Pinned Facts Ledger */}
                    {(hasPinnedFacts ||
                      (ragPipeline?.extractedHints?.orderCodes?.length || 0) > 0 ||
                      (ragPipeline?.extractedHints?.phones?.length || 0) > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/80 bg-muted/15 px-3 py-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
                          Extracted Hints &amp; Pinned Entities:
                        </span>
                        {Array.from(
                          new Set([
                            ...pinnedOrderCodes,
                            ...(ragPipeline?.extractedHints?.orderCodes || []),
                          ]),
                        ).map((code) => (
                          <span
                            key={`ord-${code}`}
                            className="rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary"
                          >
                            order: #{code}
                          </span>
                        ))}
                        {Array.from(
                          new Set([
                            ...pinnedPhones,
                            ...(ragPipeline?.extractedHints?.phones || []),
                          ]),
                        ).map((ph) => (
                          <span
                            key={`ph-${ph}`}
                            className="rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[10px] text-foreground"
                          >
                            phone: {ph}
                          </span>
                        ))}
                        {pinnedAwbs.map((awb) => (
                          <span
                            key={`awb-${awb}`}
                            className="rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[10px] text-foreground"
                          >
                            awb: {awb}
                          </span>
                        ))}
                        {pinnedSizes.map((sz) => (
                          <span
                            key={`sz-${sz}`}
                            className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                          >
                            size: {sz}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Always-Visible Hybrid RAG Chunks: Admin AI Memory + Store Knowledge */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
                      {/* Admin AI Memory Chunks */}
                      <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h5 className="text-[11px] font-bold uppercase tracking-wider text-purple-800 dark:text-purple-300 flex items-center gap-1.5">
                            <BrainCircuit size={13} />
                            Admin AI Memory Fed (RAG · admin_memory)
                          </h5>
                          <span className="font-mono text-[10px] text-purple-700 dark:text-purple-300">
                            {adminMemoryChunks.length} chunk{adminMemoryChunks.length === 1 ? "" : "s"}
                            {breakdown?.adminMemoryTokens
                              ? ` · ${breakdown.adminMemoryTokens.toLocaleString()} tok`
                              : ""}
                          </span>
                        </div>

                        {adminMemoryChunks.length > 0 ? (
                          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                            {adminMemoryChunks.map((chunk, i) => (
                              <div
                                key={`${chunk.documentId}-${i}`}
                                className="rounded-lg border border-purple-500/25 bg-card p-2.5 space-y-1.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <strong className="text-[11px] font-bold text-foreground block truncate">
                                      {chunk.title}
                                    </strong>
                                    {chunk.heading && chunk.heading !== chunk.title && (
                                      <span className="text-[10px] text-muted-foreground block truncate">
                                        Heading: {chunk.heading}
                                      </span>
                                    )}
                                  </div>
                                  <span className="font-mono text-[10px] font-semibold text-purple-700 dark:text-purple-300 shrink-0">
                                    {chunk.tokens} tok
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] text-muted-foreground">
                                  <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-purple-800 dark:text-purple-300">
                                    RRF: {formatScore(chunk.rrfScore, 4)}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    Vec: {formatScore(chunk.vectorSimilarity, 3)}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    Lex: {formatScore(chunk.lexicalScore, 3)}
                                  </span>
                                  {chunk.documentId && (
                                    <span className="truncate max-w-[140px] opacity-75">
                                      id: {chunk.documentId}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-foreground/90 whitespace-pre-line leading-relaxed">
                                  {chunk.excerpt}
                                </p>
                              </div>
                            ))}
                          </div>
                        ) : fed?.existingMemoriesTitles && fed.existingMemoriesTitles.length > 0 ? (
                          <div className="space-y-1.5">
                            <p className="text-[10px] text-muted-foreground">
                              Existing AI Memory entries loaded into prompt context ({fed.existingMemoriesCount || fed.existingMemoriesTitles.length}):
                            </p>
                            <div className="flex flex-wrap gap-1 max-h-40 overflow-y-auto">
                              {fed.existingMemoriesTitles.map((memTitle, i) => (
                                <span
                                  key={`mem-title-${i}`}
                                  className="rounded-full border border-purple-500/30 bg-card px-2 py-0.5 text-[10px] text-foreground"
                                >
                                  {memTitle}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <p className="text-[11px] text-muted-foreground">
                            0 <code className="font-mono">admin_memory</code> chunks retrieved for this call.
                          </p>
                        )}
                      </div>

                      {/* Store Knowledge / Policy / Catalog RAG Chunks */}
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h5 className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                            <BookOpen size={13} />
                            Store Knowledge Fed (RAG · KB / Policy / Catalog)
                          </h5>
                          <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                            {storeKnowledgeChunks.length} chunk{storeKnowledgeChunks.length === 1 ? "" : "s"}
                            {breakdown?.storeKnowledgeTokens
                              ? ` · ${breakdown.storeKnowledgeTokens.toLocaleString()} tok`
                              : ""}
                          </span>
                        </div>

                        {storeKnowledgeChunks.length > 0 ? (
                          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                            {storeKnowledgeChunks.map((chunk, i) => (
                              <div
                                key={`${chunk.documentId}-${i}`}
                                className="rounded-lg border border-emerald-500/25 bg-card p-2.5 space-y-1.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold uppercase text-emerald-800 dark:text-emerald-300 shrink-0">
                                        {chunk.category}
                                      </span>
                                      <strong className="text-[11px] font-bold text-foreground truncate">
                                        {chunk.title}
                                      </strong>
                                    </div>
                                    {chunk.heading && chunk.heading !== chunk.title && (
                                      <span className="text-[10px] text-muted-foreground block truncate mt-0.5">
                                        Heading: {chunk.heading}
                                      </span>
                                    )}
                                  </div>
                                  <span className="font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                                    {chunk.tokens} tok
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] text-muted-foreground">
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-800 dark:text-emerald-300">
                                    RRF: {formatScore(chunk.rrfScore, 4)}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    Vec: {formatScore(chunk.vectorSimilarity, 3)}
                                  </span>
                                  <span className="rounded bg-muted px-1.5 py-0.5">
                                    Lex: {formatScore(chunk.lexicalScore, 3)}
                                  </span>
                                  {chunk.documentId && (
                                    <span className="truncate max-w-[140px] opacity-75">
                                      id: {chunk.documentId}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-foreground/90 whitespace-pre-line leading-relaxed">
                                  {chunk.excerpt}
                                </p>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[11px] text-muted-foreground">
                            0 store policy/product/FAQ RAG chunks fed in this request.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* STAGE 2: LIVE STORE CONTEXT (ORDERS & CUSTOMER 360) & CONVERSATION COMPACTION */}
                {hasStage2StoreOrCompaction && (
                  <section className="relative sm:pl-10">
                    <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-amber-500 bg-card text-xs font-bold font-mono text-amber-600 dark:text-amber-400 shadow-xs">
                      2
                    </span>
                    <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                          <Database size={14} className="text-amber-600 dark:text-amber-400" />
                          <span>
                            Stage 2 · Live Store Context (Orders &amp; Customer 360) &amp; Conversation Compaction
                          </span>
                        </h4>
                        {breakdown?.wasCompacted && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                            <FileStack size={10} /> Compacted:{" "}
                            {(breakdown.rawThreadTokens || 0).toLocaleString()} raw →{" "}
                            {(breakdown.threadHistoryTokens || 0).toLocaleString()} fed tok
                          </span>
                        )}
                      </div>

                      {ragPipeline?.phoneMismatchDetected && (
                        <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-[11px] text-destructive flex items-center gap-2">
                          <AlertTriangle size={13} className="shrink-0" />
                          <span>
                            <strong>Phone Ownership Mismatch Detected:</strong>{" "}
                            {ragPipeline.phoneMismatchReason ||
                              "Order phone does not match verified customer identity."}
                          </span>
                        </div>
                      )}

                      {fed?.orders && fed.orders.length > 0 && (
                        <div className="space-y-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Live Orders Injected ({fed.orders.length})
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {fed.orders.map((ord, idx) => (
                              <span
                                key={`${ord.orderCode}-${idx}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-2.5 py-1 font-mono text-[10px] text-foreground"
                              >
                                <Package size={11} className="text-amber-600" />
                                <strong>{ord.orderCode}</strong>
                                <span className="text-muted-foreground">{ord.status}</span>
                                {typeof ord.total === "number" && ord.total > 0 && (
                                  <span>₹{ord.total.toLocaleString("en-IN")}</span>
                                )}
                                {ord.awb ? <span>AWB: {ord.awb}</span> : null}
                                {ord.verified === false ? (
                                  <span className="rounded bg-destructive/15 px-1 text-destructive font-sans font-bold">
                                    Unverified
                                  </span>
                                ) : ord.verified === true ? (
                                  <span className="rounded bg-success/15 px-1 text-success font-sans font-semibold">
                                    Verified
                                  </span>
                                ) : null}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {ragPipeline?.customer360 && (
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                          <span className="text-muted-foreground font-sans font-bold uppercase tracking-wider mr-1">
                            Customer 360:
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            orders: {ragPipeline.customer360.totalOrders}
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            ltv: ₹{ragPipeline.customer360.totalSpend.toLocaleString("en-IN")}
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            delivered: {ragPipeline.customer360.deliveredOrders}
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            rto: {ragPipeline.customer360.rtoOrders}
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            cod/prepaid: {ragPipeline.customer360.codOrders}/{ragPipeline.customer360.prepaidOrders}
                          </span>
                          <span className="rounded border border-border bg-muted/30 px-2 py-0.5">
                            past_tickets: {ragPipeline.customer360.pastTicketsCount}
                          </span>
                          {ragPipeline.hasVipOrder && (
                            <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-bold text-amber-800 dark:text-amber-300">
                              VIP (₹{(ragPipeline.highestOrderTotal || 0).toLocaleString("en-IN")})
                            </span>
                          )}
                        </div>
                      )}

                      {(typeof breakdown?.rawThreadTokens === "number" ||
                        typeof breakdown?.recentMessagesCount === "number" ||
                        ragPipeline?.summaryExcerpt) && (
                        <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
                            <span className="font-sans font-bold uppercase tracking-wider text-foreground">
                              Thread History &amp; Compaction:
                            </span>
                            {typeof ragPipeline?.totalMessagesInThread === "number" && (
                              <span>total_msgs: {ragPipeline.totalMessagesInThread}</span>
                            )}
                            {typeof breakdown?.recentMessagesCount === "number" && (
                              <span>verbatim_tail: {breakdown.recentMessagesCount} msgs</span>
                            )}
                            {typeof breakdown?.rawThreadTokens === "number" && (
                              <span>raw_thread: {breakdown.rawThreadTokens.toLocaleString()} tok</span>
                            )}
                            {typeof breakdown?.threadHistoryTokens === "number" && (
                              <span>fed_thread: {breakdown.threadHistoryTokens.toLocaleString()} tok</span>
                            )}
                            {typeof breakdown?.summaryTokens === "number" && breakdown.summaryTokens > 0 && (
                              <span>summary: {breakdown.summaryTokens.toLocaleString()} tok</span>
                            )}
                            {typeof ragPipeline?.compactionThreshold === "number" && (
                              <span>threshold: {ragPipeline.compactionThreshold.toLocaleString()} tok</span>
                            )}
                          </div>
                          {ragPipeline?.summaryExcerpt && (
                            <p className="text-[11px] text-foreground/90 whitespace-pre-line leading-relaxed border-t border-border/60 pt-1.5">
                              {ragPipeline.summaryExcerpt}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {/* STAGE 3: PROMPT CONTEXT ASSEMBLY & TOKEN ALLOCATION */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-indigo-500 bg-card text-xs font-bold font-mono text-indigo-600 dark:text-indigo-400 shadow-xs">
                    {hasStage2StoreOrCompaction ? 3 : 2}
                  </span>
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                        <Layers size={14} className="text-indigo-500" />
                        <span>
                          Stage {hasStage2StoreOrCompaction ? 3 : 2} · Prompt Context Assembly &amp; Token Allocation
                        </span>
                      </h4>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        prompt: {activeLog.inputTokens.toLocaleString()} tok · completion:{" "}
                        {activeLog.outputTokens.toLocaleString()} tok
                      </span>
                    </div>

                    {breakdown ? (
                      <>
                        {/* Stacked Context Segment Bar */}
                        <div className="h-3 w-full rounded-full bg-muted overflow-hidden flex">
                          {CONTEXT_SEGMENTS.map((seg) => {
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

                        {/* Detailed Segment Allocation Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {CONTEXT_SEGMENTS.filter(
                            (seg) =>
                              seg.key !== "existingMemoriesTokens" ||
                              Number(breakdown[seg.key] || 0) > 0,
                          ).map((seg) => {
                            const val = Number(breakdown[seg.key] || 0);
                            const pct = breakdownSum > 0 ? Math.round((val / breakdownSum) * 100) : 0;
                            const sub =
                              seg.key === "adminMemoryTokens" &&
                              typeof breakdown.adminMemoryChunksCount === "number"
                                ? `${breakdown.adminMemoryChunksCount} chunk(s)`
                                : seg.key === "storeKnowledgeTokens" &&
                                    typeof breakdown.storeKnowledgeChunksCount === "number"
                                  ? `${breakdown.storeKnowledgeChunksCount} chunk(s)`
                                  : seg.key === "ordersContextTokens" &&
                                      typeof breakdown.ordersCount === "number"
                                    ? `${breakdown.ordersCount} order(s)`
                                    : seg.key === "threadHistoryTokens" &&
                                        typeof breakdown.recentMessagesCount === "number"
                                      ? `${breakdown.recentMessagesCount} recent msg(s)`
                                      : null;
                            return (
                              <div
                                key={seg.key}
                                className="rounded-lg border border-border/80 bg-muted/20 px-2.5 py-2 space-y-0.5"
                              >
                                <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                                  <span className={`size-2 rounded-full shrink-0 ${seg.dotClass}`} />
                                  <span className="truncate font-medium text-foreground/90">
                                    {seg.label}
                                  </span>
                                </div>
                                <div className="flex items-baseline justify-between gap-2 font-mono">
                                  <strong className="text-xs text-foreground">
                                    {val.toLocaleString()} tok
                                  </strong>
                                  <span className="text-[10px] text-muted-foreground">
                                    {pct}%{sub ? ` · ${sub}` : ""}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        {activeLog.operationType === "embedding"
                          ? `Embedding vectorization call (${activeLog.model}) consumed ${activeLog.inputTokens.toLocaleString()} input tokens.`
                          : `Prompt consumed ${activeLog.inputTokens.toLocaleString()} input tokens (extended per-segment breakdown not stored on this legacy call).`}
                      </p>
                    )}

                    {/* Input vs Output Token Ratio Bar */}
                    <div className="pt-1 border-t border-border/60 space-y-1.5">
                      <div className="h-2 w-full rounded-full bg-muted overflow-hidden flex">
                        <div
                          className="bg-primary h-full"
                          style={{ width: `${inputSharePct}%` }}
                          title={`Input tokens: ${activeLog.inputTokens.toLocaleString()}`}
                        />
                        <div
                          className="bg-success h-full"
                          style={{ width: `${outputSharePct}%` }}
                          title={`Output tokens: ${activeLog.outputTokens.toLocaleString()}`}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                        <span>
                          Input: <strong className="text-foreground">{activeLog.inputTokens.toLocaleString()}</strong> ({inputSharePct}%) · Output:{" "}
                          <strong className="text-foreground">{activeLog.outputTokens.toLocaleString()}</strong> ({outputSharePct}%) · Total:{" "}
                          <strong className="text-primary">{activeLog.totalTokens.toLocaleString()} tok</strong>
                        </span>
                        {typeof details.cacheReadTokens === "number" && details.cacheReadTokens > 0 && (
                          <span className="text-success font-semibold">
                            Prompt Cache Hit: {details.cacheReadTokens.toLocaleString()} tok
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* STAGE 4: LLM REASONING, GUARDRAILS & DECISION CONCLUSION */}
                <section className="relative sm:pl-10">
                  <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-primary bg-card text-xs font-bold font-mono text-primary shadow-xs">
                    {hasStage2StoreOrCompaction ? 4 : 3}
                  </span>
                  <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                        <Cpu size={14} className="text-primary" />
                        <span>
                          Stage {hasStage2StoreOrCompaction ? 4 : 3} · LLM Reasoning, Guardrails &amp; Decision Conclusion
                        </span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        {rawDecision && (
                          <span className="rounded-full border border-primary/35 bg-primary/15 px-2 py-0.5 font-bold text-primary">
                            decision: {rawDecision}
                          </span>
                        )}
                        {rawConfidence !== null && (
                          <span className="rounded-full border border-border bg-card px-2 py-0.5 font-semibold text-foreground">
                            confidence: {rawConfidence.toFixed(2)} ({Math.round(rawConfidence * 100)}%)
                            {typeof ragPipeline?.confidenceThreshold === "number"
                              ? ` / thr ${ragPipeline.confidenceThreshold.toFixed(2)}`
                              : ""}
                          </span>
                        )}
                        {(thinking?.aiStatus || details.aiStatus) && (
                          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-muted-foreground">
                            ai_status: {thinking?.aiStatus || details.aiStatus}
                          </span>
                        )}
                        {ragPipeline?.operatingMode && (
                          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-muted-foreground">
                            mode: {ragPipeline.operatingMode}
                          </span>
                        )}
                        {thinking?.suggestedPriority && (
                          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-muted-foreground">
                            priority: {thinking.suggestedPriority}
                          </span>
                        )}
                        {typeof thinking?.shouldResolveTicket === "boolean" && (
                          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-muted-foreground">
                            should_resolve: {String(thinking.shouldResolveTicket)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Safety Validator & Mandatory Escalation Guardrails */}
                    {(thinking?.safetyCheck || thinking?.mandatoryEscalation?.triggered) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {thinking?.safetyCheck && (
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                              thinking.safetyCheck.safe
                                ? "border-success/35 bg-success/10 text-success"
                                : "border-destructive/35 bg-destructive/10 text-destructive"
                            }`}
                          >
                            <ShieldCheck size={12} />
                            {thinking.safetyCheck.safe
                              ? "Output Safety Validator: PASSED"
                              : `Output Safety Validator BLOCKED: ${thinking.safetyCheck.reason || "safety violation"}`}
                          </span>
                        )}
                        {thinking?.mandatoryEscalation?.triggered && (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/35 bg-destructive/10 px-2.5 py-1 text-[11px] font-semibold text-destructive">
                            <AlertTriangle size={12} />
                            Mandatory Escalation Triggered ({thinking.mandatoryEscalation.category || "policy"}):{" "}
                            {thinking.mandatoryEscalation.reason || "Requires human intervention"}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Verbatim LLM Reasoning Trace */}
                    <div className="rounded-lg border border-border bg-card p-3 space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Reasoning Trace
                      </span>
                      <p className="text-xs text-foreground leading-relaxed whitespace-pre-line">
                        {thinking?.reasoning ||
                          details.skipReason ||
                          (details.learnedToMemory
                            ? "Generalized rule extracted and indexed into Store RAG Memory (admin_memory)."
                            : activeLog.operationType === "embedding"
                              ? `Generated semantic vector embedding with ${activeLog.model} for hybrid RRF retrieval.`
                              : "No extended reasoning trace recorded for this legacy request.")}
                      </p>
                    </div>

                    {thinking?.grammarFixesSummary && (
                      <p className="text-[11px] text-success flex items-center gap-1.5">
                        <Sparkles size={12} className="shrink-0" />
                        <span>
                          <strong>Paraphrase / Crafting Delta:</strong> {thinking.grammarFixesSummary}
                        </span>
                      </p>
                    )}

                    {thinking?.noResponseDomainFlagged && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                        <strong>No-Response Domain Flagged:</strong>{" "}
                        <code className="font-mono">{thinking.noResponseDomainFlagged}</code>
                        {thinking.noResponseDomainReason ? ` — ${thinking.noResponseDomainReason}` : ""}
                      </div>
                    )}

                    {/* AI Memory Operations Executed */}
                    {thinking?.memoryOperations && thinking.memoryOperations.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300 flex items-center gap-1">
                          <BrainCircuit size={12} /> AI Memory Mutations Executed
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {thinking.memoryOperations.map((op, i) => (
                            <span
                              key={`${op.op}-${i}`}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                                op.op === "create"
                                  ? "border-success/35 bg-success/10 text-success"
                                  : op.op === "update"
                                    ? "border-purple-500/35 bg-purple-500/10 text-purple-700 dark:text-purple-300"
                                    : op.op === "delete"
                                      ? "border-destructive/35 bg-destructive/10 text-destructive"
                                      : "border-border bg-muted text-muted-foreground"
                              }`}
                            >
                              <strong className="font-mono uppercase">{op.op}:</strong>
                              <span>{op.summary}</span>
                              {op.documentId && (
                                <span className="font-mono text-[10px] opacity-75">
                                  ({op.documentId})
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Cited Knowledge Docs & Suggested Tags */}
                    {((thinking?.citedDocumentTitles?.length || 0) > 0 ||
                      (thinking?.suggestedTags?.length || 0) > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        {thinking?.citedDocumentTitles?.map((docTitle, i) => (
                          <span
                            key={`cite-${i}`}
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300"
                          >
                            <CheckCircle2 size={10} /> Cited Doc: {docTitle}
                          </span>
                        ))}
                        {thinking?.suggestedTags?.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 font-mono text-muted-foreground"
                          >
                            <Tag size={9} /> {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                {/* STAGE 5: PIPELINE OUTPUT PRODUCED */}
                {(thinking?.customerReplyPreview ||
                  thinking?.questionForAdmin ||
                  thinking?.assistantReply) && (
                  <section className="relative sm:pl-10">
                    <span className="hidden sm:flex absolute left-0 top-3 size-8 items-center justify-center rounded-full border-2 border-success bg-card text-xs font-bold font-mono text-success shadow-xs">
                      {hasStage2StoreOrCompaction ? 5 : 4}
                    </span>
                    <div className="rounded-xl border border-success/30 bg-success/5 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                          <Send size={13} className="text-success" />
                          <span>
                            Stage {hasStage2StoreOrCompaction ? 5 : 4} · Pipeline Output Produced
                          </span>
                        </h4>
                        <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                          {activeLog.outputTokens.toLocaleString()} output tok
                        </span>
                      </div>

                      {thinking?.customerReplyPreview && (
                        <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-success">
                            Generated Customer Reply Draft
                          </span>
                          <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                            {thinking.customerReplyPreview}
                          </p>
                        </div>
                      )}

                      {thinking?.questionForAdmin && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                            Question Escalated to Admin
                          </span>
                          <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                            {thinking.questionForAdmin}
                          </p>
                        </div>
                      )}

                      {thinking?.assistantReply && (
                        <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-3 space-y-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-purple-800 dark:text-purple-300">
                            Memory Agent Output
                          </span>
                          <p className="text-xs text-foreground whitespace-pre-line leading-relaxed">
                            {thinking.assistantReply}
                          </p>
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
