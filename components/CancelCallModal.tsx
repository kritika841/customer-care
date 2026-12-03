"use client";

import { useState } from "react";
import { AlertTriangle, Phone, PhoneOff, ShieldAlert, X } from "lucide-react";
import { Button } from "./ui/button";
import type { ScheduledCallItem } from "../lib/operations/scheduled-calls";

const QUICK_CANCEL_REASONS = [
  "Issue already resolved over email/chat",
  "Customer requested to cancel callback",
  "Invalid or unreachable phone number",
  "Duplicate callback request",
  "Callback not needed for this query",
];

export default function CancelCallModal({
  call,
  busy = false,
  onClose,
  onConfirm,
}: {
  call: ScheduledCallItem | null;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (callId: string, cancelReason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState("");

  if (!call) return null;

  const trimmed = reason.trim();
  const isValid = trimmed.length >= 3;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!call) return;
    if (trimmed.length < 3) {
      setLocalError("Please enter a clear cancellation reason (at least 3 characters).");
      return;
    }
    setLocalError("");
    await onConfirm(call.id, trimmed);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close cancel callback modal"
        onClick={onClose}
        className="fixed inset-0 bg-black/55 backdrop-blur-[2px] cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        data-testid="cancel-call-modal"
        className="relative z-10 w-full max-w-lg rounded-2xl border border-border bg-card shadow-float overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-destructive/15 text-destructive">
              <PhoneOff size={16} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground truncate">
                Cancel Callback Request
                {call.ticketNumber != null
                  ? ` · #${String(call.ticketNumber).padStart(4, "0")}`
                  : ""}
              </h3>
              <p className="text-[11px] text-muted-foreground truncate">
                {call.customerName || "Customer"}
                {call.customerPhone ? ` · ${call.customerPhone}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cancel callback modal"
            className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 text-xs">
          {/* Callback Context */}
          <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Callback Request Details
              </span>
              {call.customerPhone && (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-primary">
                  <Phone size={10} /> {call.customerPhone}
                </span>
              )}
            </div>
            <p className="text-xs text-foreground leading-relaxed">
              {call.reason || "Customer requested a callback."}
            </p>
          </div>

          {/* Admin Visibility Notice */}
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-[11px] text-amber-900 dark:text-amber-200">
            <ShieldAlert size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span>
              Providing a reason is mandatory. Your cancellation reason and name will be{" "}
              <strong>shown to the Admin</strong> for review.
            </span>
          </div>

          {/* Quick-Pick Reasons */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Quick reasons
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_CANCEL_REASONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setReason(preset);
                    setLocalError("");
                  }}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    reason === preset
                      ? "border-destructive/50 bg-destructive/10 text-destructive"
                      : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Mandatory Reason Input */}
          <label className="block space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-foreground">
              Reason for Cancelling Request *
            </span>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (localError) setLocalError("");
              }}
              data-testid="cancel-call-reason-input"
              placeholder="Explain why this callback request is being cancelled (shown to Admin)…"
              className="w-full rounded-xl border border-input bg-background p-3 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 resize-y"
            />
          </label>

          {localError && (
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-destructive">
              <AlertTriangle size={12} /> {localError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              Keep Request
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={busy || !isValid}
              data-testid="confirm-cancel-call-btn"
              className="bg-destructive hover:bg-destructive/90 border-destructive text-white"
            >
              <PhoneOff size={13} />
              {busy ? "Cancelling…" : "Confirm Cancellation"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
