import { deflateRawSync } from "node:zlib";
import { operationsDb } from "./schema";
import { manager } from "./access";
import { buildCourierTrackingUrl } from "./rag";
import type { DashboardUser } from "../auth/access";

export type DelayedOrderRow = {
  id: number;
  orderCode: string;
  awb: string;
  aggregator: string;
  courier: string;
  rawCourier: string;
  status: string;
  shippedAt: string;
  shippedDateSource: "shipped_at" | "order_date";
  orderDate: string;
  lastUpdatedAt: string;
  daysSinceShipped: number;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  customerCity: string;
  customerState: string;
  paymentMethod: string;
  total: number;
  ndrReason: string;
  ndrAttempts: number;
  delayReason: string;
  trackingUrl: string;
  itemsSummary: string;
  ticketCount: number;
  latestTicketId: string | null;
  latestTicketNumber: number | null;
  latestTicketStatus: string | null;
  latestTicketSubject: string | null;
  escalationNote: string;
};

export type DelayQueryTicketRow = {
  id: string;
  ticketNumber: number;
  channel: string;
  status: string;
  priority: string;
  aiStatus: string;
  subject: string;
  customerName: string;
  customerEmail: string;
  externalUsername: string;
  customerPhone: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
  lastDirection: string;
  lastInboundExcerpt: string;
  orderId: number | null;
  orderCode: string;
  orderStatus: string;
  awb: string;
  aggregator: string;
  courier: string;
  shippedAt: string;
  daysSinceShipped: number | null;
  orderTotal: number;
  ndrReason: string;
  trackingUrl: string;
};

export type DelayedOrdersFilters = {
  minDays?: number;
  lookbackDays?: number; // 0 means all time
  aggregator?: string;
  courier?: string;
  status?: string;
  includeRtoAndLost?: boolean;
  onlyWithTicket?: boolean;
  search?: string;
  ids?: number[];
};

export type DelayedOrdersReport = {
  filters: {
    minDays: number;
    lookbackDays: number;
    aggregator: string;
    courier: string;
    status: string;
    includeRtoAndLost: boolean;
    onlyWithTicket: boolean;
    search: string;
  };
  summary: {
    totalDelayed: number;
    sevenToTenDays: number;
    elevenToFifteenDays: number;
    overFifteenDays: number;
    withCustomerQueries: number;
    totalDelayTickets: number;
    openDelayTickets: number;
    totalCodValue: number;
    totalPrepaidValue: number;
    totalAtRiskValue: number;
    byAggregator: Array<{ name: string; count: number; value: number }>;
    byCourier: Array<{ name: string; count: number; value: number }>;
    byStatus: Array<{ name: string; count: number }>;
    unenrichedSelfFulfilledCount: number;
  };
  filterOptions: {
    aggregators: string[];
    couriers: string[];
    statuses: string[];
  };
  orders: DelayedOrderRow[];
  delayTickets: DelayQueryTicketRow[];
};

const TERMINAL_OR_UNSHIPPED_STATUSES = new Set([
  "DELIVERED",
  "RTO DELIVERED",
  "CANCELED",
  "CANCELLED",
  "DISPOSED OFF",
  "NEW",
  "NEW ORDER",
  "INVOICED",
  "CONFIRMED",
  "SELF FULFILLED",
  "SELF FULFILED",
  "",
]);

const RTO_OR_LOST_STATUSES = new Set([
  "RTO INITIATED",
  "RTO IN TRANSIT",
  "RTO NDR",
  "LOST",
]);

export const DELAY_QUERY_REGEX_SQL =
  "(delay|delayed|late|not received|not yet received|haven't received|havent received|not delivered|undelivered|still waiting|where is my order|when will .* deliver|stuck in transit|in transit for|no update|tracking not updating|ndr|attempted delivery|fake attempt|re-?attempt|delivery issue|parcel not|shipment delay|order not arrived|kab aayega|kab milega|nahi aaya|nahi mila)";

function parseJsonSafe(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function extractTrackingUrlFromRaw(raw: unknown): string {
  const obj = parseJsonSafe(raw);
  const candidates = [
    obj.shopify_tracking_url,
    obj.last_mile_awb_track_url,
    obj.tracking_url,
    obj.track_url,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && /^https?:\/\//i.test(c.trim())) {
      return c.trim();
    }
  }
  return "";
}

export function deriveShippingAggregator(
  courierRaw: string,
  awbRaw: string,
  trackingUrlRaw: string,
  rawJson: unknown,
): string {
  const url = trackingUrlRaw.toLowerCase();
  const courier = courierRaw.toLowerCase();
  const awb = awbRaw.toUpperCase();

  const obj = parseJsonSafe(rawJson);
  if (
    String(obj.fulfillment_provider || "").toLowerCase() === "velocity" ||
    url.includes("velocityshipping") ||
    url.includes("velocity.in") ||
    /VEY$/i.test(awb) ||
    /^VETP/i.test(awb)
  ) {
    return "Velocity Shipping";
  }
  if (url.includes("shiprocket")) return "Shiprocket";
  if (url.includes("shipway")) return "Shipway";
  if (url.includes("pickrr")) return "Pickrr";
  if (url.includes("ithinklogistics")) return "iThink Logistics";
  if (url.includes("nimbuspost")) return "NimbusPost";

  const shipments = Array.isArray(obj.shipments)
    ? (obj.shipments as Array<Record<string, unknown>>)
    : [];
  const srName = String(shipments[0]?.sr_courier_name || "").trim().toUpperCase();
  if (
    (srName && srName !== "OTHER") ||
    /\bds\b|\bsurface\b|\bair\b/i.test(courier)
  ) {
    return "Shiprocket";
  }
  if (obj.shopify_tracking_url || obj.shopify_shipment_status) {
    return "Shopify / Aggregator";
  }
  return "Direct / Unassigned";
}

export function normalizeCourierLabel(raw: string): string {
  const clean = String(raw || "").trim();
  const lower = clean.toLowerCase();
  if (!clean || lower === "other") return "Unknown Courier";
  if (lower.includes("delhivery")) return "Delhivery";
  if (lower.includes("xpressbees")) return "Xpressbees";
  if (lower.includes("shadowfax")) return "Shadowfax";
  if (lower.includes("dtdc")) return "DTDC";
  if (lower.includes("ekart")) return "Ekart";
  if (lower.includes("blue dart") || lower.includes("bluedart")) return "Blue Dart";
  if (lower.includes("ecom")) return "Ecom Express";
  if (lower.includes("india post")) return "India Post";
  if (lower === "ats" || lower.includes("amazon")) return "Amazon Shipping (ATS)";
  return clean;
}

function summarizeProductsJson(productsJson: unknown): string {
  try {
    const arr =
      typeof productsJson === "string"
        ? JSON.parse(productsJson)
        : Array.isArray(productsJson)
          ? productsJson
          : [];
    if (!Array.isArray(arr) || arr.length === 0) return "";
    return arr
      .slice(0, 4)
      .map((item: Record<string, unknown>) => {
        const name = String(item.name || item.title || item.sku || "Item").trim();
        const qty = Number(item.quantity || item.qty || 1);
        return qty > 1 ? `${name} ×${qty}` : name;
      })
      .join("; ");
  } catch {
    return "";
  }
}

function parseTimestampMs(raw: unknown): number | null {
  const s = String(raw || "").trim();
  if (!s || s.startsWith("0000-00-00")) return null;
  // Normalize "YYYY-MM-DD HH:MM:SS" to ISO-compatible string
  const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)
    ? s.replace(" ", "T")
    : s;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function computeDaysSince(isoOrDate: string, nowMs = Date.now()): number | null {
  const ms = parseTimestampMs(isoOrDate);
  if (ms === null) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
}

function buildEscalationNote(row: {
  daysSinceShipped: number;
  status: string;
  ndrReason: string;
  ndrAttempts: number;
  ticketCount: number;
}): string {
  const parts: string[] = [];
  parts.push(`Shipped ${row.daysSinceShipped} days ago — still ${row.status}`);
  if (row.ndrReason) {
    parts.push(`NDR: ${row.ndrReason}${row.ndrAttempts > 0 ? ` (${row.ndrAttempts} attempts)` : ""}`);
  }
  if (row.ticketCount > 0) {
    parts.push("Customer actively following up");
  }
  parts.push("Please prioritize urgent delivery & share live hub update");
  return parts.join(". ");
}

export async function getDelayedShipmentsQuickCount(minDays = 7, lookbackDays = 60): Promise<number> {
  const db = await operationsDb();
  const safeMin = Math.max(1, Math.min(365, Math.round(minDays)));
  const nowMs = Date.now();
  const minCutoffMs = nowMs - safeMin * 86_400_000;
  const maxCutoffMs = lookbackDays > 0 ? nowMs - lookbackDays * 86_400_000 : 0;

  const rows = await db
    .prepare(
      `SELECT status, shipped_at, order_date, created_at, delivered_at, awb
       FROM orders
       WHERE COALESCE(NULLIF(delivered_at, ''), '') = ''
         AND UPPER(TRIM(COALESCE(status, ''))) NOT IN (
           'DELIVERED', 'RTO DELIVERED', 'CANCELED', 'CANCELLED', 'DISPOSED OFF',
           'NEW', 'NEW ORDER', 'INVOICED', 'CONFIRMED', 'SELF FULFILLED', 'SELF FULFILED',
           'RTO INITIATED', 'RTO IN TRANSIT', 'RTO NDR', 'LOST', ''
         )
         AND (COALESCE(shipped_at, '') <> '' OR COALESCE(awb, '') <> '')`,
    )
    .all<{
      status: string;
      shipped_at: string;
      order_date: string;
      created_at: string;
      delivered_at: string;
      awb: string;
    }>()
    .catch(() => ({ results: [] }));

  let count = 0;
  for (const r of rows.results) {
    const ms = parseTimestampMs(r.shipped_at) ?? parseTimestampMs(r.order_date) ?? parseTimestampMs(r.created_at);
    if (ms === null) continue;
    if (ms > minCutoffMs) continue;
    if (maxCutoffMs > 0 && ms < maxCutoffMs) continue;
    count++;
  }
  return count;
}

export async function getDelayedOrdersReport(
  u: DashboardUser,
  rawFilters: DelayedOrdersFilters = {},
): Promise<DelayedOrdersReport> {
  const db = await operationsDb();
  const isManager = manager(u);

  const minDays = Math.max(1, Math.min(365, Number(rawFilters.minDays ?? 7) || 7));
  const lookbackDays =
    rawFilters.lookbackDays === 0
      ? 0
      : Math.max(7, Math.min(365, Number(rawFilters.lookbackDays ?? 60) || 60));
  const aggregatorFilter = String(rawFilters.aggregator || "all").trim();
  const courierFilter = String(rawFilters.courier || "all").trim();
  const statusFilter = String(rawFilters.status || "all").trim().toUpperCase();
  const includeRtoAndLost = Boolean(rawFilters.includeRtoAndLost);
  const onlyWithTicket = Boolean(rawFilters.onlyWithTicket);
  const search = String(rawFilters.search || "").trim().toLowerCase();
  const selectedIdSet =
    Array.isArray(rawFilters.ids) && rawFilters.ids.length > 0
      ? new Set(rawFilters.ids.map((n) => Number(n)).filter((n) => Number.isFinite(n)))
      : null;

  const nowMs = Date.now();
  const minCutoffMs = nowMs - minDays * 86_400_000;
  const maxCutoffMs = lookbackDays > 0 ? nowMs - lookbackDays * 86_400_000 : 0;

  // 1. Fetch all candidate undelivered shipped orders + linked tickets metadata + count of unenriched SELF FULFILLED orders in window
  const [candidateOrdersRes, linkedTicketsRes, unenrichedRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, channel_order_id, status, awb, courier,
                shipped_at, order_date, created_at, updated_at, delivered_at,
                customer_name, customer_email, customer_phone, customer_city, customer_state,
                payment_method, total, ndr_reason, ndr_attempts,
                COALESCE(raw_json, '{}') AS raw_json,
                COALESCE(products_json, '[]') AS products_json
         FROM orders
         WHERE COALESCE(NULLIF(delivered_at, ''), '') = ''
           AND UPPER(TRIM(COALESCE(status, ''))) NOT IN (
             'DELIVERED', 'RTO DELIVERED', 'CANCELED', 'CANCELLED', 'DISPOSED OFF',
             'NEW', 'NEW ORDER', 'INVOICED', 'CONFIRMED', 'SELF FULFILLED', 'SELF FULFILED', ''
           )
           AND (COALESCE(shipped_at, '') <> '' OR COALESCE(awb, '') <> '')
           ${isManager ? "" : "AND id IN (SELECT order_id FROM support_tickets WHERE order_id IS NOT NULL AND assignee_id = ?)"}
         ORDER BY COALESCE(NULLIF(shipped_at, ''), NULLIF(order_date, ''), created_at) ASC
         LIMIT 5000`,
      )
      .bind(...(isManager ? [] : [u.id]))
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT t.id, t.ticket_number, t.order_id, t.status, t.subject, t.updated_at
         FROM support_tickets t
         WHERE t.order_id IS NOT NULL
           ${isManager ? "" : "AND t.assignee_id = ?"}
         ORDER BY t.updated_at DESC`,
      )
      .bind(...(isManager ? [] : [u.id]))
      .all<{
        id: string;
        ticket_number: number;
        order_id: number;
        status: string;
        subject: string;
        updated_at: string;
      }>()
      .catch(() => ({ results: [] })),
    db
      .prepare(
        `SELECT COUNT(*)::int AS count
         FROM orders
         WHERE UPPER(TRIM(COALESCE(status, ''))) IN ('SELF FULFILLED', 'SELF FULFILED')
           AND COALESCE(awb, '') = ''
           AND COALESCE(NULLIF(order_date, ''), created_at) >= ?`,
      )
      .bind(new Date(nowMs - (lookbackDays > 0 ? lookbackDays : 60) * 86_400_000).toISOString().slice(0, 10))
      .first<{ count: number }>()
      .catch(() => ({ count: 0 })),
  ]);

  const ticketsByOrderId = new Map<
    number,
    {
      count: number;
      latestId: string;
      latestNumber: number;
      latestStatus: string;
      latestSubject: string;
    }
  >();
  for (const tk of linkedTicketsRes.results) {
    const oid = Number(tk.order_id);
    if (!Number.isFinite(oid)) continue;
    const prev = ticketsByOrderId.get(oid);
    if (!prev) {
      ticketsByOrderId.set(oid, {
        count: 1,
        latestId: tk.id,
        latestNumber: Number(tk.ticket_number),
        latestStatus: String(tk.status || "open"),
        latestSubject: String(tk.subject || ""),
      });
    } else {
      prev.count += 1;
    }
  }

  // Transform all orders matching the base date + RTO criteria first (so filterOptions reflect all available aggregators/couriers/statuses)
  const baseEligibleOrders: DelayedOrderRow[] = [];
  for (const r of candidateOrdersRes.results) {
    const status = String(r.status || "").trim().toUpperCase();
    if (TERMINAL_OR_UNSHIPPED_STATUSES.has(status)) continue;
    if (!includeRtoAndLost && RTO_OR_LOST_STATUSES.has(status)) continue;

    const rawShippedAt = String(r.shipped_at || "").trim();
    const rawOrderDate = String(r.order_date || "").trim();
    const rawCreatedAt = String(r.created_at || "").trim();
    const shippedMs = parseTimestampMs(rawShippedAt);
    const orderMs = parseTimestampMs(rawOrderDate) ?? parseTimestampMs(rawCreatedAt);
    const effectiveMs = shippedMs ?? orderMs;
    if (effectiveMs === null) continue;
    if (effectiveMs > minCutoffMs) continue;
    if (maxCutoffMs > 0 && effectiveMs < maxCutoffMs) continue;

    const daysSinceShipped = Math.max(0, Math.floor((nowMs - effectiveMs) / 86_400_000));
    if (daysSinceShipped < minDays) continue;

    const orderId = Number(r.id);
    const rawCourier = String(r.courier || "").trim();
    const awb = String(r.awb || "").trim();
    const rawTracking = extractTrackingUrlFromRaw(r.raw_json);
    const trackingUrl =
      rawTracking || (awb ? buildCourierTrackingUrl(rawCourier, awb, "") : "");
    const aggregator = deriveShippingAggregator(rawCourier, awb, trackingUrl, r.raw_json);
    const courier = normalizeCourierLabel(rawCourier);
    const rawObj = parseJsonSafe(r.raw_json);
    const lastUpdatedAt =
      String(rawObj.velocity_last_scan_at || "").trim() ||
      String(rawObj.shopify_fulfillment_updated_at || "").trim() ||
      String(r.updated_at || "").trim();

    const tkMeta = ticketsByOrderId.get(orderId);
    const ndrReason = String(r.ndr_reason || "").trim();
    const ndrAttempts = Number(r.ndr_attempts || 0);
    const delayReason =
      String(rawObj.delay_reason || "").trim() ||
      String(rawObj.velocity_last_activity || "").trim();

    baseEligibleOrders.push({
      id: orderId,
      orderCode: String(r.channel_order_id || `#${orderId}`),
      awb,
      aggregator,
      courier,
      rawCourier,
      status,
      shippedAt: shippedMs !== null ? rawShippedAt : rawOrderDate || rawCreatedAt,
      shippedDateSource: shippedMs !== null ? "shipped_at" : "order_date",
      orderDate: rawOrderDate || rawCreatedAt,
      lastUpdatedAt,
      daysSinceShipped,
      customerName: String(r.customer_name || "").trim(),
      customerPhone: String(r.customer_phone || "").trim(),
      customerEmail: String(r.customer_email || "").trim(),
      customerCity: String(r.customer_city || "").trim(),
      customerState: String(r.customer_state || "").trim(),
      paymentMethod: String(r.payment_method || "").trim(),
      total: Number(r.total || 0),
      ndrReason,
      ndrAttempts,
      delayReason,
      trackingUrl,
      itemsSummary: summarizeProductsJson(r.products_json),
      ticketCount: tkMeta?.count || 0,
      latestTicketId: tkMeta?.latestId || null,
      latestTicketNumber: tkMeta?.latestNumber || null,
      latestTicketStatus: tkMeta?.latestStatus || null,
      latestTicketSubject: tkMeta?.latestSubject || null,
      escalationNote: buildEscalationNote({
        daysSinceShipped,
        status,
        ndrReason,
        ndrAttempts,
        ticketCount: tkMeta?.count || 0,
      }),
    });
  }

  // Sort oldest-shipped (most delayed) first
  baseEligibleOrders.sort((a, b) => b.daysSinceShipped - a.daysSinceShipped || a.id - b.id);

  const aggregatorSet = new Set<string>();
  const courierSet = new Set<string>();
  const statusSet = new Set<string>();
  for (const o of baseEligibleOrders) {
    aggregatorSet.add(o.aggregator);
    courierSet.add(o.courier);
    statusSet.add(o.status);
  }

  // Apply user-selected dimension filters & search
  const filteredOrders = baseEligibleOrders.filter((o) => {
    if (selectedIdSet && !selectedIdSet.has(o.id)) return false;
    if (aggregatorFilter !== "all" && o.aggregator.toLowerCase() !== aggregatorFilter.toLowerCase()) {
      return false;
    }
    if (courierFilter !== "all" && o.courier.toLowerCase() !== courierFilter.toLowerCase()) {
      return false;
    }
    if (statusFilter !== "ALL" && o.status !== statusFilter) {
      return false;
    }
    if (onlyWithTicket && o.ticketCount === 0) {
      return false;
    }
    if (search) {
      const hay = [
        o.orderCode,
        o.awb,
        o.aggregator,
        o.courier,
        o.rawCourier,
        o.status,
        o.customerName,
        o.customerPhone,
        o.customerEmail,
        o.customerCity,
        o.customerState,
        o.ndrReason,
        o.itemsSummary,
        o.latestTicketNumber ? `#${o.latestTicketNumber}` : "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  // 2. Fetch Delay-Related Customer Support Queries (Tickets)
  const delayedOrderIds = new Set(baseEligibleOrders.map((o) => o.id));
  const ticketRows = await db
    .prepare(
      `SELECT t.id, t.ticket_number, t.channel, t.status, t.priority, t.ai_status,
              t.subject, t.customer_name, t.customer_email, t.external_username,
              t.associated_phone, t.created_at, t.updated_at, t.order_id,
              COALESCE(lm.created_at, t.last_inbound_at, t.updated_at) AS last_message_at,
              COALESCE(lm.direction, 'inbound') AS last_direction,
              COALESCE(li.body, '') AS last_inbound_body,
              ord.channel_order_id, ord.status AS order_status, ord.awb, ord.courier,
              ord.shipped_at, ord.order_date, ord.created_at AS order_created_at,
              ord.delivered_at, ord.total AS order_total, ord.ndr_reason,
              ord.customer_phone AS order_customer_phone,
              COALESCE(ord.raw_json, '{}') AS order_raw_json
       FROM support_tickets t
       LEFT JOIN orders ord ON ord.id = t.order_id
       LEFT JOIN LATERAL (
         SELECT direction, created_at
         FROM support_messages sm
         WHERE sm.ticket_id = t.id AND sm.delivery_status <> 'ai_draft'
         ORDER BY sm.created_at DESC, sm.id DESC
         LIMIT 1
       ) lm ON TRUE
       LEFT JOIN LATERAL (
         SELECT body
         FROM support_messages sm2
         WHERE sm2.ticket_id = t.id AND sm2.direction = 'inbound'
         ORDER BY sm2.created_at DESC, sm2.id DESC
         LIMIT 1
       ) li ON TRUE
       WHERE ${isManager ? "TRUE" : "t.assignee_id = ?"}
         AND (
           LOWER(COALESCE(t.subject, '') || ' ' || COALESCE(t.ai_summary, '') || ' ' || COALESCE(li.body, '')) ~* ?
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(COALESCE(t.tags, '[]'::jsonb)) tg
             WHERE LOWER(tg) ~ '(delay|ndr|late|transit|shipping|delivery|tracking)'
           )
           OR (
             ord.id IS NOT NULL
             AND COALESCE(NULLIF(ord.delivered_at, ''), '') = ''
             AND UPPER(TRIM(COALESCE(ord.status, ''))) IN (
               'IN TRANSIT', 'OUT FOR DELIVERY', 'ATTEMPTED DELIVERY', 'FULFILLED',
               'FAILURE', 'NDR', 'RTO INITIATED', 'RTO IN TRANSIT', 'RTO NDR', 'LOST'
             )
           )
         )
       ORDER BY CASE WHEN t.status = 'resolved' THEN 1 ELSE 0 END ASC,
                COALESCE(lm.created_at, t.updated_at) DESC
       LIMIT 250`,
    )
    .bind(...(isManager ? [DELAY_QUERY_REGEX_SQL] : [u.id, DELAY_QUERY_REGEX_SQL]))
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  const delayTickets: DelayQueryTicketRow[] = [];
  for (const r of ticketRows.results) {
    const orderId = r.order_id ? Number(r.order_id) : null;
    const rawCourier = String(r.courier || "").trim();
    const awb = String(r.awb || "").trim();
    const rawTracking = extractTrackingUrlFromRaw(r.order_raw_json);
    const trackingUrl =
      rawTracking || (awb ? buildCourierTrackingUrl(rawCourier, awb, "") : "");
    const shippedIso =
      String(r.shipped_at || "").trim() ||
      String(r.order_date || "").trim() ||
      String(r.order_created_at || "").trim();
    const orderStatus = String(r.order_status || "").trim().toUpperCase();
    const isUndelivered =
      !String(r.delivered_at || "").trim() && !TERMINAL_OR_UNSHIPPED_STATUSES.has(orderStatus);
    const daysSinceShipped =
      orderId && shippedIso && isUndelivered ? computeDaysSince(shippedIso, nowMs) : null;

    // If order is linked and delivered, still keep ticket if the ticket itself explicitly mentions delay/not received
    const orderCode = String(r.channel_order_id || "").trim();
    const aggregator = orderId
      ? deriveShippingAggregator(rawCourier, awb, trackingUrl, r.order_raw_json)
      : "";
    const courier = orderId ? normalizeCourierLabel(rawCourier) : "";

    const item: DelayQueryTicketRow = {
      id: String(r.id),
      ticketNumber: Number(r.ticket_number || 0),
      channel: String(r.channel || "email"),
      status: String(r.status || "open"),
      priority: String(r.priority || "normal"),
      aiStatus: String(r.ai_status || "idle"),
      subject: String(r.subject || "(No subject)"),
      customerName: String(r.customer_name || "").trim(),
      customerEmail: String(r.customer_email || "").trim(),
      externalUsername: String(r.external_username || "").trim(),
      customerPhone: String(r.associated_phone || r.order_customer_phone || "").trim(),
      createdAt: String(r.created_at || ""),
      updatedAt: String(r.updated_at || ""),
      lastMessageAt: String(r.last_message_at || r.updated_at || ""),
      lastDirection: String(r.last_direction || "inbound"),
      lastInboundExcerpt: String(r.last_inbound_body || "").replace(/\s+/g, " ").trim().slice(0, 220),
      orderId,
      orderCode,
      orderStatus,
      awb,
      aggregator,
      courier,
      shippedAt: shippedIso,
      daysSinceShipped:
        orderId && delayedOrderIds.has(orderId) && daysSinceShipped !== null
          ? daysSinceShipped
          : daysSinceShipped,
      orderTotal: Number(r.order_total || 0),
      ndrReason: String(r.ndr_reason || "").trim(),
      trackingUrl,
    };

    if (search) {
      const hay = [
        `#${item.ticketNumber}`,
        item.subject,
        item.customerName,
        item.customerEmail,
        item.externalUsername,
        item.customerPhone,
        item.orderCode,
        item.awb,
        item.aggregator,
        item.courier,
        item.lastInboundExcerpt,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) continue;
    }
    delayTickets.push(item);
  }

  // 3. Summary metrics computed over filteredOrders
  let sevenToTenDays = 0;
  let elevenToFifteenDays = 0;
  let overFifteenDays = 0;
  let withCustomerQueries = 0;
  let totalCodValue = 0;
  let totalPrepaidValue = 0;
  const aggMap = new Map<string, { count: number; value: number }>();
  const courierMap = new Map<string, { count: number; value: number }>();
  const statusMap = new Map<string, number>();

  for (const o of filteredOrders) {
    if (o.daysSinceShipped <= 10) sevenToTenDays++;
    else if (o.daysSinceShipped <= 15) elevenToFifteenDays++;
    else overFifteenDays++;

    if (o.ticketCount > 0) withCustomerQueries++;

    if (/cod/i.test(o.paymentMethod)) totalCodValue += o.total;
    else totalPrepaidValue += o.total;

    const ag = aggMap.get(o.aggregator) || { count: 0, value: 0 };
    ag.count += 1;
    ag.value += o.total;
    aggMap.set(o.aggregator, ag);

    const cr = courierMap.get(o.courier) || { count: 0, value: 0 };
    cr.count += 1;
    cr.value += o.total;
    courierMap.set(o.courier, cr);

    statusMap.set(o.status, (statusMap.get(o.status) || 0) + 1);
  }

  const openDelayTickets = delayTickets.filter((t) => t.status !== "resolved").length;

  return {
    filters: {
      minDays,
      lookbackDays,
      aggregator: aggregatorFilter,
      courier: courierFilter,
      status: statusFilter === "ALL" ? "all" : statusFilter,
      includeRtoAndLost,
      onlyWithTicket,
      search,
    },
    summary: {
      totalDelayed: filteredOrders.length,
      sevenToTenDays,
      elevenToFifteenDays,
      overFifteenDays,
      withCustomerQueries,
      totalDelayTickets: delayTickets.length,
      openDelayTickets,
      totalCodValue: Number(totalCodValue.toFixed(2)),
      totalPrepaidValue: Number(totalPrepaidValue.toFixed(2)),
      totalAtRiskValue: Number((totalCodValue + totalPrepaidValue).toFixed(2)),
      byAggregator: Array.from(aggMap.entries())
        .map(([name, v]) => ({ name, count: v.count, value: Number(v.value.toFixed(2)) }))
        .sort((a, b) => b.count - a.count),
      byCourier: Array.from(courierMap.entries())
        .map(([name, v]) => ({ name, count: v.count, value: Number(v.value.toFixed(2)) }))
        .sort((a, b) => b.count - a.count),
      byStatus: Array.from(statusMap.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      unenrichedSelfFulfilledCount: Number(unenrichedRes?.count || 0),
    },
    filterOptions: {
      aggregators: Array.from(aggregatorSet).sort(),
      couriers: Array.from(courierSet).sort(),
      statuses: Array.from(statusSet).sort(),
    },
    orders: filteredOrders,
    delayTickets,
  };
}

// ---------- SPREADSHEET EXPORT (CSV + ZERO-DEPENDENCY REAL .XLSX WORKBOOK) ----------

const EXPORT_HEADERS = [
  "Order ID",
  "AWB Number",
  "Aggregator",
  "Courier Partner",
  "Current Status",
  "Shipped Date",
  "Days Since Shipped",
  "Order Date",
  "Last Status Update",
  "NDR Reason",
  "NDR Attempts",
  "Customer Name",
  "Customer Phone",
  "Customer Email",
  "City",
  "State",
  "Payment Mode",
  "Order Value (INR)",
  "Items",
  "Support Ticket #",
  "Tracking URL",
  "Escalation Action Requested",
];

function formatDateCell(iso: string): string {
  const ms = parseTimestampMs(iso);
  if (ms === null) return "";
  return new Date(ms).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/** Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) on untrusted string cells. */
export function sanitizeSpreadsheetCell(value: unknown): string {
  const str = String(value ?? "").replace(/\r?\n/g, " ").trim();
  if (!str) return "";
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function orderToExportRow(o: DelayedOrderRow): Array<string | number> {
  return [
    sanitizeSpreadsheetCell(o.orderCode),
    sanitizeSpreadsheetCell(o.awb),
    sanitizeSpreadsheetCell(o.aggregator),
    sanitizeSpreadsheetCell(o.rawCourier || o.courier),
    sanitizeSpreadsheetCell(o.status),
    formatDateCell(o.shippedAt),
    o.daysSinceShipped,
    formatDateCell(o.orderDate),
    formatDateCell(o.lastUpdatedAt),
    sanitizeSpreadsheetCell(o.ndrReason),
    o.ndrAttempts,
    sanitizeSpreadsheetCell(o.customerName),
    sanitizeSpreadsheetCell(o.customerPhone),
    sanitizeSpreadsheetCell(o.customerEmail),
    sanitizeSpreadsheetCell(o.customerCity),
    sanitizeSpreadsheetCell(o.customerState),
    sanitizeSpreadsheetCell(o.paymentMethod),
    Number(o.total.toFixed(2)),
    sanitizeSpreadsheetCell(o.itemsSummary),
    o.latestTicketNumber ? `#${String(o.latestTicketNumber).padStart(4, "0")}` : "",
    sanitizeSpreadsheetCell(o.trackingUrl),
    sanitizeSpreadsheetCell(o.escalationNote),
  ];
}

export function buildDelayedOrdersCsv(orders: DelayedOrderRow[]): string {
  const escapeCsv = (cell: string | number) => {
    const s = String(cell ?? "");
    if (/[",\n\r]/.test(s)) {
      return `"${s.replaceAll('"', '""')}"`;
    }
    return s;
  };
  const lines = [
    EXPORT_HEADERS.map(escapeCsv).join(","),
    ...orders.map((o) => orderToExportRow(o).map(escapeCsv).join(",")),
  ];
  // UTF-8 BOM ensures Excel / Google Sheets render ₹ and Indian names cleanly
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

// --- Minimal standards-compliant OOXML (.xlsx) generator using Node's native zlib ---

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function colIndexToLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml(
  headers: string[],
  rows: Array<Array<string | number>>,
  colWidths: number[],
): string {
  const colsXml = colWidths
    .map(
      (w, idx) =>
        `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`,
    )
    .join("");

  const renderRow = (cells: Array<string | number>, rowNum: number, styleId?: number) => {
    const cellXml = cells
      .map((val, cIdx) => {
        const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
        const styleAttr = styleId ? ` s="${styleId}"` : "";
        if (typeof val === "number" && Number.isFinite(val)) {
          return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
        }
        const safe = escapeXml(String(val ?? ""));
        return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${safe}</t></is></c>`;
      })
      .join("");
    return `<row r="${rowNum}">${cellXml}</row>`;
  };

  const rowsXml = [
    renderRow(headers, 1, 1),
    ...rows.map((r, i) => renderRow(r, i + 2)),
  ].join("");

  const lastCol = colIndexToLetter(Math.max(0, headers.length - 1));
  const lastRow = Math.max(1, rows.length + 1);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
  <autoFilter ref="A1:${lastCol}${lastRow}"/>
</worksheet>`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const rawBuf = Buffer.from(file.content, "utf8");
    const compressed = deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((s, b) => s + b.length, 0);
  const endOfCentral = Buffer.alloc(22);
  endOfCentral.writeUInt32LE(0x06054b50, 0);
  endOfCentral.writeUInt16LE(0, 4);
  endOfCentral.writeUInt16LE(0, 6);
  endOfCentral.writeUInt16LE(files.length, 8);
  endOfCentral.writeUInt16LE(files.length, 10);
  endOfCentral.writeUInt32LE(centralDirSize, 12);
  endOfCentral.writeUInt32LE(offset, 16);
  endOfCentral.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endOfCentral]);
}

export function buildDelayedOrdersXlsx(
  orders: DelayedOrderRow[],
  meta: { minDays: number; aggregator: string; exportedBy: string },
): Buffer {
  const sheet1Rows = orders.map(orderToExportRow);
  const sheet1Widths = [
    16, 22, 20, 20, 20, 14, 18, 14, 18, 28, 13, 22, 16, 26, 16, 16, 14, 18, 34, 16, 42, 48,
  ];
  const sheet1Xml = buildWorksheetXml(EXPORT_HEADERS, sheet1Rows, sheet1Widths);

  // Sheet 2: Aggregator & Courier Summary
  const groupCounts = new Map<string, { aggregator: string; courier: string; count: number; value: number; maxDays: number }>();
  for (const o of orders) {
    const key = `${o.aggregator}||${o.courier}`;
    const curr = groupCounts.get(key) || {
      aggregator: o.aggregator,
      courier: o.courier,
      count: 0,
      value: 0,
      maxDays: 0,
    };
    curr.count += 1;
    curr.value += o.total;
    if (o.daysSinceShipped > curr.maxDays) curr.maxDays = o.daysSinceShipped;
    groupCounts.set(key, curr);
  }
  const summaryRows: Array<Array<string | number>> = Array.from(groupCounts.values())
    .sort((a, b) => b.count - a.count)
    .map((g) => [
      sanitizeSpreadsheetCell(g.aggregator),
      sanitizeSpreadsheetCell(g.courier),
      g.count,
      Number(g.value.toFixed(2)),
      g.maxDays,
    ]);
  summaryRows.push([
    "TOTAL",
    sanitizeSpreadsheetCell(
      `Filter: >= ${meta.minDays} days · Aggregator: ${meta.aggregator} · Exported by ${meta.exportedBy} on ${new Date().toLocaleDateString("en-IN")}`,
    ),
    orders.length,
    Number(orders.reduce((s, o) => s + o.total, 0).toFixed(2)),
    orders.reduce((m, o) => Math.max(m, o.daysSinceShipped), 0),
  ]);
  const sheet2Xml = buildWorksheetXml(
    ["Aggregator", "Courier Partner", "Delayed Orders", "Total Value (INR)", "Max Days Delayed"],
    summaryRows,
    [24, 34, 16, 20, 18],
  );

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Aggregator Escalation Sheet" sheetId="1" r:id="rId1"/>
    <sheet name="Summary by Aggregator" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F2937"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  return buildZipBuffer([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: relsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
  ]);
}
