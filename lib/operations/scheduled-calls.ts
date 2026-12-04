import { randomUUID } from "node:crypto";
import type { DashboardUser } from "../auth/access";
import { getRuntimeEnv, logActivity } from "../database";
import { visibleEmailBody } from "../email-body";
import { HttpError } from "../http";
import { admin, manager } from "./access";
import { operationsDb } from "./schema";

export type ScheduledCallStatus = "scheduled" | "completed" | "missed" | "cancelled";

export type ScheduledCallItem = {
  id: string;
  ticketId: string | null;
  ticketNumber: number | null;
  ticketSubject: string;
  ticketChannel: string;
  ticketStatus: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  orderCode: string;
  scheduledAt: string | null;
  durationMinutes: number;
  status: ScheduledCallStatus;
  reason: string;
  notes: string;
  assignedAgentId: string | null;
  assignedAgentName: string;
  source: "manual" | "ai_detected";
  createdBy: string;
  triggerMessageId: string;
  cancelReason: string;
  cancelledBy: string;
  cancelledByName: string;
  cancelledByRole: string;
  cancelledAt: string | null;
  cancelReviewedBy: string;
  cancelReviewedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PendingCallbackRequest = {
  ticketId: string;
  ticketNumber: number;
  channel: string;
  subject: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  orderCode: string;
  reason: string;
  requestedAt: string;
  assigneeId: string | null;
  assigneeName: string;
};

export type ScheduledCallsReport = {
  summary: {
    totalScheduled: number;
    needsTiming: number;
    overdue: number;
    dueToday: number;
    upcoming: number;
    completed: number;
    missed: number;
    cancelled: number;
    unreviewedCancelled: number;
    unscheduledRequests: number;
  };
  calls: ScheduledCallItem[];
  cancelledForAdmin: ScheduledCallItem[];
  pendingRequests: PendingCallbackRequest[];
  agents: Array<{ userId: string; name: string; email: string; role: string }>;
};

const VALID_CALL_STATUSES = new Set<ScheduledCallStatus>([
  "scheduled",
  "completed",
  "missed",
  "cancelled",
]);

const IST_OFFSET_MINUTES = 330; // +05:30

function toIstParts(d: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const shifted = new Date(d.getTime() + IST_OFFSET_MINUTES * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

function buildIstIso(
  year: number,
  month: number,
  day: number,
  hour24: number,
  minute: number,
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  // Convert IST local wall-clock to UTC Date via UTC math so overflow days wrap cleanly
  const utcMs =
    Date.UTC(year, month - 1, day, hour24, minute, 0, 0) -
    IST_OFFSET_MINUTES * 60_000;
  const resolved = toIstParts(new Date(utcMs));
  return `${resolved.year}-${pad(resolved.month)}-${pad(resolved.day)}T${pad(resolved.hour)}:${pad(resolved.minute)}:00+05:30`;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const CALL_CONTEXT_RE =
  /\b(call\s*back|callback|call\s+me|call\s+you|phone\s+call|arrange(?:d)?\s+(?:a\s+)?call|schedul(?:e|ed)\s+(?:a\s+)?call|speak\s+on\s+(?:phone|call)|talk\s+on\s+(?:phone|call)|ring\s+me|will\s+call|connect\s+(?:on|via)\s+(?:a\s+)?call|call\s+(?:between|after|around|at|today|tomorrow|on|in\s+\d))\b/i;

const NEGATIVE_PAST_CALL_RE =
  /\b(?:didn['’]?t|did\s+not|never|no\s*one|nobody|haven['’]?t|hasn['’]?t|wasn['’]?t|weren['’]?t|not)\s+(?:even\s+)?(?:call(?:ed|ing)?|ring|rang|phone(?:d)?)\b[^.,;?!\n]{0,25}/gi;

const COURIER_NO_CALL_RE =
  /\b(?:delivery\s+(?:boy|guy|agent|person|executive|partner)|courier(?:\s+(?:guy|boy|partner|person))?|rider)\b[^.!?\n]{0,45}\b(?:not\s+call(?:ed)?|no\s+call|didn['’]?t\s+call|did\s+not\s+call|never\s+call(?:ed)?|call\s+nahi|nahi\s+(?:call|kiya))\b/gi;

const CALLBACK_INTENT_EN_RE =
  /\b(call\s*back|callback|call\s+me|give\s+me\s+a\s+call|ring\s+me|phone\s+call|speak\s+(?:to|with)\s+(?:an?\s+)?(?:agent|executive|manager|someone|representative|human|person|support|team)|talk\s+on\s+(?:the\s+)?(?:phone|call)|talk\s+(?:to|with)\s+(?:an?\s+)?(?:agent|executive|manager|someone|representative|human|person)|arrange\s+(?:a\s+)?call|schedule\s+(?:a\s+)?call|book\s+(?:a\s+)?call|request\s+(?:a\s+)?call(?:back)?|need\s+(?:a\s+)?call(?:back)?|want\s+(?:a\s+)?call(?:back)?|contact\s+me\s+(?:on|via|by)\s+(?:phone|call)|reach\s+(?:out\s+)?(?:to\s+me\s+)?(?:on|via|by)\s+(?:phone|call)|call\s+(?:on\s+)?(?:my\s+)?(?:number|mobile|phone)|call\s+this\s+number|(?:please|kindly|plz|pls)\s+call\b|(?:can|could)\s+(?:you|someone|your\s+team)\s+call\b|connect\s+(?:on|via|over)\s+(?:a\s+)?(?:phone\s+)?call)\b/i;

const CALLBACK_INTENT_HINGLISH_RE =
  /\b(call\s+k(?:ar|r)(?:o|na|iye|ijiye|do|lijiye|lo|dijiye)?|call\s*back\s+k(?:ar|r)(?:o|na|iye|do|dijiye)?|baat\s+karn[ai]\s+hai|baat\s+karwa(?:o|iye|do|dijiye)|phone\s+k(?:ar|r)(?:o|na|iye|do|lo|dijiye)?|call\s+pe\s+baat|phone\s+pe\s+baat|call\s+laga\s*(?:do|o|iye))\b/i;

const CALLBACK_INTENT_HINDI_RE =
  /(?:कॉल\s*(?:करो|करिए|करना|बैक|कीजिए|कर\s*दो|कर\s*दीजिए)|(?:फोन|फ़ोन)\s*(?:करो|करिए|करना|कीजिए|कर\s*दो)|बात\s*करनी\s*है|कॉल\s*पर\s*बात)/;

export function extractPhoneFromText(rawText: string): string {
  const text = String(rawText || "");
  const m = text.match(/(?:^|[^\d])(?:\+?91[\s-]?)?([6-9]\d{9})(?:$|[^\d])/);
  return m ? m[1] : "";
}

/**
 * Deterministic multilingual callback-need detector (English, Hinglish, Hindi).
 * Strips negative past-tense complaints (e.g. "delivery boy didn't call me")
 * so courier complaints do not falsely trigger callback scheduling unless the
 * customer also asks for a callback.
 */
export function detectCallbackNeeded(
  rawText: string,
  recentTexts: string[] = [],
): { needed: boolean; matchedPhrase: string } {
  const combined = [rawText, ...recentTexts].filter(Boolean).join("\n").trim();
  if (!combined || combined.length < 4) {
    return { needed: false, matchedPhrase: "" };
  }

  const sanitized = combined
    .replace(COURIER_NO_CALL_RE, " ")
    .replace(NEGATIVE_PAST_CALL_RE, " ")
    .replace(/\s+/g, " ")
    .trim();

  const enMatch = sanitized.match(CALLBACK_INTENT_EN_RE);
  if (enMatch) {
    return { needed: true, matchedPhrase: enMatch[0].trim() };
  }
  const hinglishMatch = sanitized.match(CALLBACK_INTENT_HINGLISH_RE);
  if (hinglishMatch) {
    return { needed: true, matchedPhrase: hinglishMatch[0].trim() };
  }
  const hindiMatch = sanitized.match(CALLBACK_INTENT_HINDI_RE);
  if (hindiMatch) {
    return { needed: true, matchedPhrase: hindiMatch[0].trim() };
  }
  return { needed: false, matchedPhrase: "" };
}

export type ExtractedCallbackSchedule = {
  scheduledAtIso: string;
  durationMinutes: number;
  matchedPhrase: string;
};

/**
 * Deterministic IST call-time extractor for customer/agent messages that mention
 * an arranged or requested callback timing (e.g. "call me tomorrow at 4:30 PM",
 * "arranged a call today at 5 pm", "call between 3 pm and 5 pm", "call me in 2 hours",
 * "callback on 5 Dec at 11 AM"). Strictly requires a call/callback context so random
 * timestamps (order/delivery scans) never produce false positives.
 */
export function extractCallbackScheduleHint(
  rawText: string,
  referenceNow = new Date(),
): ExtractedCallbackSchedule | null {
  const text = String(rawText || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length < 8) return null;
  if (!CALL_CONTEXT_RE.test(text)) return null;

  // 1. Relative offset: "call me in 30 mins" / "call back in 2 hours" / "call after 1 hour"
  const relMatch = text.match(
    /\b(?:call(?:\s*back|\s+me|\s+you)?|callback|ring(?:\s+me)?|connect)[^.?!\n]{0,45}\b(?:in|after)\s+(\d{1,2})\s*(min(?:ute)?s?|hrs?|hours?)\b/i,
  );
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const mins = unit.startsWith("h") ? qty * 60 : qty;
    if (mins >= 5 && mins <= 72 * 60) {
      const target = new Date(referenceNow.getTime() + mins * 60_000);
      const p = toIstParts(target);
      return {
        scheduledAtIso: buildIstIso(p.year, p.month, p.day, p.hour, p.minute),
        durationMinutes: 15,
        matchedPhrase: relMatch[0].trim(),
      };
    }
  }

  // 2. Time range or explicit clock time near call context:
  //    "between 3 pm and 5 pm", "at 4:30 PM", "tomorrow 11 am", "on 5 Dec at 2:30 pm", "at 16:30"
  const istNow = toIstParts(referenceNow);
  let targetYear = istNow.year;
  let targetMonth = istNow.month;
  let targetDay = istNow.day;
  let explicitDateGiven = false;

  if (/\b(?:day\s+after\s+tomorrow)\b/i.test(text)) {
    targetDay += 2;
    explicitDateGiven = true;
  } else if (/\b(?:tomorrow|tmrw|kal)\b/i.test(text)) {
    targetDay += 1;
    explicitDateGiven = true;
  } else if (/\b(?:today|aaj)\b/i.test(text)) {
    explicitDateGiven = true;
  } else {
    // Explicit calendar date: "5 Dec", "Dec 5", "05/12/2026", "2026-12-05"
    const dmyMonth = text.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*,?\s*(\d{4}))?\b/i,
    );
    const mdyMonth = !dmyMonth
      ? text.match(
          /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/i,
        )
      : null;
    const isoDate = !dmyMonth && !mdyMonth ? text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/) : null;

    if (dmyMonth) {
      const d = Number(dmyMonth[1]);
      const m = MONTH_INDEX[dmyMonth[2].toLowerCase()];
      const y = dmyMonth[3] ? Number(dmyMonth[3]) : istNow.year;
      if (d >= 1 && d <= 31 && m) {
        targetYear = y;
        targetMonth = m;
        targetDay = d;
        explicitDateGiven = true;
      }
    } else if (mdyMonth) {
      const m = MONTH_INDEX[mdyMonth[1].toLowerCase()];
      const d = Number(mdyMonth[2]);
      const y = mdyMonth[3] ? Number(mdyMonth[3]) : istNow.year;
      if (d >= 1 && d <= 31 && m) {
        targetYear = y;
        targetMonth = m;
        targetDay = d;
        explicitDateGiven = true;
      }
    } else if (isoDate) {
      targetYear = Number(isoDate[1]);
      targetMonth = Number(isoDate[2]);
      targetDay = Number(isoDate[3]);
      explicitDateGiven = true;
    }
  }

  // Extract clock time (12h with am/pm, range like "3 to 5 pm", or 24h HH:MM)
  let hour24: number | null = null;
  let minute = 0;
  let durationMinutes = 15;
  let matchedTime = "";

  const rangeMatch = text.match(
    /\bbetween\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:and|to|-)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i,
  );
  if (rangeMatch) {
    let startH = Number(rangeMatch[1]);
    const startM = Number(rangeMatch[2] || 0);
    const endMeridiem = rangeMatch[6].toLowerCase();
    const startMeridiem = (rangeMatch[3] || endMeridiem).toLowerCase();
    if (startH >= 1 && startH <= 12 && startM >= 0 && startM <= 59) {
      if (startMeridiem === "pm" && startH < 12) startH += 12;
      if (startMeridiem === "am" && startH === 12) startH = 0;
      hour24 = startH;
      minute = startM;
      let endH = Number(rangeMatch[4]);
      const endM = Number(rangeMatch[5] || 0);
      if (endMeridiem === "pm" && endH < 12) endH += 12;
      if (endMeridiem === "am" && endH === 12) endH = 0;
      const diff = (endH * 60 + endM) - (startH * 60 + startM);
      if (diff >= 15 && diff <= 180) durationMinutes = diff;
      matchedTime = rangeMatch[0];
    }
  }

  if (hour24 === null) {
    const ampmMatch = text.match(
      /\b(?:at|around|by|after|from|for|today|tomorrow|tmrw|kal)?\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i,
    );
    if (ampmMatch) {
      let h = Number(ampmMatch[1]);
      const m = Number(ampmMatch[2] || 0);
      const meridiem = ampmMatch[3].replace(/\./g, "").toLowerCase();
      if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
        if (meridiem === "pm" && h < 12) h += 12;
        if (meridiem === "am" && h === 12) h = 0;
        hour24 = h;
        minute = m;
        matchedTime = ampmMatch[0].trim();
      }
    }
  }

  if (hour24 === null) {
    const h24Match = text.match(/\b(?:at|around|for)\s+([01]?\d|2[0-3]):([0-5]\d)\b/i);
    if (h24Match) {
      hour24 = Number(h24Match[1]);
      minute = Number(h24Match[2]);
      matchedTime = h24Match[0].trim();
    }
  }

  // Soft time-of-day only when combined with an explicit date ("tomorrow morning" / "today evening")
  if (hour24 === null && explicitDateGiven) {
    if (/\bmorning\b/i.test(text)) {
      hour24 = 10;
      minute = 30;
      matchedTime = "morning (10:30 AM)";
    } else if (/\bafternoon\b/i.test(text)) {
      hour24 = 14;
      minute = 30;
      matchedTime = "afternoon (2:30 PM)";
    } else if (/\bevening\b/i.test(text)) {
      hour24 = 17;
      minute = 30;
      matchedTime = "evening (5:30 PM)";
    }
  }

  if (hour24 === null) return null;

  let iso = buildIstIso(targetYear, targetMonth, targetDay, hour24, minute);
  // If no explicit date was given and the time already passed today, schedule for tomorrow
  if (!explicitDateGiven && Date.parse(iso) < referenceNow.getTime() - 5 * 60_000) {
    iso = buildIstIso(targetYear, targetMonth, targetDay + 1, hour24, minute);
  }

  return {
    scheduledAtIso: iso,
    durationMinutes,
    matchedPhrase: matchedTime || "scheduled call",
  };
}

function mapCallRow(row: Record<string, unknown>): ScheduledCallItem {
  const statusRaw = String(row.status || "scheduled").toLowerCase();
  const status: ScheduledCallStatus = VALID_CALL_STATUSES.has(
    statusRaw as ScheduledCallStatus,
  )
    ? (statusRaw as ScheduledCallStatus)
    : "scheduled";
  return {
    id: String(row.id || ""),
    ticketId: row.ticket_id ? String(row.ticket_id) : null,
    ticketNumber: row.ticket_number != null ? Number(row.ticket_number) : null,
    ticketSubject: String(row.ticket_subject || ""),
    ticketChannel: String(row.ticket_channel || "email"),
    ticketStatus: String(row.ticket_status || ""),
    customerName: String(row.customer_name || ""),
    customerPhone: String(row.customer_phone || ""),
    customerEmail: String(row.customer_email || ""),
    orderCode: String(row.order_code || ""),
    scheduledAt: row.scheduled_at ? new Date(String(row.scheduled_at)).toISOString() : null,
    durationMinutes: Number(row.duration_minutes || 15),
    status,
    reason: String(row.reason || ""),
    notes: String(row.notes || ""),
    assignedAgentId: row.assigned_agent_id ? String(row.assigned_agent_id) : null,
    assignedAgentName: String(row.assigned_agent_name || row.agent_name || ""),
    source: String(row.source || "manual") === "ai_detected" ? "ai_detected" : "manual",
    createdBy: String(row.created_by || ""),
    triggerMessageId: String(row.trigger_message_id || ""),
    cancelReason: String(row.cancel_reason || ""),
    cancelledBy: String(row.cancelled_by || ""),
    cancelledByName: String(row.cancelled_by_name || ""),
    cancelledByRole: String(row.cancelled_by_role || ""),
    cancelledAt: row.cancelled_at ? new Date(String(row.cancelled_at)).toISOString() : null,
    cancelReviewedBy: String(row.cancel_reviewed_by || ""),
    cancelReviewedAt: row.cancel_reviewed_at
      ? new Date(String(row.cancel_reviewed_at)).toISOString()
      : null,
    completedAt: row.completed_at ? new Date(String(row.completed_at)).toISOString() : null,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : "",
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : "",
  };
}

export async function getScheduledCallsQuickCount(
  u: DashboardUser,
): Promise<{
  scheduled: number;
  overdue: number;
  needsTiming: number;
  unreviewedCancelled: number;
}> {
  const db = await operationsDb();
  const canManage = manager(u);
  const where = canManage
    ? "TRUE"
    : "(assigned_agent_id = ? OR assigned_agent_id IS NULL)";
  const params = canManage ? [] : [u.id];
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
         COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at < now())::int AS overdue,
         COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NULL)::int AS needs_timing,
         COUNT(*) FILTER (WHERE status = 'cancelled' AND cancel_reviewed_at IS NULL)::int AS unreviewed_cancelled
       FROM support_scheduled_calls
       WHERE ${where}`,
    )
    .bind(...params)
    .first<{
      scheduled: number;
      overdue: number;
      needs_timing: number;
      unreviewed_cancelled: number;
    }>()
    .catch(() => ({ scheduled: 0, overdue: 0, needs_timing: 0, unreviewed_cancelled: 0 }));
  return {
    scheduled: Number(row?.scheduled || 0),
    overdue: Number(row?.overdue || 0),
    needsTiming: Number(row?.needs_timing || 0),
    unreviewedCancelled: canManage ? Number(row?.unreviewed_cancelled || 0) : 0,
  };
}

export async function getScheduledCallsForTicket(
  ticketId: string,
): Promise<ScheduledCallItem[]> {
  if (!ticketId) return [];
  const db = await operationsDb();
  const rows = await db
    .prepare(
      `SELECT sc.*,
              t.ticket_number,
              t.subject AS ticket_subject,
              COALESCE(t.channel, 'email') AS ticket_channel,
              t.status AS ticket_status,
              COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
       WHERE sc.ticket_id = ?
       ORDER BY
         CASE WHEN sc.status = 'scheduled' THEN 0 ELSE 1 END ASC,
         sc.scheduled_at ASC NULLS LAST,
         COALESCE(sc.cancelled_at, sc.completed_at, sc.created_at) DESC`,
    )
    .bind(ticketId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  return rows.results.map(mapCallRow);
}

export async function getScheduledCallsReport(
  u: DashboardUser,
  filters: { status?: string; search?: string; assigneeId?: string } = {},
): Promise<ScheduledCallsReport> {
  const db = await operationsDb();
  const canManage = manager(u);

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (!canManage) {
    clauses.push("(sc.assigned_agent_id = ? OR sc.assigned_agent_id IS NULL)");
    params.push(u.id);
  } else if (filters.assigneeId && filters.assigneeId !== "all") {
    if (filters.assigneeId === "unassigned") {
      clauses.push("sc.assigned_agent_id IS NULL");
    } else {
      clauses.push("sc.assigned_agent_id = ?");
      params.push(filters.assigneeId);
    }
  }

  const statusFilter = String(filters.status || "all").toLowerCase();
  if (statusFilter === "overdue") {
    clauses.push("sc.status = 'scheduled' AND sc.scheduled_at IS NOT NULL AND sc.scheduled_at < now()");
  } else if (statusFilter === "needs_timing" || statusFilter === "unscheduled") {
    clauses.push("sc.status = 'scheduled' AND sc.scheduled_at IS NULL");
  } else if (statusFilter === "today") {
    clauses.push(
      "sc.status = 'scheduled' AND sc.scheduled_at IS NOT NULL AND (sc.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date",
    );
  } else if (VALID_CALL_STATUSES.has(statusFilter as ScheduledCallStatus)) {
    clauses.push("sc.status = ?");
    params.push(statusFilter);
  }

  if (filters.search?.trim()) {
    const q = `%${filters.search.trim().slice(0, 120)}%`;
    clauses.push(
      "(sc.customer_name ILIKE ? OR sc.customer_phone ILIKE ? OR sc.customer_email ILIKE ? OR sc.order_code ILIKE ? OR sc.reason ILIKE ? OR sc.cancel_reason ILIKE ? OR sc.cancelled_by_name ILIKE ? OR COALESCE(t.subject, '') ILIKE ? OR COALESCE(t.ticket_number::text, '') ILIKE ?)",
    );
    params.push(q, q, q, q, q, q, q, q, q);
  }

  const whereSql = clauses.length ? clauses.join(" AND ") : "TRUE";
  const scopeWhere = canManage
    ? "TRUE"
    : "(assigned_agent_id = ? OR assigned_agent_id IS NULL)";
  const scopeParams = canManage ? [] : [u.id];

  const [callRows, summaryRow, cancelledAdminRows, pendingReqRows, agentRows] = await Promise.all([
    db
      .prepare(
        `SELECT sc.*,
                t.ticket_number,
                t.subject AS ticket_subject,
                COALESCE(t.channel, 'email') AS ticket_channel,
                t.status AS ticket_status,
                COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
         FROM support_scheduled_calls sc
         LEFT JOIN support_tickets t ON t.id = sc.ticket_id
         LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
         WHERE ${whereSql}
         ORDER BY
           CASE
             WHEN sc.status = 'scheduled' AND sc.scheduled_at IS NOT NULL AND sc.scheduled_at < now() THEN 0
             WHEN sc.status = 'scheduled' AND sc.scheduled_at IS NULL THEN 1
             WHEN sc.status = 'scheduled' THEN 2
             WHEN sc.status = 'cancelled' THEN 3
             ELSE 4
           END ASC,
           CASE WHEN sc.status = 'scheduled' THEN sc.scheduled_at ELSE NULL END ASC NULLS LAST,
           COALESCE(sc.cancelled_at, sc.completed_at, sc.scheduled_at, sc.created_at) DESC
         LIMIT 250`,
      )
      .bind(...params)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'scheduled')::int AS total_scheduled,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NULL)::int AS needs_timing,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at < now())::int AS overdue,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND (scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS due_today,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at >= now())::int AS upcoming,
           COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
           COUNT(*) FILTER (WHERE status = 'missed')::int AS missed,
           COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
           COUNT(*) FILTER (WHERE status = 'cancelled' AND cancel_reviewed_at IS NULL)::int AS unreviewed_cancelled
         FROM support_scheduled_calls
         WHERE ${scopeWhere}`,
      )
      .bind(...scopeParams)
      .first<Record<string, number>>(),
    canManage
      ? db
          .prepare(
            `SELECT sc.*,
                    t.ticket_number,
                    t.subject AS ticket_subject,
                    COALESCE(t.channel, 'email') AS ticket_channel,
                    t.status AS ticket_status,
                    COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
             FROM support_scheduled_calls sc
             LEFT JOIN support_tickets t ON t.id = sc.ticket_id
             LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
             WHERE sc.status = 'cancelled'
             ORDER BY
               CASE WHEN sc.cancel_reviewed_at IS NULL THEN 0 ELSE 1 END ASC,
               COALESCE(sc.cancelled_at, sc.updated_at) DESC
             LIMIT 50`,
          )
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Record<string, unknown>[] }))
      : Promise.resolve({ results: [] as Record<string, unknown>[] }),
    db
      .prepare(
        `SELECT t.id AS ticket_id,
                t.ticket_number,
                COALESCE(t.channel, 'email') AS channel,
                t.subject,
                COALESCE(NULLIF(t.customer_name, ''), t.external_username, t.customer_email, 'Customer') AS customer_name,
                COALESCE(NULLIF(t.associated_phone, ''), ord.customer_phone, '') AS customer_phone,
                COALESCE(t.customer_email, '') AS customer_email,
                COALESCE(ord.channel_order_id, '') AS order_code,
                COALESCE(esc.ai_question_for_admin, 'Customer requested a callback') AS reason,
                COALESCE(esc.created_at, t.updated_at) AS requested_at,
                t.assignee_id,
                COALESCE(a.name, '') AS assignee_name
         FROM support_tickets t
         LEFT JOIN orders ord ON ord.id = t.order_id
         LEFT JOIN support_agents a ON a.user_id = t.assignee_id
         LEFT JOIN LATERAL (
           SELECT e.ai_question_for_admin, e.created_at, e.action_category
           FROM support_ai_escalations e
           WHERE e.ticket_id = t.id
             AND e.status = 'pending'
             AND e.action_category = 'arrange_callback'
           ORDER BY e.created_at DESC
           LIMIT 1
         ) esc ON TRUE
         WHERE t.status <> 'resolved'
           AND (
             esc.action_category = 'arrange_callback'
             OR COALESCE(t.tags::text, '') ILIKE '%Callback Requested%'
           )
           AND NOT EXISTS (
             SELECT 1 FROM support_scheduled_calls sc2
             WHERE sc2.ticket_id = t.id
           )
           ${canManage ? "" : "AND (t.assignee_id = ? OR t.assignee_id IS NULL)"}
         ORDER BY COALESCE(esc.created_at, t.updated_at) DESC
         LIMIT 50`,
      )
      .bind(...(canManage ? [] : [u.id]))
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
    db
      .prepare("SELECT user_id, name, email, role FROM support_agents ORDER BY name")
      .all<{ user_id: string; name: string; email: string; role: string }>()
      .catch(() => ({
        results: [] as Array<{ user_id: string; name: string; email: string; role: string }>,
      })),
  ]);

  const pendingRequests: PendingCallbackRequest[] = pendingReqRows.results.map((r) => ({
    ticketId: String(r.ticket_id || ""),
    ticketNumber: Number(r.ticket_number || 0),
    channel: String(r.channel || "email"),
    subject: String(r.subject || ""),
    customerName: String(r.customer_name || ""),
    customerPhone: String(r.customer_phone || ""),
    customerEmail: String(r.customer_email || ""),
    orderCode: String(r.order_code || ""),
    reason: String(r.reason || "Customer requested a callback"),
    requestedAt: r.requested_at ? new Date(String(r.requested_at)).toISOString() : "",
    assigneeId: r.assignee_id ? String(r.assignee_id) : null,
    assigneeName: String(r.assignee_name || ""),
  }));

  return {
    summary: {
      totalScheduled: Number(summaryRow?.total_scheduled || 0),
      needsTiming: Number(summaryRow?.needs_timing || 0),
      overdue: Number(summaryRow?.overdue || 0),
      dueToday: Number(summaryRow?.due_today || 0),
      upcoming: Number(summaryRow?.upcoming || 0),
      completed: Number(summaryRow?.completed || 0),
      missed: Number(summaryRow?.missed || 0),
      cancelled: Number(summaryRow?.cancelled || 0),
      unreviewedCancelled: canManage ? Number(summaryRow?.unreviewed_cancelled || 0) : 0,
      unscheduledRequests: pendingRequests.length,
    },
    calls: callRows.results.map(mapCallRow),
    cancelledForAdmin: canManage ? cancelledAdminRows.results.map(mapCallRow) : [],
    pendingRequests,
    agents: agentRows.results.map((a) => ({
      userId: a.user_id,
      name: a.name,
      email: a.email,
      role: a.role,
    })),
  };
}

export async function createScheduledCall(
  u: DashboardUser,
  input: {
    ticketId?: string | null;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string;
    orderCode?: string;
    scheduledAt?: string | null;
    durationMinutes?: number;
    reason?: string;
    notes?: string;
    assignedAgentId?: string | null;
    source?: "manual" | "ai_detected";
  },
): Promise<ScheduledCallItem> {
  const scheduledRaw = input.scheduledAt ? String(input.scheduledAt).trim() : "";
  let scheduledIso: string | null = null;
  if (scheduledRaw) {
    const parsedMs = Date.parse(scheduledRaw);
    if (!Number.isFinite(parsedMs)) {
      throw new HttpError(400, "Invalid call date & time");
    }
    scheduledIso = new Date(parsedMs).toISOString();
  }
  const durationMinutes = Math.max(
    5,
    Math.min(180, Math.round(Number(input.durationMinutes || 15))),
  );
  const ticketId = input.ticketId ? String(input.ticketId).trim() : null;

  const db = await operationsDb();
  let customerName = String(input.customerName || "").trim();
  let customerPhone = String(input.customerPhone || "").trim();
  let customerEmail = String(input.customerEmail || "").trim();
  let orderCode = String(input.orderCode || "").trim();
  const isMgr = manager(u);
  let assignedAgentId =
    isMgr && input.assignedAgentId ? String(input.assignedAgentId).trim() : null;

  if (ticketId) {
    const tk = await db
      .prepare(
        `SELECT t.id, t.customer_name, t.external_username, t.customer_email, t.associated_phone, t.assignee_id,
                COALESCE(ord.channel_order_id, '') AS order_code,
                COALESCE(ord.customer_phone, '') AS order_phone
         FROM support_tickets t
         LEFT JOIN orders ord ON ord.id = t.order_id
         WHERE t.id = ? LIMIT 1`,
      )
      .bind(ticketId)
      .first<Record<string, unknown>>();
    if (!tk) throw new HttpError(404, "Ticket not found");
    // Enforce ticket-level RBAC so support_agents cannot read/mutate other agents' tickets
    if (!isMgr && String(tk.assignee_id || "") !== u.id) {
      throw new HttpError(403, "You can only schedule calls for tickets assigned to you");
    }
    if (!customerName) {
      customerName = String(
        tk.customer_name || tk.external_username || tk.customer_email || "",
      ).trim();
    }
    if (!customerPhone) {
      customerPhone = String(tk.associated_phone || tk.order_phone || "").trim();
    }
    if (!customerEmail) customerEmail = String(tk.customer_email || "").trim();
    if (!orderCode) orderCode = String(tk.order_code || "").trim();
    if (!assignedAgentId && tk.assignee_id) assignedAgentId = String(tk.assignee_id);
  }

  if (!customerPhone && !customerName) {
    throw new HttpError(400, "Customer name or phone number is required to schedule a call");
  }

  let assignedAgentName = "";
  if (assignedAgentId) {
    const ag = await db
      .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
      .bind(assignedAgentId)
      .first<{ user_id: string; name: string }>()
      .catch(() => null);
    if (ag) {
      assignedAgentName = ag.name;
    } else {
      assignedAgentId = null;
    }
  } else {
    // Default assign to the scheduling user if they are in support_agents
    const selfAg = await db
      .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
      .bind(u.id)
      .first<{ user_id: string; name: string }>()
      .catch(() => null);
    if (selfAg) {
      assignedAgentId = selfAg.user_id;
      assignedAgentName = selfAg.name;
    }
  }

  const id = `call_${randomUUID()}`;
  const reason = String(input.reason || "").trim().slice(0, 500);
  const notes = String(input.notes || "").trim().slice(0, 2000);
  const source = input.source === "ai_detected" ? "ai_detected" : "manual";

  await db.transaction(async (sql) => {
    await sql`
      INSERT INTO support_scheduled_calls (
        id, ticket_id, customer_name, customer_phone, customer_email, order_code,
        scheduled_at, duration_minutes, status, reason, notes,
        assigned_agent_id, assigned_agent_name, source, created_by
      ) VALUES (
        ${id}, ${ticketId}, ${customerName.slice(0, 200)}, ${customerPhone.slice(0, 60)},
        ${customerEmail.slice(0, 200)}, ${orderCode.slice(0, 60)},
        ${scheduledIso}::timestamptz, ${durationMinutes}, 'scheduled', ${reason}, ${notes},
        ${assignedAgentId}, ${assignedAgentName}, ${source}, ${u.id}
      )
    `;
    if (ticketId) {
      await sql`UPDATE support_tickets SET updated_at = now(), version = version + 1 WHERE id = ${ticketId}`;
      await sql`
        INSERT INTO support_events (ticket_id, actor_id, action, details)
        VALUES (${ticketId}, ${u.id}, 'call_scheduled', ${sql.json({
          callId: id,
          scheduledAt: scheduledIso,
          durationMinutes,
          customerPhone,
          assignedAgentName,
          reason,
          source,
        })})
      `;
    }
  });

  const saved = await db
    .prepare(
      `SELECT sc.*,
              t.ticket_number,
              t.subject AS ticket_subject,
              COALESCE(t.channel, 'email') AS ticket_channel,
              t.status AS ticket_status,
              COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
       WHERE sc.id = ? LIMIT 1`,
    )
    .bind(id)
    .first<Record<string, unknown>>();

  return mapCallRow(saved || { id, scheduled_at: scheduledIso, status: "scheduled" });
}

export async function updateScheduledCall(
  u: DashboardUser,
  callId: string,
  patch: {
    scheduledAt?: string | null;
    durationMinutes?: number;
    status?: ScheduledCallStatus;
    reason?: string;
    notes?: string;
    cancelReason?: string;
    markCancelReviewed?: boolean;
    assignedAgentId?: string | null;
    customerPhone?: string;
    customerName?: string;
    orderCode?: string;
  },
): Promise<ScheduledCallItem> {
  if (!callId) throw new HttpError(400, "callId is required");
  const db = await operationsDb();
  const existing = await db
    .prepare(
      `SELECT sc.*, t.ticket_number
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       WHERE sc.id = ? LIMIT 1`,
    )
    .bind(callId)
    .first<Record<string, unknown>>();
  if (!existing) throw new HttpError(404, "Scheduled call not found");

  const isMgr = manager(u);
  if (patch.markCancelReviewed && !isMgr) {
    throw new HttpError(403, "Admin or manager access required to mark cancellation reviewed");
  }

  if (!isMgr && existing.assigned_agent_id && String(existing.assigned_agent_id) !== u.id) {
    throw new HttpError(403, "You can only update calls assigned to you");
  }

  let nextScheduledIso: string | null = existing.scheduled_at
    ? new Date(String(existing.scheduled_at)).toISOString()
    : null;
  if (patch.scheduledAt !== undefined) {
    const raw = patch.scheduledAt ? String(patch.scheduledAt).trim() : "";
    if (!raw) {
      nextScheduledIso = null;
    } else {
      const ms = Date.parse(raw);
      if (!Number.isFinite(ms)) throw new HttpError(400, "Invalid call date & time");
      nextScheduledIso = new Date(ms).toISOString();
    }
  }

  const prevStatus = String(existing.status || "scheduled") as ScheduledCallStatus;
  const nextStatus =
    patch.status && VALID_CALL_STATUSES.has(patch.status)
      ? patch.status
      : prevStatus;
  const nextDuration =
    patch.durationMinutes !== undefined
      ? Math.max(5, Math.min(180, Math.round(Number(patch.durationMinutes || 15))))
      : Number(existing.duration_minutes || 15);
  const nextReason =
    patch.reason !== undefined
      ? String(patch.reason).trim().slice(0, 500)
      : String(existing.reason || "");
  const nextNotes =
    patch.notes !== undefined
      ? String(patch.notes).trim().slice(0, 2000)
      : String(existing.notes || "");
  const nextPhone =
    patch.customerPhone !== undefined
      ? String(patch.customerPhone).trim().slice(0, 60)
      : String(existing.customer_phone || "");
  const nextName =
    patch.customerName !== undefined
      ? String(patch.customerName).trim().slice(0, 200)
      : String(existing.customer_name || "");
  const nextOrderCode =
    patch.orderCode !== undefined
      ? String(patch.orderCode).trim().slice(0, 60)
      : String(existing.order_code || "");

  // Mandatory cancellation reason validation & audit metadata
  let nextCancelReason = String(existing.cancel_reason || "");
  let nextCancelledBy = String(existing.cancelled_by || "");
  let nextCancelledByName = String(existing.cancelled_by_name || "");
  let nextCancelledByRole = String(existing.cancelled_by_role || "");
  let nextCancelledAt: string | null = existing.cancelled_at
    ? new Date(String(existing.cancelled_at)).toISOString()
    : null;
  let nextCancelReviewedBy = String(existing.cancel_reviewed_by || "");
  let nextCancelReviewedAt: string | null = existing.cancel_reviewed_at
    ? new Date(String(existing.cancel_reviewed_at)).toISOString()
    : null;

  const isCancellingNow = nextStatus === "cancelled" && prevStatus !== "cancelled";
  if (nextStatus === "cancelled") {
    const candidateReason = (
      patch.cancelReason !== undefined ? String(patch.cancelReason) : nextCancelReason
    )
      .trim()
      .slice(0, 1000);
    if (candidateReason.length < 3) {
      throw new HttpError(
        400,
        "Please provide a cancellation reason (at least 3 characters) before cancelling a callback request.",
      );
    }
    nextCancelReason = candidateReason;
    if (isCancellingNow || !nextCancelledBy) {
      nextCancelledBy = u.id;
      nextCancelledByName = u.name || u.email || "Support Agent";
      nextCancelledByRole = u.role || "support_agent";
      nextCancelledAt = new Date().toISOString();
      nextCancelReviewedBy = "";
      nextCancelReviewedAt = null;
    }
    if (patch.markCancelReviewed) {
      nextCancelReviewedBy = u.name || u.email || u.id;
      nextCancelReviewedAt = new Date().toISOString();
    }
  } else if (prevStatus === "cancelled" && nextStatus === "scheduled") {
    // Re-scheduling clears active cancellation fields (history stays in support_events)
    nextCancelReason = "";
    nextCancelledBy = "";
    nextCancelledByName = "";
    nextCancelledByRole = "";
    nextCancelledAt = null;
    nextCancelReviewedBy = "";
    nextCancelReviewedAt = null;
  }

  let nextAgentId = existing.assigned_agent_id ? String(existing.assigned_agent_id) : null;
  let nextAgentName = String(existing.assigned_agent_name || "");
  if (patch.assignedAgentId !== undefined) {
    if (!manager(u) && patch.assignedAgentId && patch.assignedAgentId !== u.id) {
      throw new HttpError(403, "Manager access required to reassign calls to another agent");
    }
    if (!patch.assignedAgentId) {
      if (!manager(u) && nextAgentId && nextAgentId !== u.id) {
        throw new HttpError(403, "Manager access required to unassign another agent's call");
      }
      nextAgentId = null;
      nextAgentName = "";
    } else {
      const ag = await db
        .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
        .bind(patch.assignedAgentId)
        .first<{ user_id: string; name: string }>()
        .catch(() => null);
      if (ag) {
        nextAgentId = ag.user_id;
        nextAgentName = ag.name;
      }
    }
  } else if (!nextAgentId && patch.scheduledAt && nextStatus === "scheduled") {
    // When an agent sets a timing on an unassigned AI-scheduled callback, assign them automatically
    const selfAg = await db
      .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
      .bind(u.id)
      .first<{ user_id: string; name: string }>()
      .catch(() => null);
    if (selfAg) {
      nextAgentId = selfAg.user_id;
      nextAgentName = selfAg.name;
    }
  }

  const completedAt =
    nextStatus === "completed"
      ? existing.completed_at
        ? new Date(String(existing.completed_at)).toISOString()
        : new Date().toISOString()
      : null;

  const ticketId = existing.ticket_id ? String(existing.ticket_id) : null;

  await db.transaction(async (sql) => {
    await sql`
      UPDATE support_scheduled_calls
      SET scheduled_at = ${nextScheduledIso}::timestamptz,
          duration_minutes = ${nextDuration},
          status = ${nextStatus},
          reason = ${nextReason},
          notes = ${nextNotes},
          customer_phone = ${nextPhone},
          customer_name = ${nextName},
          order_code = ${nextOrderCode},
          assigned_agent_id = ${nextAgentId},
          assigned_agent_name = ${nextAgentName},
          cancel_reason = ${nextCancelReason},
          cancelled_by = ${nextCancelledBy},
          cancelled_by_name = ${nextCancelledByName},
          cancelled_by_role = ${nextCancelledByRole},
          cancelled_at = ${nextCancelledAt}::timestamptz,
          cancel_reviewed_by = ${nextCancelReviewedBy},
          cancel_reviewed_at = ${nextCancelReviewedAt}::timestamptz,
          completed_at = ${completedAt}::timestamptz,
          updated_at = now()
      WHERE id = ${callId}
    `;
    if (ticketId) {
      await sql`UPDATE support_tickets SET updated_at = now(), version = version + 1 WHERE id = ${ticketId}`;
      if (isCancellingNow) {
        // Dismiss any pending callback escalation so it doesn't stay stuck in pending state
        await sql`
          UPDATE support_ai_escalations
          SET status = 'dismissed',
              decline_reason = ${`Callback cancelled by ${nextCancelledByName}: ${nextCancelReason}`.slice(0, 1000)}
          WHERE ticket_id = ${ticketId}
            AND status = 'pending'
            AND action_category = 'arrange_callback'
        `;
      }
      const actionName = patch.markCancelReviewed
        ? "call_cancel_reviewed"
        : nextStatus === "completed"
          ? "call_completed"
          : nextStatus === "cancelled"
            ? "call_cancelled"
            : nextStatus === "missed"
              ? "call_missed"
              : "call_rescheduled";
      await sql`
        INSERT INTO support_events (ticket_id, actor_id, action, details)
        VALUES (${ticketId}, ${u.id}, ${actionName}, ${sql.json({
          callId,
          status: nextStatus,
          scheduledAt: nextScheduledIso,
          notes: nextNotes,
          ...(nextStatus === "cancelled"
            ? {
                cancelReason: nextCancelReason,
                cancelledByName: nextCancelledByName,
                cancelledByRole: nextCancelledByRole,
                cancelledAt: nextCancelledAt,
              }
            : {}),
        })})
      `;
    }
  });

  if (isCancellingNow) {
    const ticketNumLabel =
      existing.ticket_number != null
        ? ` (#${String(existing.ticket_number).padStart(4, "0")})`
        : "";
    await logActivity(
      getRuntimeEnv().DB,
      "support_calls",
      "call_cancelled",
      `Callback for ${nextName || nextPhone || "Customer"}${ticketNumLabel} cancelled by ${nextCancelledByName} (${nextCancelledByRole.replaceAll("_", " ")}): "${nextCancelReason}"`,
      {
        callId,
        ticketId,
        ticketNumber: existing.ticket_number ?? null,
        customerName: nextName,
        customerPhone: nextPhone,
        orderCode: nextOrderCode,
        cancelReason: nextCancelReason,
        cancelledBy: nextCancelledBy,
        cancelledByName: nextCancelledByName,
        cancelledByRole: nextCancelledByRole,
      },
      "warning",
      { id: u.id, name: nextCancelledByName, role: nextCancelledByRole },
    ).catch(() => null);
  }

  const saved = await db
    .prepare(
      `SELECT sc.*,
              t.ticket_number,
              t.subject AS ticket_subject,
              COALESCE(t.channel, 'email') AS ticket_channel,
              t.status AS ticket_status,
              COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
       WHERE sc.id = ? LIMIT 1`,
    )
    .bind(callId)
    .first<Record<string, unknown>>();

  return mapCallRow(saved || existing);
}

export async function deleteScheduledCall(
  u: DashboardUser,
  callId: string,
): Promise<void> {
  if (!admin(u)) {
    throw new HttpError(403, "Administrator access required to delete a callback entry");
  }
  if (!callId) throw new HttpError(400, "callId is required");
  const db = await operationsDb();
  const existing = await db
    .prepare("SELECT id, ticket_id FROM support_scheduled_calls WHERE id = ? LIMIT 1")
    .bind(callId)
    .first<{ id: string; ticket_id: string | null }>();
  if (!existing) throw new HttpError(404, "Scheduled call not found");
  await db.prepare("DELETE FROM support_scheduled_calls WHERE id = ?").bind(callId).run();
}

/**
 * Automatically schedule a callback entry whenever the AI detects a query needs a
 * callback. Deliberately leaves `scheduled_at = NULL` so the support agent sets
 * their own call timing. Deduplicates both active calls on the ticket and per
 * trigger_message_id so cancelled/completed callbacks for the same message are
 * never recreated.
 */
export async function aiScheduleCallbackForTicket(params: {
  ticketId: string;
  triggerMessageId?: string;
  text?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  orderCode?: string;
  assignedAgentId?: string | null;
  reason?: string;
  referenceNow?: Date;
}): Promise<ScheduledCallItem | null> {
  if (!params.ticketId) return null;
  const db = await operationsDb();
  const triggerMsgId = String(params.triggerMessageId || "").trim().slice(0, 120);

  // 1. Check if this exact customer query message already produced a callback (even if cancelled/completed)
  if (triggerMsgId) {
    const existingForMsg = await db
      .prepare(
        `SELECT id FROM support_scheduled_calls
         WHERE ticket_id = ? AND trigger_message_id = ?
         LIMIT 1`,
      )
      .bind(params.ticketId, triggerMsgId)
      .first<{ id: string }>()
      .catch(() => null);
    if (existingForMsg?.id) return null;
  }

  // 2. Check if an active scheduled call already exists on this ticket
  const activeCall = await db
    .prepare(
      `SELECT id, customer_phone, order_code, customer_name
       FROM support_scheduled_calls
       WHERE ticket_id = ? AND status = 'scheduled'
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(params.ticketId)
    .first<{
      id: string;
      customer_phone: string;
      order_code: string;
      customer_name: string;
    }>()
    .catch(() => null);

  const detectedPhone =
    String(params.customerPhone || "").trim() || extractPhoneFromText(params.text || "");
  const cleanName = String(params.customerName || "").trim().slice(0, 200);
  const cleanOrder = String(params.orderCode || "").trim().slice(0, 60);

  if (activeCall?.id) {
    // Enrich missing phone / order / name on the existing active call without duplicating
    const patchPhone = !activeCall.customer_phone && detectedPhone ? detectedPhone.slice(0, 60) : null;
    const patchOrder = !activeCall.order_code && cleanOrder ? cleanOrder : null;
    const patchName = !activeCall.customer_name && cleanName ? cleanName : null;
    if (patchPhone || patchOrder || patchName) {
      await db
        .prepare(
          `UPDATE support_scheduled_calls
           SET customer_phone = COALESCE(?, customer_phone),
               order_code = COALESCE(?, order_code),
               customer_name = COALESCE(?, customer_name),
               updated_at = now()
           WHERE id = ?`,
        )
        .bind(patchPhone, patchOrder, patchName, activeCall.id)
        .run()
        .catch(() => null);
    }
    return null;
  }

  let agentId = params.assignedAgentId ? String(params.assignedAgentId).trim() : null;
  let agentName = "";
  if (agentId) {
    const ag = await db
      .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
      .bind(agentId)
      .first<{ user_id: string; name: string }>()
      .catch(() => null);
    if (ag) {
      agentName = ag.name;
    } else {
      agentId = null;
    }
  }

  // If the customer mentioned a preferred timing phrase, preserve it in notes for agent reference
  // while still leaving `scheduled_at` NULL so the support agent sets the call time on their own.
  const timingHint = params.text
    ? extractCallbackScheduleHint(params.text, params.referenceNow)
    : null;
  const notes = timingHint
    ? `Customer mentioned timing preference: "${timingHint.matchedPhrase}".`
    : "";

  const reason = (
    String(params.reason || "").trim() ||
    "AI detected that this customer query requires a phone callback."
  ).slice(0, 500);

  const id = `call_${randomUUID()}`;

  await db.transaction(async (sql) => {
    await sql`
      INSERT INTO support_scheduled_calls (
        id, ticket_id, customer_name, customer_phone, customer_email, order_code,
        scheduled_at, duration_minutes, status, reason, notes,
        assigned_agent_id, assigned_agent_name, source, created_by, trigger_message_id
      ) VALUES (
        ${id},
        ${params.ticketId},
        ${cleanName || String(params.customerEmail || "Customer").slice(0, 200)},
        ${detectedPhone.slice(0, 60)},
        ${String(params.customerEmail || "").trim().slice(0, 200)},
        ${cleanOrder},
        NULL,
        15,
        'scheduled',
        ${reason},
        ${notes.slice(0, 2000)},
        ${agentId},
        ${agentName},
        'ai_detected',
        'ai_agent',
        ${triggerMsgId}
      )
    `;
    await sql`
      INSERT INTO support_events (ticket_id, actor_id, action, details)
      VALUES (${params.ticketId}, 'ai_agent', 'call_scheduled', ${sql.json({
        callId: id,
        scheduledAt: null,
        durationMinutes: 15,
        customerPhone: detectedPhone,
        assignedAgentName: agentName,
        reason,
        source: "ai_detected",
        triggerMessageId: triggerMsgId,
      })})
    `;
  });

  const saved = await db
    .prepare(
      `SELECT sc.*,
              t.ticket_number,
              t.subject AS ticket_subject,
              COALESCE(t.channel, 'email') AS ticket_channel,
              t.status AS ticket_status,
              COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
       WHERE sc.id = ? LIMIT 1`,
    )
    .bind(id)
    .first<Record<string, unknown>>()
    .catch(() => null);

  return saved ? mapCallRow(saved) : null;
}

/**
 * Scan open customer tickets and automatically schedule untimed AI callbacks for
 * every query that requests or needs a callback (via pending arrange_callback
 * escalations, Callback Requested tags, or multilingual callback detection on the
 * latest inbound customer query). Respects per-message deduplication so cancelled
 * or completed callbacks for the same message are never re-created.
 */
export async function scanAndScheduleAiCallbacks(
  u?: DashboardUser,
  limit = 60,
): Promise<{ scanned: number; scheduled: number; calls: ScheduledCallItem[] }> {
  const db = await operationsDb();
  const canManage = u ? manager(u) : true;
  const maxRows = Math.max(1, Math.min(150, Math.round(limit)));

  const rows = await db
    .prepare(
      `SELECT t.id AS ticket_id,
              t.subject,
              t.customer_name,
              t.external_username,
              t.customer_email,
              t.associated_phone,
              t.assignee_id,
              t.tags,
              COALESCE(ord.channel_order_id, '') AS order_code,
              COALESCE(ord.customer_phone, '') AS order_phone,
              COALESCE(ord.customer_name, '') AS order_customer_name,
              latest_in.id AS latest_msg_id,
              latest_in.body AS latest_msg_body,
              esc.action_category AS esc_category,
              esc.ai_question_for_admin AS esc_reason,
              esc.trigger_message_id AS esc_msg_id
       FROM support_tickets t
       LEFT JOIN orders ord ON ord.id = t.order_id
       LEFT JOIN LATERAL (
         SELECT sm.id, sm.body
         FROM support_messages sm
         WHERE sm.ticket_id = t.id
           AND sm.direction = 'inbound'
           AND sm.delivery_status <> 'ai_draft'
         ORDER BY sm.created_at DESC, sm.id DESC
         LIMIT 1
       ) latest_in ON TRUE
       LEFT JOIN LATERAL (
         SELECT e.action_category, e.ai_question_for_admin, e.trigger_message_id
         FROM support_ai_escalations e
         WHERE e.ticket_id = t.id
           AND e.status = 'pending'
           AND e.action_category = 'arrange_callback'
         ORDER BY e.created_at DESC
         LIMIT 1
       ) esc ON TRUE
       WHERE t.status <> 'resolved'
         AND NOT EXISTS (
           SELECT 1 FROM support_scheduled_calls sc
           WHERE sc.ticket_id = t.id AND sc.status = 'scheduled'
         )
         ${canManage || !u ? "" : "AND (t.assignee_id = ? OR t.assignee_id IS NULL)"}
       ORDER BY COALESCE(t.last_inbound_at, t.updated_at) DESC
       LIMIT ?`,
    )
    .bind(...(canManage || !u ? [maxRows] : [u.id, maxRows]))
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  const created: ScheduledCallItem[] = [];
  for (const r of rows.results) {
    const ticketId = String(r.ticket_id || "");
    if (!ticketId) continue;

    const latestBody = visibleEmailBody(String(r.latest_msg_body || "")).trim();
    const subjectText = String(r.subject || "").trim();
    const triggerMsgId = String(r.esc_msg_id || r.latest_msg_id || "").trim();
    const hasCallbackEscalation = String(r.esc_category || "") === "arrange_callback";
    const hasCallbackTag = String(r.tags || "").toLowerCase().includes("callback requested");
    const detected = detectCallbackNeeded(latestBody, [subjectText]);

    if (!hasCallbackEscalation && !hasCallbackTag && !detected.needed) {
      continue;
    }

    const reason = hasCallbackEscalation && r.esc_reason
      ? String(r.esc_reason).trim()
      : detected.needed
        ? `AI detected callback request ("${detected.matchedPhrase}"): "${(latestBody || subjectText).slice(0, 220)}"`
        : "Customer requested a callback";

    const scheduled = await aiScheduleCallbackForTicket({
      ticketId,
      triggerMessageId: triggerMsgId,
      text: latestBody || subjectText,
      customerName: String(
        r.customer_name || r.order_customer_name || r.external_username || r.customer_email || "",
      ),
      customerPhone: String(r.associated_phone || r.order_phone || ""),
      customerEmail: String(r.customer_email || ""),
      orderCode: String(r.order_code || ""),
      assignedAgentId: r.assignee_id ? String(r.assignee_id) : null,
      reason,
    }).catch(() => null);

    if (scheduled) {
      created.push(scheduled);
    }
  }

  return {
    scanned: rows.results.length,
    scheduled: created.length,
    calls: created,
  };
}

/**
 * Auto-detect an explicit call timing from an outbound agent/approved reply and
 * either set the timing on an existing untimed active call for that ticket or
 * record a deduplicated `support_scheduled_calls` row (`source = 'ai_detected'`).
 */
export async function autoDetectAndRecordScheduledCall(params: {
  ticketId: string;
  text: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  orderCode?: string;
  assignedAgentId?: string | null;
  reason?: string;
  referenceNow?: Date;
}): Promise<ScheduledCallItem | null> {
  const hint = extractCallbackScheduleHint(params.text, params.referenceNow);
  if (!hint || !params.ticketId) return null;

  const db = await operationsDb();

  // If an active untimed AI-scheduled call already exists for this ticket, set its timing
  const untimedExisting = await db
    .prepare(
      `SELECT id FROM support_scheduled_calls
       WHERE ticket_id = ?
         AND status = 'scheduled'
         AND scheduled_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(params.ticketId)
    .first<{ id: string }>()
    .catch(() => null);

  if (untimedExisting?.id) {
    await db
      .prepare(
        `UPDATE support_scheduled_calls
         SET scheduled_at = ?::timestamptz,
             duration_minutes = ?,
             updated_at = now()
         WHERE id = ?`,
      )
      .bind(hint.scheduledAtIso, hint.durationMinutes, untimedExisting.id)
      .run()
      .catch(() => null);

    const updated = await db
      .prepare(
        `SELECT sc.*,
                t.ticket_number,
                t.subject AS ticket_subject,
                COALESCE(t.channel, 'email') AS ticket_channel,
                t.status AS ticket_status,
                COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
         FROM support_scheduled_calls sc
         LEFT JOIN support_tickets t ON t.id = sc.ticket_id
         LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
         WHERE sc.id = ? LIMIT 1`,
      )
      .bind(untimedExisting.id)
      .first<Record<string, unknown>>()
      .catch(() => null);
    return updated ? mapCallRow(updated) : null;
  }

  // Deduplicate: do not create another scheduled call if one already exists within ±90 minutes
  const existing = await db
    .prepare(
      `SELECT id FROM support_scheduled_calls
       WHERE ticket_id = ?
         AND status = 'scheduled'
         AND scheduled_at IS NOT NULL
         AND ABS(EXTRACT(EPOCH FROM (scheduled_at - ?::timestamptz))) < 5400
       LIMIT 1`,
    )
    .bind(params.ticketId, hint.scheduledAtIso)
    .first<{ id: string }>()
    .catch(() => null);
  if (existing?.id) return null;

  const id = `call_${randomUUID()}`;
  let agentId = params.assignedAgentId || null;
  let agentName = "";
  if (agentId) {
    const ag = await db
      .prepare("SELECT user_id, name FROM support_agents WHERE user_id = ? LIMIT 1")
      .bind(agentId)
      .first<{ user_id: string; name: string }>()
      .catch(() => null);
    if (ag) {
      agentName = ag.name;
    } else {
      agentId = null;
    }
  }

  const reason =
    String(params.reason || "").trim() ||
    `Auto-detected callback timing ("${hint.matchedPhrase}")`;

  await db
    .prepare(
      `INSERT INTO support_scheduled_calls (
         id, ticket_id, customer_name, customer_phone, customer_email, order_code,
         scheduled_at, duration_minutes, status, reason, notes,
         assigned_agent_id, assigned_agent_name, source, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?::timestamptz, ?, 'scheduled', ?, '', ?, ?, 'ai_detected', 'ai_agent')`,
    )
    .bind(
      id,
      params.ticketId,
      String(params.customerName || "").trim().slice(0, 200),
      String(params.customerPhone || "").trim().slice(0, 60),
      String(params.customerEmail || "").trim().slice(0, 200),
      String(params.orderCode || "").trim().slice(0, 60),
      hint.scheduledAtIso,
      hint.durationMinutes,
      reason.slice(0, 500),
      agentId,
      agentName,
    )
    .run()
    .catch(() => null);

  const saved = await db
    .prepare(
      `SELECT sc.*,
              t.ticket_number,
              t.subject AS ticket_subject,
              COALESCE(t.channel, 'email') AS ticket_channel,
              t.status AS ticket_status,
              COALESCE(a.name, sc.assigned_agent_name, '') AS agent_name
       FROM support_scheduled_calls sc
       LEFT JOIN support_tickets t ON t.id = sc.ticket_id
       LEFT JOIN support_agents a ON a.user_id = sc.assigned_agent_id
       WHERE sc.id = ? LIMIT 1`,
    )
    .bind(id)
    .first<Record<string, unknown>>()
    .catch(() => null);

  return saved ? mapCallRow(saved) : null;
}
