"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Copy,
  Lock,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";

export default function DeclineReplyModal({
  ticket,
  isAdmin = false,
  busy,
  onClose,
  onSubmit,
}: {
  ticket: {
    id: string;
    ticketNumber: number;
    channel?: string;
    customerLabel: string;
    customerQuery: string;
    proposedReply: string;
    version?: number;
  } | null;
  isAdmin?: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    ticketId: string;
    version?: number;
    customerQuery: string;
    proposedReply: string;
    declineReason: string;
    correctedReply: string;
    saveToMemory: boolean;
  }) => Promise<void>;
}) {
  const [declineReason, setDeclineReason] = useState("");
  const [instructionText, setInstructionText] = useState("");
  const [craftedReply, setCraftedReply] = useState("");
  const [paraphraseBusy, setParaphraseBusy] = useState(false);
  const [paraphraseSummary, setParaphraseSummary] = useState("");
  const [paraphraseError, setParaphraseError] = useState("");
  const [saveToMemory, setSaveToMemory] = useState<boolean>(isAdmin);

  if (!ticket) return null;

  const isCrafted = Boolean(craftedReply.trim());
  const canInteract = !busy && !paraphraseBusy;
  const hasRequiredFields = Boolean(declineReason.trim() && craftedReply.trim());

  async function handleParaphrase() {
    if (!ticket || !instructionText.trim() || !canInteract) return;
    setParaphraseBusy(true);
    setParaphraseError("");
    try {
      const rawText = instructionText.trim();
      const res = await readJson<{
        ok: boolean;
        paraphrasedReply: string;
        grammarFixesSummary?: string;
        blockedByMonitor?: boolean;
        notice?: string;
        securityAlert?: {
          summary: string;
          reasoning: string;
          flags: Array<{ label: string }>;
        };
      }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "ai_paraphrase_reply",
            ticketId: ticket.id,
            customerName: ticket.customerLabel,
            channel: ticket.channel || "email",
            customerQuery: ticket.customerQuery,
            proposedReply: ticket.proposedReply,
            declineReason: declineReason.trim(),
            draftResponse: rawText,
          }),
        }),
      );
      if (res.blockedByMonitor) {
        setCraftedReply("");
        setParaphraseSummary("");
        setParaphraseError(
          res.notice ||
            `Flagged by Security Monitor (${res.securityAlert?.summary || "Suspicious activity"}) — NOT sent and moved to Admin Approval.`,
        );
        return;
      }
      setCraftedReply(res.paraphrasedReply || rawText);
      setParaphraseSummary(
        res.grammarFixesSummary || "Crafted by Satmi AI with polished grammar and tone.",
      );
    } catch (err) {
      setParaphraseError(requestErrorMessage(err, "Could not craft response with AI"));
    } finally {
      setParaphraseBusy(false);
    }
  }

  async function handleSend() {
    if (!ticket || !declineReason.trim() || !craftedReply.trim() || !canInteract) return;
    await onSubmit({
      ticketId: ticket.id,
      version: ticket.version,
      customerQuery: ticket.customerQuery,
      proposedReply: ticket.proposedReply,
      declineReason: declineReason.trim(),
      correctedReply: craftedReply.trim(),
      saveToMemory: isAdmin ? saveToMemory : false,
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close decline modal"
        onClick={onClose}
        className="fixed inset-0 bg-black/55 backdrop-blur-[2px] cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-2xl rounded-2xl border border-border bg-card shadow-float overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-xl bg-destructive/15 text-destructive">
              <AlertTriangle size={16} />
            </span>
            <div>
              <h3 className="text-sm font-bold text-foreground">
                Decline Crafted Response · #{String(ticket.ticketNumber).padStart(4, "0")}
              </h3>
              <p className="text-[11px] text-muted-foreground">{ticket.customerLabel}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close decline modal"
            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!isCrafted) {
              await handleParaphrase();
            } else {
              await handleSend();
            }
          }}
          className="p-5 space-y-4 max-h-[78vh] overflow-y-auto text-xs"
        >
          {/* Customer Request + Declined AI Draft Reference */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Customer Request Received
              </span>
              <p className="text-xs text-foreground whitespace-pre-line leading-relaxed max-h-24 overflow-y-auto">
                {ticket.customerQuery}
              </p>
            </div>

            {ticket.proposedReply && (
              <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-destructive">
                    Declined AI Draft
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setInstructionText(ticket.proposedReply);
                      setCraftedReply("");
                      setParaphraseSummary("");
                    }}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                  >
                    <Copy size={10} /> Copy as instruction
                  </button>
                </div>
                <p className="text-xs text-muted-foreground whitespace-pre-line leading-relaxed max-h-24 overflow-y-auto">
                  {ticket.proposedReply}
                </p>
              </div>
            )}
          </div>

          {/* 1. Reason for Declining */}
          <label className="block space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-foreground">
              Reason for Declining *
            </span>
            <input
              type="text"
              required
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              placeholder="e.g. Incorrect exchange window — Satmi offers 14-day size exchanges, not 7 days"
              className="h-9 w-full rounded-xl border border-input bg-background px-3 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
            />
          </label>

          {/* 2. Tell AI What to Answer Instead -> Verify AI Crafted Reply */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="decline-replacement-response"
                className="text-[11px] font-bold uppercase tracking-wider text-foreground"
              >
                Tell Satmi AI What to Answer Instead *
              </label>
              {isCrafted && (
                <button
                  type="button"
                  disabled={!canInteract}
                  onClick={() => {
                    setCraftedReply("");
                    setParaphraseSummary("");
                  }}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <RotateCcw size={10} /> Clear AI preview
                </button>
              )}
            </div>

            <textarea
              id="decline-replacement-response"
              required
              rows={3}
              value={instructionText}
              onChange={(e) => {
                setInstructionText(e.target.value);
                if (craftedReply) {
                  setCraftedReply("");
                  setParaphraseSummary("");
                }
              }}
              placeholder="Tell Satmi AI what to say (e.g. 'we give free gift wrap on all festive boxes, no 50 rs charge') — AI will craft the customer reply for your approval..."
              className="w-full rounded-xl border border-input bg-background p-3 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 resize-y"
            />

            {isCrafted && (
              <div
                data-testid="decline-ai-verify-preview"
                className="rounded-xl border border-success/40 bg-success/5 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-success">
                    <CheckCircle2 size={11} /> AI Crafted Reply — Verify Before Approving
                  </span>
                </div>
                <div className="rounded-lg border border-border bg-card p-2.5 text-xs text-foreground whitespace-pre-wrap leading-relaxed max-h-36 overflow-y-auto">
                  {craftedReply}
                </div>
                {paraphraseSummary && (
                  <p className="text-[11px] text-success flex items-center gap-1.5">
                    <Sparkles size={11} className="shrink-0" />
                    <span>{paraphraseSummary}</span>
                  </p>
                )}
              </div>
            )}

            {paraphraseError && (
              <p className="text-[11px] text-destructive">{paraphraseError}</p>
            )}
          </div>

          {/* 3. Admin-Only Tick Box: Choose Whether Teaching Updates AI Memory */}
          {isAdmin ? (
            <div
              className={`rounded-xl border px-3.5 py-2.5 flex items-start gap-2.5 transition ${
                saveToMemory
                  ? "border-purple-500/40 bg-purple-500/10"
                  : "border-border bg-muted/25"
              }`}
            >
              <input
                id="decline-save-to-memory-checkbox"
                type="checkbox"
                checked={saveToMemory}
                onChange={(e) => setSaveToMemory(e.target.checked)}
                data-testid="decline-save-to-memory-checkbox"
                className="mt-0.5 size-4 rounded border-input accent-primary cursor-pointer shrink-0"
              />
              <div className="space-y-0.5 text-[11px]">
                <label
                  htmlFor="decline-save-to-memory-checkbox"
                  className="flex items-center gap-1.5 font-semibold text-foreground cursor-pointer select-none"
                >
                  <BrainCircuit size={13} className="text-purple-600 dark:text-purple-400 shrink-0" />
                  Send this teaching as an Update to AI Memory
                </label>
                <p className="text-muted-foreground leading-relaxed">
                  {saveToMemory ? (
                    <>
                      AI will inspect existing memories and <strong>update or add</strong> this
                      rule cleanly (order-specific details &amp; PII are automatically excluded).
                    </>
                  ) : (
                    <>
                      Unchecked — your response will be sent to the customer only without changing
                      AI Memory.
                    </>
                  )}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 flex items-center gap-2 text-[11px] text-muted-foreground">
              <Lock size={13} className="shrink-0 text-muted-foreground" />
              <span>
                Only <strong className="text-foreground">Administrators</strong> can update AI
                Memory. Your declined reason and response will be logged and sent to the customer.
              </span>
            </div>
          )}

          {/* 4. Footer: Craft with AI Morphs into Approve & AI Send Button on One Click (No Direct Human Send) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
            <div className="flex items-center gap-2">
              {isCrafted ? (
                <button
                  type="button"
                  disabled={!canInteract || !instructionText.trim()}
                  onClick={() => void handleParaphrase()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer disabled:opacity-40"
                >
                  <Sparkles size={11} /> Re-craft with AI
                </button>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  AI crafts &amp; sends only after your verification
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>

              {!isCrafted ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="decline-paraphrase-btn"
                  disabled={!canInteract || !instructionText.trim()}
                  onClick={() => void handleParaphrase()}
                >
                  <Sparkles size={13} className={paraphraseBusy ? "spin" : ""} />
                  {paraphraseBusy ? "Crafting with AI…" : "Craft with AI"}
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  data-testid="decline-send-btn"
                  disabled={!canInteract || !hasRequiredFields}
                  className="bg-success hover:bg-success/90 border-success text-white"
                >
                  <Send size={13} />
                  {busy
                    ? "Sending…"
                    : isAdmin && saveToMemory
                      ? "Approve, AI Send & Update Memory"
                      : "Approve & AI Send"}
                </Button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
