import { randomUUID } from "node:crypto";
import type { DashboardUser } from "../auth/access";
import { HttpError } from "../http";
import { manager } from "./access";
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
  scheduledAt: string;
  durationMinutes: number;
  status: ScheduledCallStatus;
  reason: string;
  notes: string;
  assignedAgentId: string | null;
  assignedAgentName: string;
  source: "manual" | "ai_detected";
  createdBy: string;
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
    overdue: number;
    dueToday: number;
    upcoming: number;
    completed: number;
    missed: number;
    cancelled: number;
    unscheduledRequests: number;
  };
  calls: ScheduledCallItem[];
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
    scheduledAt: row.scheduled_at ? new Date(String(row.scheduled_at)).toISOString() : "",
    durationMinutes: Number(row.duration_minutes || 15),
    status,
    reason: String(row.reason || ""),
    notes: String(row.notes || ""),
    assignedAgentId: row.assigned_agent_id ? String(row.assigned_agent_id) : null,
    assignedAgentName: String(row.assigned_agent_name || row.agent_name || ""),
    source: String(row.source || "manual") === "ai_detected" ? "ai_detected" : "manual",
    createdBy: String(row.created_by || ""),
    completedAt: row.completed_at ? new Date(String(row.completed_at)).toISOString() : null,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : "",
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : "",
  };
}

export async function getScheduledCallsQuickCount(
  u: DashboardUser,
): Promise<{ scheduled: number; overdue: number }> {
  const db = await operationsDb();
  const canManage = manager(u);
  const where = canManage
    ? "status = 'scheduled'"
    : "status = 'scheduled' AND (assigned_agent_id = ? OR assigned_agent_id IS NULL)";
  const params = canManage ? [] : [u.id];
  const row = await db
    .prepare(
      `SELECT
         COUNT(*)::int AS scheduled,
         COUNT(*) FILTER (WHERE scheduled_at < now())::int AS overdue
       FROM support_scheduled_calls
       WHERE ${where}`,
    )
    .bind(...params)
    .first<{ scheduled: number; overdue: number }>()
    .catch(() => ({ scheduled: 0, overdue: 0 }));
  return {
    scheduled: Number(row?.scheduled || 0),
    overdue: Number(row?.overdue || 0),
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
         sc.scheduled_at ASC`,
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
    clauses.push("sc.status = 'scheduled' AND sc.scheduled_at < now()");
  } else if (statusFilter === "today") {
    clauses.push(
      "sc.status = 'scheduled' AND (sc.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date",
    );
  } else if (VALID_CALL_STATUSES.has(statusFilter as ScheduledCallStatus)) {
    clauses.push("sc.status = ?");
    params.push(statusFilter);
  }

  if (filters.search?.trim()) {
    const q = `%${filters.search.trim().slice(0, 120)}%`;
    clauses.push(
      "(sc.customer_name ILIKE ? OR sc.customer_phone ILIKE ? OR sc.customer_email ILIKE ? OR sc.order_code ILIKE ? OR sc.reason ILIKE ? OR COALESCE(t.subject, '') ILIKE ? OR COALESCE(t.ticket_number::text, '') ILIKE ?)",
    );
    params.push(q, q, q, q, q, q, q);
  }

  const whereSql = clauses.length ? clauses.join(" AND ") : "TRUE";
  const scopeWhere = canManage
    ? "TRUE"
    : "(assigned_agent_id = ? OR assigned_agent_id IS NULL)";
  const scopeParams = canManage ? [] : [u.id];

  const [callRows, summaryRow, pendingReqRows, agentRows] = await Promise.all([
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
             WHEN sc.status = 'scheduled' AND sc.scheduled_at < now() THEN 0
             WHEN sc.status = 'scheduled' THEN 1
             ELSE 2
           END ASC,
           CASE WHEN sc.status = 'scheduled' THEN sc.scheduled_at ELSE NULL END ASC,
           sc.scheduled_at DESC
         LIMIT 250`,
      )
      .bind(...params)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'scheduled')::int AS total_scheduled,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at < now())::int AS overdue,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND (scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS due_today,
           COUNT(*) FILTER (WHERE status = 'scheduled' AND scheduled_at >= now())::int AS upcoming,
           COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
           COUNT(*) FILTER (WHERE status = 'missed')::int AS missed,
           COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
         FROM support_scheduled_calls
         WHERE ${scopeWhere}`,
      )
      .bind(...scopeParams)
      .first<Record<string, number>>(),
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
             WHERE sc2.ticket_id = t.id AND sc2.status = 'scheduled'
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
      .catch(() => ({ results: [] as Array<{ user_id: string; name: string; email: string; role: string }> })),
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
      overdue: Number(summaryRow?.overdue || 0),
      dueToday: Number(summaryRow?.due_today || 0),
      upcoming: Number(summaryRow?.upcoming || 0),
      completed: Number(summaryRow?.completed || 0),
      missed: Number(summaryRow?.missed || 0),
      cancelled: Number(summaryRow?.cancelled || 0),
      unscheduledRequests: pendingRequests.length,
    },
    calls: callRows.results.map(mapCallRow),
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
    scheduledAt: string;
    durationMinutes?: number;
    reason?: string;
    notes?: string;
    assignedAgentId?: string | null;
    source?: "manual" | "ai_detected";
  },
): Promise<ScheduledCallItem> {
  const scheduledRaw = String(input.scheduledAt || "").trim();
  const parsedMs = Date.parse(scheduledRaw);
  if (!scheduledRaw || !Number.isFinite(parsedMs)) {
    throw new HttpError(400, "Valid call date & time is required");
  }
  const scheduledIso = new Date(parsedMs).toISOString();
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
  let assignedAgentId = input.assignedAgentId ? String(input.assignedAgentId).trim() : null;

  if (ticketId) {
    const tk = await db
      .prepare(
        `SELECT t.id, t.customer_name, t.customer_email, t.associated_phone, t.assignee_id,
                COALESCE(ord.channel_order_id, '') AS order_code,
                COALESCE(ord.customer_phone, '') AS order_phone
         FROM support_tickets t
         LEFT JOIN orders ord ON ord.id = t.order_id
         WHERE t.id = ? LIMIT 1`,
      )
      .bind(ticketId)
      .first<Record<string, unknown>>();
    if (!tk) throw new HttpError(404, "Ticket not found");
    if (!customerName) customerName = String(tk.customer_name || tk.customer_email || "").trim();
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
    scheduledAt?: string;
    durationMinutes?: number;
    status?: ScheduledCallStatus;
    reason?: string;
    notes?: string;
    assignedAgentId?: string | null;
    customerPhone?: string;
    customerName?: string;
    orderCode?: string;
  },
): Promise<ScheduledCallItem> {
  if (!callId) throw new HttpError(400, "callId is required");
  const db = await operationsDb();
  const existing = await db
    .prepare("SELECT * FROM support_scheduled_calls WHERE id = ? LIMIT 1")
    .bind(callId)
    .first<Record<string, unknown>>();
  if (!existing) throw new HttpError(404, "Scheduled call not found");

  if (!manager(u) && existing.assigned_agent_id && String(existing.assigned_agent_id) !== u.id) {
    throw new HttpError(403, "You can only update calls assigned to you");
  }

  let nextScheduledIso = existing.scheduled_at
    ? new Date(String(existing.scheduled_at)).toISOString()
    : new Date().toISOString();
  if (patch.scheduledAt !== undefined) {
    const ms = Date.parse(String(patch.scheduledAt || ""));
    if (!Number.isFinite(ms)) throw new HttpError(400, "Invalid call date & time");
    nextScheduledIso = new Date(ms).toISOString();
  }

  const nextStatus =
    patch.status && VALID_CALL_STATUSES.has(patch.status)
      ? patch.status
      : (String(existing.status || "scheduled") as ScheduledCallStatus);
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

  let nextAgentId = existing.assigned_agent_id ? String(existing.assigned_agent_id) : null;
  let nextAgentName = String(existing.assigned_agent_name || "");
  if (patch.assignedAgentId !== undefined) {
    if (!patch.assignedAgentId) {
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
          completed_at = ${completedAt}::timestamptz,
          updated_at = now()
      WHERE id = ${callId}
    `;
    if (ticketId) {
      await sql`UPDATE support_tickets SET updated_at = now(), version = version + 1 WHERE id = ${ticketId}`;
      const actionName =
        nextStatus === "completed"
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
    .bind(callId)
    .first<Record<string, unknown>>();

  return mapCallRow(saved || existing);
}

export async function deleteScheduledCall(
  u: DashboardUser,
  callId: string,
): Promise<void> {
  if (!callId) throw new HttpError(400, "callId is required");
  const db = await operationsDb();
  const existing = await db
    .prepare("SELECT id, ticket_id, created_by FROM support_scheduled_calls WHERE id = ? LIMIT 1")
    .bind(callId)
    .first<{ id: string; ticket_id: string | null; created_by: string }>();
  if (!existing) throw new HttpError(404, "Scheduled call not found");
  if (!manager(u) && existing.created_by !== u.id) {
    throw new HttpError(403, "Manager access required to remove this call");
  }
  await db.prepare("DELETE FROM support_scheduled_calls WHERE id = ?").bind(callId).run();
}

/**
 * Auto-detect an explicit call timing from an inbound/outbound ticket message and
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
  // Deduplicate: do not create another scheduled call if one already exists within ±90 minutes
  const existing = await db
    .prepare(
      `SELECT id FROM support_scheduled_calls
       WHERE ticket_id = ?
         AND status = 'scheduled'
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
