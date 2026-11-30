import { randomUUID } from "node:crypto";
import { HttpError } from "../http";
import { operationsDb } from "./schema";
import {
  estimateTokenCount,
  generateStructuredJson,
  type AiTokenUsage,
} from "./ai-provider";

export const CONSUMER_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.in",
  "yahoo.in",
  "yahoo.co.uk",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "live.in",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "rediffmail.com",
  "protonmail.com",
  "proton.me",
  "aol.com",
  "zoho.com",
  "zohomail.in",
  "mail.com",
  "gmx.com",
  "satmi.in",
]);

const AUTOMATED_LOCAL_PART_RE =
  /^(?:no-?reply|noreply|do-?not-?reply|mailer-daemon|postmaster|notifications?|alerts?|marketing|newsletter|updates?|welcome|billing|invoices?|accounts?|settlements?|payouts?|news|promo|promotions|digest|automated|system|daemon|calendar-notification|bounce|mailer|hello-bot|reminders?|hrms|payroll|attendance)/i;

const AUTOMATED_SUBJECT_SIGNAL_RE =
  /\b(?:unsubscribe|newsletter|weekly\s+digest|daily\s+digest|monthly\s+digest|invoice\s*#|tax\s+invoice|payment\s+receipt|settlement\s+report|payout\s+processed|billing\s+statement|auto-?generated|otp|verification\s+code|security\s+alert|login\s+alert|new\s+sign-?in|webinar|renewal\s+reminder|subscription\s+renew|manifest|pickup\s+scheduled|cod\s+remittance|shipment\s+summary|daily\s+summary|weekly\s+report|promotional|limited\s+time\s+offer|flat\s+\d+%\s+off|domain\s+renewal|ssl\s+certificate)\b/i;

const DOMAIN_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeDomain(raw: string): string {
  let clean = String(raw || "").trim().toLowerCase();
  if (!clean) return "";
  // Extract angle-bracketed email if present
  const angleMatch = clean.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (angleMatch?.[1]) clean = angleMatch[1];
  // Strip protocol & path
  clean = clean.replace(/^https?:\/\//, "").split(/[/?#\s]/)[0] || "";
  // If email address, take domain part
  if (clean.includes("@")) {
    clean = clean.split("@").pop() || "";
  }
  clean = clean.replace(/^@+/, "").replace(/^www\./, "").replace(/\.+$/, "").trim();
  if (!clean || clean.length > 253 || !DOMAIN_HOST_RE.test(clean)) return "";
  return clean;
}

export function extractDomainFromEmail(email: string): string {
  const s = String(email || "").trim().toLowerCase();
  const matched = s.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] || s.match(/[^\s<>]+@[^\s<>]+/)?.[0] || "";
  if (!matched) return "";
  return normalizeDomain(matched);
}

export function isConsumerEmailDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  return Boolean(norm && CONSUMER_EMAIL_DOMAINS.has(norm));
}

export function parseDomainInputList(raw: string | string[]): string[] {
  const parts = Array.isArray(raw)
    ? raw
    : String(raw || "").split(/[\n,;\s]+/);
  const out = new Set<string>();
  for (const part of parts) {
    const norm = normalizeDomain(part);
    if (norm) out.add(norm);
  }
  return [...out];
}

export function matchesRestrictedDomain(
  emailOrDomain: string,
  restrictedDomains: string[],
): boolean {
  if (!restrictedDomains?.length) return false;
  const domain = emailOrDomain.includes("@")
    ? extractDomainFromEmail(emailOrDomain)
    : normalizeDomain(emailOrDomain);
  if (!domain) return false;
  for (const rawRule of restrictedDomains) {
    const rule = normalizeDomain(rawRule);
    if (!rule) continue;
    if (domain === rule || domain.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export async function getRestrictedEmailDomains(): Promise<string[]> {
  try {
    const db = await operationsDb();
    const [settingsRow, flagRows] = await Promise.all([
      db
        .prepare("SELECT restricted_email_domains FROM support_ai_settings WHERE id = 'default'")
        .first<{ restricted_email_domains?: unknown }>()
        .catch(() => null),
      db
        .prepare("SELECT domain FROM support_email_domain_flags WHERE status = 'restricted'")
        .all<{ domain: string }>()
        .catch(() => ({ results: [] as { domain: string }[] })),
    ]);

    const domains = new Set<string>();
    for (const d of parseJsonStringArray(settingsRow?.restricted_email_domains)) {
      const norm = normalizeDomain(d);
      if (norm) domains.add(norm);
    }
    for (const row of flagRows.results || []) {
      const norm = normalizeDomain(row.domain);
      if (norm) domains.add(norm);
    }
    return [...domains].sort();
  } catch {
    return [];
  }
}

export type EmailDomainFlagEntry = {
  domain: string;
  status: "flagged" | "restricted" | "allowed";
  source: "manual" | "ai" | "heuristic" | "history";
  confidence: number;
  reason: string;
  signals: Record<string, unknown>;
  sampleSubjects: string[];
  sampleSenders: string[];
  inboundCount: number;
  outboundReplyCount: number;
  openTicketCount: number;
  replyRate: number;
  lastSeenAt: string | null;
  updatedBy: string;
  updatedAt: string;
};

export type EmailDomainAnalyticRow = {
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

export async function listEmailDomainIntelligence(): Promise<{
  restrictedDomains: EmailDomainFlagEntry[];
  flaggedDomains: EmailDomainFlagEntry[];
  allowedDomains: EmailDomainFlagEntry[];
  domainAnalytics: EmailDomainAnalyticRow[];
  summary: {
    restrictedCount: number;
    flaggedCount: number;
    zeroReplyDomainsCount: number;
    totalObservedDomains: number;
  };
}> {
  const db = await operationsDb();

  const [settingsRow, flagRows, analyticsRows] = await Promise.all([
    db
      .prepare("SELECT restricted_email_domains FROM support_ai_settings WHERE id = 'default'")
      .first<{ restricted_email_domains?: unknown }>()
      .catch(() => null),
    db
      .prepare("SELECT * FROM support_email_domain_flags ORDER BY updated_at DESC LIMIT 300")
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
    db
      .prepare(
        `SELECT
           LOWER(SPLIT_PART(COALESCE(NULLIF(t.reply_to_email, ''), t.customer_email), '@', 2)) AS domain,
           COUNT(DISTINCT t.id)::int AS ticket_count,
           COUNT(DISTINCT t.id) FILTER (WHERE t.status <> 'resolved')::int AS open_ticket_count,
           COUNT(DISTINCT t.id) FILTER (
             WHERE EXISTS (
               SELECT 1 FROM support_messages sm
               WHERE sm.ticket_id = t.id
                 AND sm.direction = 'outbound'
                 AND sm.delivery_status IN ('sent', 'queued', 'sending')
             )
           )::int AS replied_ticket_count,
           MAX(COALESCE(t.last_inbound_at, t.created_at)) AS last_seen_at,
           ARRAY_AGG(DISTINCT LEFT(t.subject, 120)) FILTER (WHERE t.subject IS NOT NULL AND t.subject <> '') AS sample_subjects,
           ARRAY_AGG(DISTINCT LOWER(COALESCE(NULLIF(t.reply_to_email, ''), t.customer_email))) AS sample_senders
         FROM support_tickets t
         WHERE COALESCE(t.channel, 'email') = 'email'
           AND COALESCE(NULLIF(t.reply_to_email, ''), t.customer_email) LIKE '%@%'
         GROUP BY 1
         ORDER BY ticket_count DESC, last_seen_at DESC
         LIMIT 150`,
      )
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
  ]);

  const statsByDomain = new Map<
    string,
    {
      ticketCount: number;
      openTicketCount: number;
      repliedTicketCount: number;
      lastSeenAt: string | null;
      sampleSubjects: string[];
      sampleSenders: string[];
    }
  >();

  for (const r of analyticsRows.results || []) {
    const dom = normalizeDomain(String(r.domain || ""));
    if (!dom) continue;
    statsByDomain.set(dom, {
      ticketCount: Number(r.ticket_count || 0),
      openTicketCount: Number(r.open_ticket_count || 0),
      repliedTicketCount: Number(r.replied_ticket_count || 0),
      lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
      sampleSubjects: parseJsonStringArray(r.sample_subjects).slice(0, 5),
      sampleSenders: parseJsonStringArray(r.sample_senders).slice(0, 5),
    });
  }

  const flagByDomain = new Map<string, EmailDomainFlagEntry>();
  for (const r of flagRows.results || []) {
    const dom = normalizeDomain(String(r.domain || ""));
    if (!dom) continue;
    const live = statsByDomain.get(dom);
    const inboundCount = Math.max(Number(r.inbound_count || 0), live?.ticketCount || 0);
    const outboundReplyCount = Math.max(
      Number(r.outbound_reply_count || 0),
      live?.repliedTicketCount || 0,
    );
    const replyRate =
      inboundCount > 0 ? Math.round((outboundReplyCount / inboundCount) * 100) : 0;

    flagByDomain.set(dom, {
      domain: dom,
      status: (["flagged", "restricted", "allowed"].includes(String(r.status))
        ? String(r.status)
        : "flagged") as EmailDomainFlagEntry["status"],
      source: (["manual", "ai", "heuristic", "history"].includes(String(r.source))
        ? String(r.source)
        : "ai") as EmailDomainFlagEntry["source"],
      confidence: Number(r.confidence || 0),
      reason: String(r.reason || ""),
      signals: parseJsonObject(r.signals),
      sampleSubjects: live?.sampleSubjects?.length
        ? live.sampleSubjects
        : parseJsonStringArray(r.sample_subjects).slice(0, 5),
      sampleSenders: live?.sampleSenders?.length
        ? live.sampleSenders
        : parseJsonStringArray(r.sample_senders).slice(0, 5),
      inboundCount,
      outboundReplyCount,
      openTicketCount: live?.openTicketCount || 0,
      replyRate,
      lastSeenAt: live?.lastSeenAt || (r.last_seen_at ? String(r.last_seen_at) : null),
      updatedBy: String(r.updated_by || "system"),
      updatedAt: String(r.updated_at || r.created_at || new Date().toISOString()),
    });
  }

  // Merge any domains stored only in support_ai_settings.restricted_email_domains
  for (const rawDom of parseJsonStringArray(settingsRow?.restricted_email_domains)) {
    const dom = normalizeDomain(rawDom);
    if (!dom) continue;
    const existing = flagByDomain.get(dom);
    if (!existing || existing.status !== "restricted") {
      const live = statsByDomain.get(dom);
      const inboundCount = live?.ticketCount || existing?.inboundCount || 0;
      const outboundReplyCount = live?.repliedTicketCount || existing?.outboundReplyCount || 0;
      flagByDomain.set(dom, {
        domain: dom,
        status: "restricted",
        source: existing?.source || "manual",
        confidence: existing?.confidence || 1,
        reason: existing?.reason || "Restricted in Support Settings",
        signals: existing?.signals || {},
        sampleSubjects: live?.sampleSubjects || existing?.sampleSubjects || [],
        sampleSenders: live?.sampleSenders || existing?.sampleSenders || [],
        inboundCount,
        outboundReplyCount,
        openTicketCount: live?.openTicketCount || 0,
        replyRate: inboundCount > 0 ? Math.round((outboundReplyCount / inboundCount) * 100) : 0,
        lastSeenAt: live?.lastSeenAt || existing?.lastSeenAt || null,
        updatedBy: existing?.updatedBy || "admin",
        updatedAt: existing?.updatedAt || new Date().toISOString(),
      });
    }
  }

  const allFlags = [...flagByDomain.values()];
  const restrictedDomains = allFlags
    .filter((f) => f.status === "restricted")
    .sort((a, b) => b.inboundCount - a.inboundCount || a.domain.localeCompare(b.domain));
  const flaggedDomains = allFlags
    .filter((f) => f.status === "flagged")
    .sort((a, b) => b.confidence - a.confidence || b.inboundCount - a.inboundCount);
  const allowedDomains = allFlags
    .filter((f) => f.status === "allowed")
    .sort((a, b) => a.domain.localeCompare(b.domain));

  const restrictedDomainList = restrictedDomains.map((d) => d.domain);
  const domainAnalytics: EmailDomainAnalyticRow[] = [];

  for (const [dom, stat] of statsByDomain.entries()) {
    const flag = flagByDomain.get(dom);
    const isRestricted =
      flag?.status === "restricted" || matchesRestrictedDomain(dom, restrictedDomainList);
    const status: EmailDomainAnalyticRow["status"] = isRestricted
      ? "restricted"
      : flag?.status === "flagged"
        ? "flagged"
        : flag?.status === "allowed"
          ? "allowed"
          : "unreviewed";
    const replyRate =
      stat.ticketCount > 0
        ? Math.round((stat.repliedTicketCount / stat.ticketCount) * 100)
        : 0;
    domainAnalytics.push({
      domain: dom,
      ticketCount: stat.ticketCount,
      openTicketCount: stat.openTicketCount,
      repliedTicketCount: stat.repliedTicketCount,
      replyRate,
      isConsumer: isConsumerEmailDomain(dom),
      status,
      flagReason: flag?.reason || "",
      flagConfidence: flag?.confidence || 0,
      flagSource: flag?.source || "",
      sampleSubjects: stat.sampleSubjects,
      sampleSenders: stat.sampleSenders,
      lastSeenAt: stat.lastSeenAt,
    });
  }

  // Prioritize non-consumer, low-reply-rate, high-volume domains first
  domainAnalytics.sort((a, b) => {
    if (a.isConsumer !== b.isConsumer) return a.isConsumer ? 1 : -1;
    if (a.replyRate !== b.replyRate) return a.replyRate - b.replyRate;
    return b.ticketCount - a.ticketCount;
  });

  const zeroReplyDomainsCount = domainAnalytics.filter(
    (d) => !d.isConsumer && d.repliedTicketCount === 0 && d.status !== "allowed",
  ).length;

  return {
    restrictedDomains,
    flaggedDomains,
    allowedDomains,
    domainAnalytics,
    summary: {
      restrictedCount: restrictedDomains.length,
      flaggedCount: flaggedDomains.length,
      zeroReplyDomainsCount,
      totalObservedDomains: domainAnalytics.filter((d) => !d.isConsumer).length,
    },
  };
}

export async function restrictEmailDomains(params: {
  domains: string[] | string;
  reason?: string;
  actorId: string;
  resolveExistingOpen?: boolean;
}): Promise<{
  restrictedDomains: string[];
  addedDomains: string[];
  resolvedTicketsCount: number;
}> {
  const normalized = parseDomainInputList(params.domains);
  if (!normalized.length) {
    throw new HttpError(400, "Enter at least one valid domain (e.g. alerts.vendor.com)");
  }

  const db = await operationsDb();
  let resolvedTicketsCount = 0;

  await db.transaction(async (sql) => {
    const [settingsRow] = await sql`
      SELECT restricted_email_domains FROM support_ai_settings WHERE id = 'default'
    `;
    const current = parseJsonStringArray(settingsRow?.restricted_email_domains)
      .map(normalizeDomain)
      .filter(Boolean);
    const merged = [...new Set([...current, ...normalized])].sort();

    await sql`
      UPDATE support_ai_settings
      SET restricted_email_domains = ${sql.json(merged)},
          updated_by = ${params.actorId},
          updated_at = now()
      WHERE id = 'default'
    `;

    for (const dom of normalized) {
      const reason =
        String(params.reason || "").trim() || "Manually restricted as no-response domain";
      await sql`
        INSERT INTO support_email_domain_flags (
          domain, status, source, confidence, reason, updated_by, updated_at
        ) VALUES (
          ${dom}, 'restricted', 'manual', 1.000, ${reason}, ${params.actorId}, now()
        )
        ON CONFLICT (domain) DO UPDATE SET
          status = 'restricted',
          reason = CASE
            WHEN support_email_domain_flags.reason <> '' AND ${String(params.reason || "").trim()} = ''
              THEN support_email_domain_flags.reason
            ELSE EXCLUDED.reason
          END,
          updated_by = EXCLUDED.updated_by,
          updated_at = now()
      `;

      if (params.resolveExistingOpen) {
        const domainLikeExact = `%@${dom}`;
        const domainLikeSub = `%.${dom}`;
        const updatedRows = await sql`
          UPDATE support_tickets
          SET status = 'resolved',
              resolved_at = COALESCE(resolved_at, now()),
              ai_status = 'idle',
              tags = CASE
                WHEN NOT (tags @> '["Restricted Domain"]'::jsonb)
                  THEN tags || '["Restricted Domain"]'::jsonb
                ELSE tags
              END,
              updated_at = now(),
              version = version + 1
          WHERE COALESCE(channel, 'email') = 'email'
            AND status <> 'resolved'
            AND (
              LOWER(COALESCE(NULLIF(reply_to_email, ''), customer_email)) LIKE ${domainLikeExact}
              OR LOWER(COALESCE(NULLIF(reply_to_email, ''), customer_email)) LIKE ${domainLikeSub}
            )
          RETURNING id
        `;
        if (updatedRows.length > 0) {
          const ids = updatedRows.map((r) => String(r.id));
          resolvedTicketsCount += ids.length;
          await sql`
            DELETE FROM support_messages
            WHERE ticket_id IN ${sql(ids)} AND delivery_status = 'ai_draft'
          `;
        }
      }
    }
  });

  return {
    restrictedDomains: await getRestrictedEmailDomains(),
    addedDomains: normalized,
    resolvedTicketsCount,
  };
}

export async function unrestrictEmailDomain(params: {
  domain: string;
  actorId: string;
}): Promise<{ restrictedDomains: string[]; removedDomain: string }> {
  const dom = normalizeDomain(params.domain);
  if (!dom) throw new HttpError(400, "Valid domain is required");

  const db = await operationsDb();
  await db.transaction(async (sql) => {
    const [settingsRow] = await sql`
      SELECT restricted_email_domains FROM support_ai_settings WHERE id = 'default'
    `;
    const next = parseJsonStringArray(settingsRow?.restricted_email_domains)
      .map(normalizeDomain)
      .filter((d) => Boolean(d) && d !== dom);

    await sql`
      UPDATE support_ai_settings
      SET restricted_email_domains = ${sql.json(next)},
          updated_by = ${params.actorId},
          updated_at = now()
      WHERE id = 'default'
    `;

    await sql`
      DELETE FROM support_email_domain_flags
      WHERE domain = ${dom} AND status = 'restricted'
    `;
  });

  return {
    restrictedDomains: await getRestrictedEmailDomains(),
    removedDomain: dom,
  };
}

export async function allowEmailDomain(params: {
  domain: string;
  actorId: string;
}): Promise<{ domain: string }> {
  const dom = normalizeDomain(params.domain);
  if (!dom) throw new HttpError(400, "Valid domain is required");

  const db = await operationsDb();
  await db.transaction(async (sql) => {
    const [settingsRow] = await sql`
      SELECT restricted_email_domains FROM support_ai_settings WHERE id = 'default'
    `;
    const next = parseJsonStringArray(settingsRow?.restricted_email_domains)
      .map(normalizeDomain)
      .filter((d) => Boolean(d) && d !== dom);

    await sql`
      UPDATE support_ai_settings
      SET restricted_email_domains = ${sql.json(next)},
          updated_by = ${params.actorId},
          updated_at = now()
      WHERE id = 'default'
    `;

    await sql`
      INSERT INTO support_email_domain_flags (
        domain, status, source, confidence, reason, updated_by, updated_at
      ) VALUES (
        ${dom}, 'allowed', 'manual', 1.000, 'Approved as active domain requiring support replies', ${params.actorId}, now()
      )
      ON CONFLICT (domain) DO UPDATE SET
        status = 'allowed',
        source = 'manual',
        reason = EXCLUDED.reason,
        updated_by = EXCLUDED.updated_by,
        updated_at = now()
    `;
  });

  return { domain: dom };
}

export async function flagNoResponseDomainFromAi(params: {
  domain: string;
  confidence: number;
  reason: string;
  subject?: string;
  sender?: string;
  signals?: Record<string, unknown>;
}): Promise<{ flagged: boolean; domain: string }> {
  const dom = normalizeDomain(params.domain);
  if (!dom || isConsumerEmailDomain(dom)) {
    return { flagged: false, domain: dom };
  }

  const db = await operationsDb();
  const existing = await db
    .prepare("SELECT status, sample_subjects, sample_senders, inbound_count FROM support_email_domain_flags WHERE domain = ?")
    .bind(dom)
    .first<{
      status?: string;
      sample_subjects?: unknown;
      sample_senders?: unknown;
      inbound_count?: number;
    }>()
    .catch(() => null);

  if (existing?.status === "restricted" || existing?.status === "allowed") {
    return { flagged: false, domain: dom };
  }

  const subjects = [
    ...new Set([
      ...(params.subject ? [params.subject.slice(0, 120)] : []),
      ...parseJsonStringArray(existing?.sample_subjects),
    ]),
  ].slice(0, 5);
  const senders = [
    ...new Set([
      ...(params.sender ? [params.sender.toLowerCase().slice(0, 120)] : []),
      ...parseJsonStringArray(existing?.sample_senders),
    ]),
  ].slice(0, 5);

  const safeConfidence = Math.max(0.5, Math.min(0.999, Number(params.confidence || 0.8)));

  await db.transaction(async (sql) => {
    await sql`
      INSERT INTO support_email_domain_flags (
        domain, status, source, confidence, reason, signals,
        sample_subjects, sample_senders, inbound_count, last_seen_at, updated_by, updated_at
      ) VALUES (
        ${dom},
        'flagged',
        'ai',
        ${safeConfidence},
        ${String(params.reason || "AI detected automated / no-response email pattern").slice(0, 500)},
        ${JSON.stringify(params.signals || { detectedDuringTriage: true })}::jsonb,
        ${sql.json(subjects)},
        ${sql.json(senders)},
        ${Math.max(1, Number(existing?.inbound_count || 0) + 1)},
        now(),
        'ai_agent',
        now()
      )
      ON CONFLICT (domain) DO UPDATE SET
        confidence = GREATEST(support_email_domain_flags.confidence, EXCLUDED.confidence),
        reason = CASE WHEN EXCLUDED.reason <> '' THEN EXCLUDED.reason ELSE support_email_domain_flags.reason END,
        signals = support_email_domain_flags.signals || EXCLUDED.signals,
        sample_subjects = EXCLUDED.sample_subjects,
        sample_senders = EXCLUDED.sample_senders,
        inbound_count = GREATEST(support_email_domain_flags.inbound_count, EXCLUDED.inbound_count),
        last_seen_at = now(),
        updated_at = now()
    `;
  });

  return { flagged: true, domain: dom };
}

export async function scanAndFlagNoResponseDomains(params: {
  actorId: string;
}): Promise<{
  scannedCount: number;
  flaggedCount: number;
  newlyFlagged: Array<{
    domain: string;
    confidence: number;
    category: string;
    reason: string;
    inboundCount: number;
    outboundReplyCount: number;
  }>;
  provider: string;
  model: string;
  usage: AiTokenUsage;
}> {
  const intel = await listEmailDomainIntelligence();
  const candidates = intel.domainAnalytics
    .filter((d) => !d.isConsumer && d.status === "unreviewed")
    .slice(0, 25);

  if (candidates.length === 0) {
    return {
      scannedCount: 0,
      flaggedCount: 0,
      newlyFlagged: [],
      provider: "heuristic",
      model: "none",
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        isEstimated: false,
      },
    };
  }

  const enrichedCandidates = candidates.map((c) => {
    const hasAutomatedSender = c.sampleSenders.some((s) => AUTOMATED_LOCAL_PART_RE.test(s));
    const hasAutomatedSubject = c.sampleSubjects.some((subj) =>
      AUTOMATED_SUBJECT_SIGNAL_RE.test(subj),
    );
    const zeroReplies = c.repliedTicketCount === 0;
    return {
      ...c,
      hasAutomatedSender,
      hasAutomatedSubject,
      zeroReplies,
    };
  });

  const systemInstruction = `You are a customer support operations analyst classifying sender email domains for an e-commerce support inbox (Satmi).
Your job is to flag domains that DO NOT require human or AI customer support replies (no-response domains):
- Automated SaaS alerts, payment/settlement/banking notifications, shipping/logistics manifests, domain/hosting/cloud alerts
- Newsletters, promotional blasts, marketing digests, automated invoices, HR/payroll/calendar reminders, noreply notifications
NEVER flag domains that look like genuine individual customers, corporate buyers asking about orders/products, or B2B support inquiries that need a human response.
Be conservative when a domain has already received replies from support (repliedTicketCount > 0) unless clearly automated noise.`;

  const userPrompt = `Analyze these ${enrichedCandidates.length} unreviewed email domains from our inbox and decide which ones should be flagged as NO-RESPONSE domains:

${enrichedCandidates
  .map(
    (c, idx) =>
      `${idx + 1}. domain="${c.domain}" | emails=${c.ticketCount} | repliesSent=${c.repliedTicketCount} (${c.replyRate}% reply rate) | autoSenderPattern=${c.hasAutomatedSender} | autoSubjectPattern=${c.hasAutomatedSubject}\n   senders: ${c.sampleSenders.join(", ") || "none"}\n   subjects: ${c.sampleSubjects.join(" | ") || "none"}`,
  )
  .join("\n\n")}

Return JSON:
{
  "reasoning": string,
  "classifications": [
    {
      "domain": string,
      "isNoResponse": boolean,
      "confidence": number (0.0 to 1.0),
      "category": "newsletter_marketing" | "saas_alert" | "billing_invoice" | "logistics_automated" | "vendor_notification" | "real_customer_business" | "other",
      "reason": string
    }
  ]
}`;

  const { data, provider, model, usage } = await generateStructuredJson<{
    reasoning: string;
    classifications: Array<{
      domain: string;
      isNoResponse: boolean;
      confidence: number;
      category: string;
      reason: string;
    }>;
  }>({
    systemInstruction,
    userPrompt,
    temperature: 0.1,
    maxTokens: 1200,
    fallback: () => ({
      reasoning:
        "Evaluated domains deterministically using 0% historical reply rate, automated sender local-part patterns, and transactional/newsletter subject keywords.",
      classifications: enrichedCandidates.map((c) => {
        const strongSignal = c.hasAutomatedSender || c.hasAutomatedSubject;
        const zeroReplyVolume = c.zeroReplies && c.ticketCount >= 2;
        const isNoResponse = (strongSignal && c.replyRate <= 10) || zeroReplyVolume;
        const reasons: string[] = [];
        if (c.zeroReplies) reasons.push(`0 replies sent across ${c.ticketCount} email(s)`);
        if (c.hasAutomatedSender) reasons.push("automated sender address pattern (noreply/alerts/billing/updates)");
        if (c.hasAutomatedSubject) reasons.push("automated/newsletter/invoice subject pattern");
        return {
          domain: c.domain,
          isNoResponse,
          confidence: strongSignal && c.zeroReplies ? 0.92 : strongSignal ? 0.82 : zeroReplyVolume ? 0.78 : 0.25,
          category: c.hasAutomatedSubject
            ? "billing_invoice"
            : c.hasAutomatedSender
              ? "saas_alert"
              : zeroReplyVolume
                ? "vendor_notification"
                : "real_customer_business",
          reason: reasons.length
            ? `Flagged via inbox telemetry: ${reasons.join("; ")}.`
            : "Low automated signal — appears to be active correspondence.",
        };
      }),
    }),
  });

  const candidateMap = new Map(enrichedCandidates.map((c) => [c.domain, c]));
  const newlyFlagged: Array<{
    domain: string;
    confidence: number;
    category: string;
    reason: string;
    inboundCount: number;
    outboundReplyCount: number;
  }> = [];

  const db = await operationsDb();
  await db.transaction(async (sql) => {
    for (const item of data.classifications || []) {
      const dom = normalizeDomain(item.domain);
      const cand = candidateMap.get(dom);
      if (!dom || !cand || isConsumerEmailDomain(dom)) continue;
      const conf = Math.max(0, Math.min(0.999, Number(item.confidence || 0)));
      if (!item.isNoResponse || conf < 0.65) continue;

      const source =
        provider === "local_heuristic"
          ? cand.zeroReplies && !cand.hasAutomatedSender && !cand.hasAutomatedSubject
            ? "history"
            : "heuristic"
          : "ai";
      const reason = String(item.reason || "No-response email domain detected").slice(0, 500);
      const signals = {
        category: item.category || "other",
        replyRate: cand.replyRate,
        zeroReplies: cand.zeroReplies,
        hasAutomatedSender: cand.hasAutomatedSender,
        hasAutomatedSubject: cand.hasAutomatedSubject,
        provider,
        model,
      };

      await sql`
        INSERT INTO support_email_domain_flags (
          domain, status, source, confidence, reason, signals,
          sample_subjects, sample_senders, inbound_count, outbound_reply_count,
          last_seen_at, updated_by, updated_at
        ) VALUES (
          ${dom}, 'flagged', ${source}, ${conf}, ${reason}, ${sql.json(signals)},
          ${sql.json(cand.sampleSubjects)}, ${sql.json(cand.sampleSenders)},
          ${cand.ticketCount}, ${cand.repliedTicketCount},
          ${cand.lastSeenAt}, ${params.actorId}, now()
        )
        ON CONFLICT (domain) DO UPDATE SET
          status = CASE
            WHEN support_email_domain_flags.status IN ('restricted', 'allowed')
              THEN support_email_domain_flags.status
            ELSE 'flagged'
          END,
          source = EXCLUDED.source,
          confidence = EXCLUDED.confidence,
          reason = EXCLUDED.reason,
          signals = EXCLUDED.signals,
          sample_subjects = EXCLUDED.sample_subjects,
          sample_senders = EXCLUDED.sample_senders,
          inbound_count = EXCLUDED.inbound_count,
          outbound_reply_count = EXCLUDED.outbound_reply_count,
          last_seen_at = EXCLUDED.last_seen_at,
          updated_by = EXCLUDED.updated_by,
          updated_at = now()
      `;

      newlyFlagged.push({
        domain: dom,
        confidence: conf,
        category: item.category || "other",
        reason,
        inboundCount: cand.ticketCount,
        outboundReplyCount: cand.repliedTicketCount,
      });
    }
  });

  // Record token usage & detailed trace
  try {
    await db
      .prepare(
        `INSERT INTO support_ai_token_usage (
          id, ticket_id, message_id, operation_type, provider, model,
          input_tokens, output_tokens, total_tokens, estimated_cost_usd,
          actor_id, details
        ) VALUES (?, NULL, '', 'domain_scan', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `tok_${randomUUID()}`,
        provider,
        model,
        Math.max(0, Math.round(usage.inputTokens || 0)),
        Math.max(0, Math.round(usage.outputTokens || 0)),
        Math.max(0, Math.round(usage.totalTokens || 0)),
        Number(usage.estimatedCostUsd || 0),
        params.actorId,
        JSON.stringify({
          isEstimated: Boolean(usage.isEstimated),
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          contextBreakdown: {
            systemPromptTokens: estimateTokenCount(systemInstruction),
            adminMemoryTokens: 0,
            storeKnowledgeTokens: 0,
            ordersContextTokens: 0,
            threadHistoryTokens: 0,
            latestMessageTokens: estimateTokenCount(userPrompt),
            totalEstimatedInputTokens: estimateTokenCount(`${systemInstruction}\n${userPrompt}`),
          },
          fedContext: {
            instruction: `Scanned ${enrichedCandidates.length} unreviewed inbox email domain(s) for no-response classification`,
          },
          thinking: {
            decision: "domain_scan",
            reasoning:
              data.reasoning ||
              `Evaluated ${enrichedCandidates.length} domain(s) and flagged ${newlyFlagged.length} as no-response.`,
            assistantReply: `Flagged ${newlyFlagged.length} no-response domain(s): ${newlyFlagged.map((f) => f.domain).join(", ") || "none"}.`,
          },
        }),
      )
      .run();
  } catch {
    /* non-fatal */
  }

  return {
    scannedCount: enrichedCandidates.length,
    flaggedCount: newlyFlagged.length,
    newlyFlagged,
    provider,
    model,
    usage,
  };
}
