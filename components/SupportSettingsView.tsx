"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  History,
  Mail,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  Users,
  UsersRound,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import type { Data } from "../lib/support-ui";

type DomainFlagItem = {
  domain: string;
  status: "flagged" | "restricted" | "allowed";
  source: "manual" | "ai" | "heuristic" | "history";
  confidence: number;
  reason: string;
  sampleSubjects: string[];
  sampleSenders: string[];
  inboundCount: number;
  outboundReplyCount: number;
  openTicketCount: number;
  replyRate: number;
  lastSeenAt: string | null;
};

type DomainAnalyticItem = {
  domain: string;
  ticketCount: number;
  openTicketCount: number;
  repliedTicketCount: number;
  replyRate: number;
  isConsumer: boolean;
  status: "restricted" | "flagged" | "allowed" | "unreviewed";
  flagReason: string;
  flagConfidence: number;
  flagSource: string;
  sampleSubjects: string[];
  sampleSenders: string[];
  lastSeenAt: string | null;
};

type DomainIntelResponse = {
  restrictedDomains: DomainFlagItem[];
  flaggedDomains: DomainFlagItem[];
  allowedDomains: DomainFlagItem[];
  domainAnalytics: DomainAnalyticItem[];
  summary: {
    restrictedCount: number;
    flaggedCount: number;
    zeroReplyDomainsCount: number;
    totalObservedDomains: number;
  };
};

const CONSUMER_WARN_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.in",
  "outlook.com",
  "hotmail.com",
  "icloud.com",
  "rediffmail.com",
  "protonmail.com",
  "proton.me",
]);

export default function SupportSettingsView({
  data,
  isAdmin,
  userRole,
  busy,
  ticketPlural,
  onBack,
  onAct,
  onRefresh,
  onError,
  onNotice,
}: {
  data: Data;
  isAdmin: boolean;
  userRole: string;
  busy: boolean;
  ticketPlural: string;
  onBack: () => void;
  onAct: (action: string, b?: Record<string, unknown>) => Promise<boolean>;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [nomenclatureDraft, setNomenclatureDraft] = useState<{
    singular: string;
    plural: string;
  } | null>(null);
  const [nomenclatureSaving, setNomenclatureSaving] = useState(false);
  const [metaTokenDraft, setMetaTokenDraft] = useState("");
  const [domainIntel, setDomainIntel] = useState<DomainIntelResponse | null>(null);
  const [domainLoading, setDomainLoading] = useState(false);
  const [domainBusy, setDomainBusy] = useState(false);
  const [domainInput, setDomainInput] = useState("");
  const [domainReasonInput, setDomainReasonInput] = useState("");
  const [resolveOpenOnRestrict, setResolveOpenOnRestrict] = useState(true);
  const [showAllAnalytics, setShowAllAnalytics] = useState(false);

  const loadDomainIntel = useCallback(async () => {
    setDomainLoading(true);
    try {
      const res = await readJson<DomainIntelResponse & { ok?: boolean }>(
        await fetch("/api/support?mode=email_domains", { cache: "no-store" }),
      );
      setDomainIntel(res);
    } catch (err) {
      onError(requestErrorMessage(err, "Failed to load email domain filters"));
    } finally {
      setDomainLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    const timer = setTimeout(() => void loadDomainIntel(), 0);
    return () => clearTimeout(timer);
  }, [loadDomainIntel]);

  async function runDomainAction(payload: Record<string, unknown>) {
    setDomainBusy(true);
    onError("");
    onNotice("");
    try {
      const res = await readJson<{ ok?: boolean; notice?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      if (res.notice) onNotice(res.notice);
      await Promise.all([loadDomainIntel(), onRefresh()]);
      return true;
    } catch (err) {
      onError(requestErrorMessage(err, "Email domain action failed"));
      return false;
    } finally {
      setDomainBusy(false);
    }
  }

  const parsedInputDomains = domainInput
    .split(/[\n,;\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^.*@/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0])
    .filter(Boolean);
  const hasConsumerDomainWarning = parsedInputDomains.some((d) =>
    CONSUMER_WARN_DOMAINS.has(d),
  );

  const ticketSingular =
    String((data.aiSettings as { ticketLabelSingular?: string } | undefined)?.ticketLabelSingular || "Ticket").trim() || "Ticket";
  const nomenclatureSingular = nomenclatureDraft?.singular ?? ticketSingular;
  const nomenclaturePlural = nomenclatureDraft?.plural ?? ticketPlural;

  const fb = (data.socialConnections || []).find((c) => c.channel === "facebook");
  const ig = (data.socialConnections || []).find((c) => c.channel === "instagram");
  const adminAccess = isAdmin || userRole.split(",").map((r) => r.trim()).includes("admin");

  return (
    <div className="space-y-5 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-foreground">
            Settings &amp; Channels
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Configure workspace nomenclature, support agents, and connected customer channels.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft size={14} /> Back to {ticketPlural}
        </Button>
      </div>

      {/* Admin-Only Ticketing Nomenclature Card */}
      {adminAccess && (
        <article className="panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
                <Tag size={19} />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  Ticketing Nomenclature (Admin)
                </h2>
                <p className="text-xs text-muted-foreground">
                  Rename &ldquo;Ticket&rdquo; / &ldquo;Tickets&rdquo; across the entire dashboard (e.g., Case / Cases, Inquiry / Inquiries).
                </p>
              </div>
            </div>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setNomenclatureSaving(true);
              onError("");
              onNotice("");
              try {
                const res = await readJson<{ notice?: string }>(
                  await fetch("/api/support", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "nomenclature_update",
                      ticketLabelSingular: nomenclatureSingular,
                      ticketLabelPlural: nomenclaturePlural,
                    }),
                  }),
                );
                await onRefresh();
                setNomenclatureDraft(null);
                if (res.notice) onNotice(res.notice);
              } catch (err) {
                onError(requestErrorMessage(err));
              } finally {
                setNomenclatureSaving(false);
              }
            }}
            className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
          >
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Singular Label
              </span>
              <input
                type="text"
                maxLength={32}
                required
                value={nomenclatureSingular}
                onChange={(e) =>
                  setNomenclatureDraft({
                    singular: e.target.value,
                    plural: nomenclaturePlural,
                  })
                }
                placeholder="Ticket"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground outline-none focus:border-ring"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Plural Label
              </span>
              <input
                type="text"
                maxLength={32}
                required
                value={nomenclaturePlural}
                onChange={(e) =>
                  setNomenclatureDraft({
                    singular: nomenclatureSingular,
                    plural: e.target.value,
                  })
                }
                placeholder="Tickets"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground outline-none focus:border-ring"
              />
            </label>
            <div className="flex items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={
                  nomenclatureSaving || !nomenclatureSingular.trim() || !nomenclaturePlural.trim()
                }
                className="h-9 px-4 text-xs"
              >
                {nomenclatureSaving ? "Saving…" : "Save Nomenclature"}
              </Button>
            </div>
          </form>
        </article>
      )}

      {/* Support Team Card */}
      <article className="panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
              <Users size={19} />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Support Agents ({data.agents.length})
              </h2>
              <p className="text-xs text-muted-foreground">
                Incoming queries automatically assign to the available agent with the fewest open tickets.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void onAct("team")}
            >
              <RefreshCw size={14} /> Sync agents
            </Button>
            {adminAccess && (
              <Link
                href="/admin/users"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted transition"
              >
                <UsersRound size={14} /> Manage Users
              </Link>
            )}
          </div>
        </div>

        <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
          {data.agents.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              No support agents synced yet.
            </div>
          ) : (
            data.agents.map((a) => {
              const prefs = Array.isArray(a.preferred_channels)
                ? (a.preferred_channels as string[])
                : ["email", "instagram", "facebook"];
              const maxCap = Number(a.max_open_tickets || 25);
              const openLoad = Number(a.open_load || 0);

              return (
                <div
                  key={a.user_id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-card hover:bg-muted/30 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-[200px]">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground text-xs font-bold">
                      {String(a.name || a.email || "A")
                        .slice(0, 2)
                        .toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <strong className="block text-sm font-semibold text-foreground truncate">
                        {a.name}
                      </strong>
                      <small className="block text-xs text-muted-foreground truncate">
                        {a.email} · {String(a.role || "").replaceAll("_", " ")} · Load:{" "}
                        <span className="font-mono text-foreground font-semibold">
                          {openLoad}/{maxCap}
                        </span>
                      </small>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1" title="Preferred channel routing">
                      {(["email", "instagram", "facebook"] as const).map((ch) => {
                        const on = prefs.includes(ch);
                        return (
                          <button
                            key={ch}
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const next = on
                                ? prefs.filter((p) => p !== ch)
                                : [...prefs, ch];
                              if (!next.length) return;
                              void onAct("agent_settings", {
                                agentId: a.user_id,
                                maxOpenTickets: maxCap,
                                preferredChannels: next,
                              });
                            }}
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize transition cursor-pointer ${
                              on
                                ? "border-primary/40 bg-primary/10 text-primary"
                                : "border-border bg-muted/40 text-muted-foreground opacity-60 hover:opacity-100"
                            }`}
                          >
                            {ch === "instagram" ? "IG" : ch === "facebook" ? "FB" : "Email"}
                          </button>
                        );
                      })}
                    </div>

                    <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>Max</span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        defaultValue={maxCap}
                        disabled={busy}
                        aria-label={`Max open tickets for ${a.name}`}
                        onBlur={(e) => {
                          const nextVal = Math.max(1, Math.min(200, Number(e.target.value || maxCap)));
                          if (nextVal !== maxCap) {
                            void onAct("agent_settings", {
                              agentId: a.user_id,
                              maxOpenTickets: nextVal,
                              preferredChannels: prefs,
                            });
                          }
                        }}
                        className="h-7 w-14 rounded-lg border border-input bg-background px-2 text-xs font-mono text-foreground outline-none focus:border-ring"
                      />
                    </label>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void onAct("availability", {
                          agentId: a.user_id,
                          available: !a.available,
                        })
                      }
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        a.available
                          ? "border-success/30 bg-success/15 text-success hover:bg-success/20"
                          : "border-border bg-muted text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span
                        className={`size-1.5 rounded-full ${
                          a.available ? "bg-success" : "bg-muted-foreground"
                        }`}
                      />
                      {a.available ? "Available" : "Away"}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </article>

      {/* Restricted Email Domains & AI No-Response Domain Detection */}
      <article
        data-testid="email-domain-settings-card"
        className="panel p-5 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
              <Ban size={19} />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Restricted Email Domains &amp; AI No-Response Detection
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5 max-w-2xl">
                Block email domains that never need a support reply (skipped during Gmail sync &amp;
                ignored by the AI Agent). Use the AI scanner to automatically detect zero-reply,
                newsletter, billing, and vendor notification domains from your inbox history.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={domainLoading || domainBusy}
              onClick={() => void loadDomainIntel()}
              className="h-8 px-2.5 text-xs"
            >
              <RefreshCw size={12} className={domainLoading ? "spin" : ""} /> Refresh
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="scan-no-response-domains-btn"
              disabled={domainBusy || domainLoading}
              onClick={() => void runDomainAction({ action: "email_domains_ai_scan" })}
              className="h-8 px-3 text-xs"
            >
              <Sparkles size={13} className={domainBusy ? "spin" : ""} />
              {domainBusy ? "Scanning Inbox…" : "Scan & Flag No-Response Domains (AI)"}
            </Button>
          </div>
        </div>

        {/* Summary Counters */}
        {domainIntel && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-xl border border-border bg-muted/20 px-3 py-2">
              <span className="text-[10px] uppercase font-semibold text-muted-foreground">
                Restricted Domains
              </span>
              <p className="text-base font-bold font-mono text-destructive">
                {domainIntel.summary.restrictedCount}
              </p>
            </div>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
              <span className="text-[10px] uppercase font-semibold text-amber-800 dark:text-amber-300">
                AI-Flagged (Review)
              </span>
              <p className="text-base font-bold font-mono text-amber-800 dark:text-amber-300">
                {domainIntel.summary.flaggedCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-muted/20 px-3 py-2">
              <span className="text-[10px] uppercase font-semibold text-muted-foreground">
                0%-Reply Domains
              </span>
              <p className="text-base font-bold font-mono text-foreground">
                {domainIntel.summary.zeroReplyDomainsCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-muted/20 px-3 py-2">
              <span className="text-[10px] uppercase font-semibold text-muted-foreground">
                Business Domains Seen
              </span>
              <p className="text-base font-bold font-mono text-foreground">
                {domainIntel.summary.totalObservedDomains}
              </p>
            </div>
          </div>
        )}

        {/* Manual Restrict Domain Form */}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!domainInput.trim()) return;
            if (
              hasConsumerDomainWarning &&
              !confirm(
                "You entered a personal email provider (like gmail.com / yahoo.com). Restricting it would block real customers using that provider. Are you sure?",
              )
            ) {
              return;
            }
            const ok = await runDomainAction({
              action: "email_domains_restrict",
              domains: domainInput,
              reason: domainReasonInput.trim(),
              resolveExistingOpen: resolveOpenOnRestrict,
            });
            if (ok) {
              setDomainInput("");
              setDomainReasonInput("");
            }
          }}
          className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-[1.2fr_1fr_auto] gap-2.5 items-end">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Domain(s) to Restrict (comma-separated)
              </span>
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                data-testid="restrict-domain-input"
                placeholder="e.g. alerts.vendor.com, newsletter.partner.in"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs font-mono text-foreground outline-none focus:border-ring"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Reason (Optional)
              </span>
              <input
                type="text"
                value={domainReasonInput}
                onChange={(e) => setDomainReasonInput(e.target.value)}
                placeholder="e.g. Automated courier / billing alerts"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs text-foreground outline-none focus:border-ring"
              />
            </label>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="restrict-domain-submit-btn"
              disabled={domainBusy || !domainInput.trim()}
              className="h-9 px-4 text-xs"
            >
              <Plus size={13} /> Restrict Domain
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <label className="inline-flex items-center gap-2 text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resolveOpenOnRestrict}
                onChange={(e) => setResolveOpenOnRestrict(e.target.checked)}
                className="size-3.5 rounded border-input accent-primary cursor-pointer"
              />
              <span>
                Also mark existing open email tickets from restricted domain(s) as Resolved
              </span>
            </label>
            <span className="text-muted-foreground">
              Subdomains are matched automatically (e.g. <code className="font-mono">vendor.com</code> also blocks <code className="font-mono">mail.vendor.com</code>).
            </span>
          </div>

          {hasConsumerDomainWarning && (
            <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-[11px] text-destructive flex items-center gap-2">
              <AlertTriangle size={13} className="shrink-0" />
              <span>
                <strong>Caution:</strong> You entered a consumer email provider (e.g. gmail.com /
                yahoo.com). Blocking consumer domains will block real customers!
              </span>
            </div>
          )}
        </form>

        {/* AI-Flagged No-Response Domains Awaiting Confirmation */}
        {domainIntel && domainIntel.flaggedDomains.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <ShieldAlert size={14} /> AI-Flagged No-Response Domains (
                {domainIntel.flaggedDomains.length})
              </h3>
              <span className="text-[11px] text-muted-foreground">
                Confirm to restrict or allow each flagged domain
              </span>
            </div>

            <div className="divide-y divide-border rounded-xl border border-amber-500/35 bg-amber-500/5 overflow-hidden">
              {domainIntel.flaggedDomains.map((item) => (
                <div
                  key={item.domain}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-mono text-xs font-bold text-foreground">
                        {item.domain}
                      </strong>
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.2 text-[10px] font-bold uppercase text-amber-800 dark:text-amber-300">
                        {item.source === "ai"
                          ? "AI Flagged"
                          : item.source === "history"
                            ? "0% Reply History"
                            : "Automated Pattern"}
                        {item.confidence > 0 ? ` · ${Math.round(item.confidence * 100)}%` : ""}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {item.inboundCount} received · {item.outboundReplyCount} replied (
                        {item.replyRate}%)
                      </span>
                    </div>
                    {item.reason && (
                      <p className="text-[11px] text-foreground/90 leading-snug">{item.reason}</p>
                    )}
                    {item.sampleSubjects.length > 0 && (
                      <p className="text-[10px] text-muted-foreground truncate">
                        Subjects: {item.sampleSubjects.slice(0, 3).join(" · ")}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={domainBusy}
                      onClick={() =>
                        void runDomainAction({
                          action: "email_domains_restrict",
                          domains: [item.domain],
                          reason: item.reason,
                          resolveExistingOpen: resolveOpenOnRestrict,
                        })
                      }
                      className="h-7 px-2.5 text-[11px] bg-destructive hover:bg-destructive/90 border-destructive text-white"
                    >
                      <Ban size={11} /> Restrict
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={domainBusy}
                      onClick={() =>
                        void runDomainAction({
                          action: "email_domains_allow",
                          domain: item.domain,
                        })
                      }
                      className="h-7 px-2.5 text-[11px]"
                    >
                      <CheckCircle2 size={11} /> Allow
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Active Restricted Domains List */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
            Currently Restricted Domains ({domainIntel?.restrictedDomains.length || 0})
          </h3>
          {!domainIntel || domainIntel.restrictedDomains.length === 0 ? (
            <p className="rounded-xl border border-border bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
              No custom email domains restricted yet. Add domains above or click{" "}
              <strong>Scan &amp; Flag No-Response Domains (AI)</strong> to detect domains that
              never receive replies.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {domainIntel.restrictedDomains.map((item) => (
                <div
                  key={item.domain}
                  data-testid={`restricted-domain-chip-${item.domain}`}
                  className="inline-flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-1.5 text-xs"
                >
                  <Ban size={12} className="text-destructive shrink-0" />
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-foreground">{item.domain}</span>
                    {item.inboundCount > 0 && (
                      <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                        ({item.inboundCount} emails · {item.replyRate}% replied)
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={domainBusy}
                    aria-label={`Remove ${item.domain} from restricted domains`}
                    onClick={() =>
                      void runDomainAction({
                        action: "email_domains_unrestrict",
                        domain: item.domain,
                      })
                    }
                    className="rounded-md p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive transition cursor-pointer"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Inbox Domain Response-Rate Analytics Table */}
        {domainIntel && domainIntel.domainAnalytics.filter((d) => !d.isConsumer).length > 0 && (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                Inbox Domain Reply-Rate Discovery (Zero-Response Candidates First)
              </h3>
              {domainIntel.domainAnalytics.filter((d) => !d.isConsumer).length > 8 && (
                <button
                  type="button"
                  onClick={() => setShowAllAnalytics((v) => !v)}
                  className="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                >
                  {showAllAnalytics
                    ? "Show Top 8"
                    : `Show All (${domainIntel.domainAnalytics.filter((d) => !d.isConsumer).length})`}
                </button>
              )}
            </div>

            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-left text-xs border-collapse min-w-[640px]">
                <thead className="bg-muted/50 text-[10px] uppercase text-muted-foreground border-b border-border">
                  <tr>
                    <th className="px-3 py-2">Domain &amp; Sample Subjects</th>
                    <th className="px-3 py-2 text-right">Received</th>
                    <th className="px-3 py-2 text-right">Replied</th>
                    <th className="px-3 py-2 text-right">Reply Rate</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {domainIntel.domainAnalytics
                    .filter((d) => !d.isConsumer)
                    .slice(0, showAllAnalytics ? 100 : 8)
                    .map((row) => (
                      <tr key={row.domain} className="hover:bg-muted/20">
                        <td className="px-3 py-2 max-w-[300px]">
                          <strong className="font-mono text-xs text-foreground block truncate">
                            {row.domain}
                          </strong>
                          {row.sampleSubjects[0] && (
                            <span className="text-[10px] text-muted-foreground block truncate">
                              {row.sampleSubjects.slice(0, 2).join(" · ")}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {row.ticketCount}
                          {row.openTicketCount > 0 && (
                            <span className="text-[10px] text-muted-foreground">
                              {" "}
                              ({row.openTicketCount} open)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {row.repliedTicketCount}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          <span
                            className={`rounded-full px-2 py-0.2 text-[10px] font-bold ${
                              row.replyRate === 0
                                ? "bg-destructive/15 text-destructive"
                                : row.replyRate < 30
                                  ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                  : "bg-success/15 text-success"
                            }`}
                          >
                            {row.replyRate}%
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${
                              row.status === "restricted"
                                ? "border-destructive/35 bg-destructive/10 text-destructive"
                                : row.status === "flagged"
                                  ? "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                                  : row.status === "allowed"
                                    ? "border-success/35 bg-success/10 text-success"
                                    : "border-border bg-muted text-muted-foreground"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {row.status === "restricted" ? (
                            <button
                              type="button"
                              disabled={domainBusy}
                              onClick={() =>
                                void runDomainAction({
                                  action: "email_domains_unrestrict",
                                  domain: row.domain,
                                })
                              }
                              className="rounded-lg border border-border bg-background px-2 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                              Unblock
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={domainBusy}
                              onClick={() =>
                                void runDomainAction({
                                  action: "email_domains_restrict",
                                  domains: [row.domain],
                                  reason:
                                    row.flagReason ||
                                    `${row.replyRate}% reply rate across ${row.ticketCount} email(s)`,
                                  resolveExistingOpen: resolveOpenOnRestrict,
                                })
                              }
                              className="rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10px] font-semibold text-destructive hover:bg-destructive hover:text-white transition cursor-pointer"
                            >
                              Restrict
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </article>

      {/* Connected Channels Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <article className="panel p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
                <Mail size={18} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Email (Gmail)</h3>
                <p className="text-xs text-muted-foreground">{data.connection.email}</p>
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                data.connection.connected
                  ? "bg-success/15 text-success"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
              }`}
            >
              {data.connection.connected ? "Connected" : "Setup needed"}
            </span>
          </div>

          <div className="text-[11px] text-muted-foreground space-y-1">
            <p>
              Imports both received customer emails and outbound emails sent directly from{" "}
              <code className="text-[10px]">{String(data.connection.email || "support@satmi.in")}</code>.
            </p>
            {data.connection.connected && (
              <p>
                {data.connection.import_since
                  ? `History window: since ${String(data.connection.import_since)}`
                  : "History window: past 180 days"}
                {" · "}
                {data.connection.import_complete === false
                  ? "Backfill in progress (auto-continuing)"
                  : "Up to date"}
              </p>
            )}
            {Boolean(data.connection.last_error) && (
              <p className="text-amber-700 dark:text-amber-300">
                {String(data.connection.last_error)}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {adminAccess && data.configured && (
              <a
                className="inline-flex h-8 items-center justify-center rounded-lg border border-primary bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
                href="/api/support/gmail/connect"
              >
                {data.connection.connected ? "Reconnect Gmail" : "Connect Gmail"}
              </a>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void onAct("sync")}
            >
              <RefreshCw size={13} className={busy ? "spin" : ""} /> Sync Now
            </Button>
            {data.connection.connected && (
              <Button
                variant="secondary"
                size="sm"
                data-testid="gmail-backfill-6m-btn"
                disabled={busy}
                onClick={() => void onAct("gmail_backfill", { days: 180 })}
              >
                <History size={13} /> Backfill 6-Month History
              </Button>
            )}
          </div>
        </article>

        <article className="panel p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-xl bg-accent text-accent-foreground border border-border">
                <Sparkles size={18} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Facebook &amp; Instagram DMs &amp; Comments
                </h3>
                <p className="text-xs text-muted-foreground">
                  {[
                    fb?.connected ? `FB: ${fb.account_name}` : "FB offline",
                    ig?.connected ? `IG: ${ig.username}` : "IG offline",
                  ].join(" · ")}
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Comments are separated into the Social Comments tab. For live comment sync/hide/reply,
                  grant <code className="text-[10px]">instagram_manage_comments</code>,{" "}
                  <code className="text-[10px]">pages_read_engagement</code> &amp;{" "}
                  <code className="text-[10px]">pages_manage_engagement</code> and subscribe Meta
                  webhooks to <code className="text-[10px]">comments</code> +{" "}
                  <code className="text-[10px]">feed</code>.
                </p>
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                fb?.connected || ig?.connected
                  ? "bg-success/15 text-success"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
              }`}
            >
              {fb?.connected || ig?.connected ? "Connected" : "Setup needed"}
            </span>
          </div>

          {(fb?.last_error || ig?.last_error) && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
              {fb?.last_error && <div>FB: {String(fb.last_error)}</div>}
              {ig?.last_error && <div>IG: {String(ig.last_error)}</div>}
            </div>
          )}

          {adminAccess && (
            <details className="text-xs">
              <summary className="cursor-pointer font-medium text-primary hover:underline">
                Token &amp; reconnection settings
              </summary>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const tokenToUse = metaTokenDraft.trim();
                  if (!tokenToUse && !data.metaSystemConfigured) return;
                  if (
                    await onAct(
                      "meta_connect",
                      tokenToUse ? { accessToken: tokenToUse } : {},
                    )
                  ) {
                    setMetaTokenDraft("");
                  }
                }}
                className="mt-3 space-y-2.5 pt-2.5 border-t border-border/60"
              >
                <input
                  type="password"
                  value={metaTokenDraft}
                  onChange={(e) => setMetaTokenDraft(e.target.value)}
                  placeholder={
                    data.metaSystemConfigured
                      ? "Optional: override System User Token (EAA…)"
                      : "Paste Meta System User Token (EAA…)"
                  }
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busy || (!metaTokenDraft.trim() && !data.metaSystemConfigured)}
                >
                  {data.metaSystemConfigured && !metaTokenDraft.trim()
                    ? "Reconnect via System Token"
                    : "Save & Connect Meta"}
                </Button>
              </form>
            </details>
          )}
        </article>
      </div>
    </div>
  );
}
