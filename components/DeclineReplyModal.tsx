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
  const [responseDraft, setResponseDraft] = useState("");
  const [originalBeforeParaphrase, setOriginalBeforeParaphrase] = useState<string | null>(null);
  const [isParaphrased, setIsParaphrased] = useState(false);
  const [paraphraseBusy, setParaphraseBusy] = useState(false);
  const [paraphraseSummary, setParaphraseSummary] = useState("");
  const [paraphraseError, setParaphraseError] = useState("");
  const [saveToMemory, setSaveToMemory] = useState<boolean>(isAdmin);

  if (!ticket) return null;

  const canInteract = !busy && !paraphraseBusy;
  const hasRequiredFields = Boolean(declineReason.trim() && responseDraft.trim());

  async function handleParaphrase() {
    if (!ticket || !responseDraft.trim() || !canInteract) return;
    setParaphraseBusy(true);
    setParaphraseError("");
    try {
      const rawText = responseDraft.trim();
      const res = await readJson<{
        ok: boolean;
        paraphrasedReply: string;
        grammarFixesSummary?: string;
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
      setOriginalBeforeParaphrase(rawText);
      setResponseDraft(res.paraphrasedReply || rawText);
      setParaphraseSummary(
        res.grammarFixesSummary || "Polished grammar, clarity, and Satmi tone.",
      );
      setIsParaphrased(true);
    } catch (err) {
      setParaphraseError(requestErrorMessage(err, "Could not paraphrase response"));
    } finally {
      setParaphraseBusy(false);
    }
  }

  async function handleSend() {
    if (!ticket || !declineReason.trim() || !responseDraft.trim() || !canInteract) return;
    await onSubmit({
      ticketId: ticket.id,
      version: ticket.version,
      customerQuery: ticket.customerQuery,
      proposedReply: ticket.proposedReply,
      declineReason: declineReason.trim(),
      correctedReply: responseDraft.trim(),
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
            if (!isParaphrased) {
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
                      setResponseDraft(ticket.proposedReply);
                      setIsParaphrased(false);
                      setParaphraseSummary("");
                    }}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                  >
                    <Copy size={10} /> Copy to edit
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

          {/* 2. Dialogue Box to Write Response Instead */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="decline-replacement-response"
                className="text-[11px] font-bold uppercase tracking-wider text-foreground"
              >
                Write Response to Send Instead *
              </label>
              {isParaphrased && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-[10px] font-semibold text-success">
                    <CheckCircle2 size={10} /> Polished by AI · Ready to Send
                  </span>
                  {originalBeforeParaphrase !== null && (
                    <button
                      type="button"
                      disabled={!canInteract}
                      onClick={() => {
                        setResponseDraft(originalBeforeParaphrase);
                        setOriginalBeforeParaphrase(null);
                        setIsParaphrased(false);
                        setParaphraseSummary("");
                      }}
                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <RotateCcw size={10} /> Undo
                    </button>
                  )}
                </div>
              )}
            </div>

            <textarea
              id="decline-replacement-response"
              required
              rows={5}
              value={responseDraft}
              onChange={(e) => {
                const next = e.target.value;
                setResponseDraft(next);
                if (!next.trim()) {
                  setIsParaphrased(false);
                  setParaphraseSummary("");
                }
              }}
              placeholder="Write your replacement response in plain words (e.g. 'we give free gift wrap on all festive boxes, no 50 rs charge') — then click 'Paraphrase with AI' to polish grammar & tone..."
              className={`w-full rounded-xl border bg-background p-3 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 resize-y ${
                isParaphrased ? "border-success/50" : "border-input"
              }`}
            />

            {paraphraseSummary && isParaphrased && (
              <p className="text-[11px] text-success flex items-center gap-1.5">
                <Sparkles size={11} className="shrink-0" />
                <span>{paraphraseSummary}</span>
              </p>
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

          {/* 4. Footer: Paraphrase Button Morphs into Send Button on One Click */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
            <div className="flex items-center gap-2">
              {isParaphrased ? (
                <button
                  type="button"
                  disabled={!canInteract || !responseDraft.trim()}
                  onClick={() => void handleParaphrase()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer disabled:opacity-40"
                >
                  <Sparkles size={11} /> Re-paraphrase
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canInteract || !hasRequiredFields}
                  onClick={() => void handleSend()}
                  className="text-[11px] font-medium text-muted-foreground hover:text-foreground underline cursor-pointer disabled:opacity-40 disabled:no-underline"
                >
                  Send as written
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>

              {!isParaphrased ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="decline-paraphrase-btn"
                  disabled={!canInteract || !responseDraft.trim()}
                  onClick={() => void handleParaphrase()}
                >
                  <Sparkles size={13} className={paraphraseBusy ? "spin" : ""} />
                  {paraphraseBusy ? "Paraphrasing…" : "Paraphrase with AI"}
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
                      ? "Send & Update AI Memory"
                      : "Send to Customer"}
                </Button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
