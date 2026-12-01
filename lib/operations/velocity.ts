import { operationsDb } from "./schema";
import { expandOrderCodeVariants } from "./sla";

export const VELOCITY_DEFAULT_BASE_URL = "https://shazam.velocity.in";

export function isVelocityConfigured(): boolean {
  return Boolean((process.env.VELOCITY_API_KEY || "").trim());
}

export function getVelocityConfig(): { apiKey: string; baseUrl: string } | null {
  const apiKey = (process.env.VELOCITY_API_KEY || "").trim();
  if (!apiKey) return null;
  const baseUrl = (process.env.VELOCITY_BASE_URL || VELOCITY_DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  return { apiKey, baseUrl };
}

function str(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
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

export function isVelocityShipment(params: {
  awb?: string;
  trackingUrl?: string;
  rawJson?: unknown;
  courier?: string;
}): boolean {
  const awb = str(params.awb).toUpperCase();
  const url = str(params.trackingUrl).toLowerCase();
  const courier = str(params.courier).toLowerCase();
  if (url.includes("velocityshipping") || url.includes("velocity.in")) return true;
  if (courier.includes("velocity")) return true;
  if (/VEY$/i.test(awb) || /^VETP/i.test(awb)) return true;
  const raw = parseJsonObject(params.rawJson);
  if (str(raw.fulfillment_provider).toLowerCase() === "velocity") return true;
  const rawUrl = str(raw.shopify_tracking_url || raw.tracking_url || raw.track_url).toLowerCase();
  if (rawUrl.includes("velocityshipping") || rawUrl.includes("velocity.in")) return true;
  return false;
}

/**
 * Canonical Velocity status mapper (aligned with Shiprocket Live Sync `lib/velocity.ts`)
 * so `orders.status` stays 100% consistent across both dashboards sharing the Postgres DB.
 */
export function mapVelocityStatus(
  statusRaw: unknown,
  subStatusRaw?: unknown,
  hasAwb = false,
): string {
  const s = str(statusRaw).toLowerCase().replace(/[\s-]+/g, "_");
  const sub = str(subStatusRaw).toLowerCase().replace(/[\s-]+/g, "_");
  const effective = s || sub;

  switch (effective) {
    case "delivered":
    case "delivered_to_customer":
      return "DELIVERED";
    case "out_for_delivery":
    case "ofd":
      return "OUT FOR DELIVERY";
    case "ndr_raised":
    case "need_attention":
    case "reattempt_delivery":
    case "undelivered":
    case "delivery_failed":
    case "attempted_delivery":
      return "UNDELIVERED";
    case "rto_delivered":
    case "return_delivered":
    case "rtd":
      return "RTO DELIVERED";
    case "rto_in_transit":
    case "rto_out_for_delivery":
    case "rto_arrived_at_destination_center":
    case "rto_need_attention":
      return "RTO IN TRANSIT";
    case "rto_initiated":
    case "rto_cancelled":
    case "rto_lost":
    case "rto":
      return "RTO INITIATED";
    case "in_transit":
    case "shipped":
    case "picked_up":
    case "reached_at_destination_hub":
      return "IN TRANSIT";
    case "pickup_scheduled":
    case "out_for_pickup":
      return "PICKUP SCHEDULED";
    case "not_picked":
    case "pickup_exception":
    case "pickup_error":
      return "PICKUP EXCEPTION";
    case "ready_for_pickup":
    case "ready_to_ship":
    case "manifest_generated":
      return "READY TO SHIP";
    case "processing":
      return hasAwb ? "AWB ASSIGNED" : "PROCESSING";
    case "pending":
    case "new":
      return "NEW";
    case "cancelled":
    case "canceled":
    case "rejected":
      return "CANCELED";
    case "lost":
    case "damaged":
      return "LOST";
    case "externally_fulfilled":
    case "self_fulfilled":
      return "SELF FULFILLED";
    default: {
      if (effective.includes("rto") && effective.includes("deliver")) return "RTO DELIVERED";
      if (effective.includes("rto") && effective.includes("transit")) return "RTO IN TRANSIT";
      if (effective.startsWith("rto") || effective.includes("return_to_origin")) return "RTO INITIATED";
      if (effective.includes("deliver") && !effective.includes("undeliver") && !effective.includes("out")) {
        return "DELIVERED";
      }
      if (effective.includes("out_for_delivery") || effective.includes("ofd")) {
        return "OUT FOR DELIVERY";
      }
      if (effective.includes("ndr") || effective.includes("undeliver") || effective.includes("reattempt")) {
        return "UNDELIVERED";
      }
      if (effective.includes("transit") || effective.includes("shipped") || effective.includes("picked")) {
        return "IN TRANSIT";
      }
      return effective
        ? effective.replace(/_/g, " ").toUpperCase()
        : hasAwb
          ? "AWB ASSIGNED"
          : "NEW";
    }
  }
}

export function normalizeVelocityDate(raw: unknown): string {
  const s = str(raw);
  if (!s || s.startsWith("0000-00-00")) return "";
  // Convert "YYYY-MM-DD HH:MM:SS" (Velocity IST timestamp) to ISO with +05:30
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?$/.test(s)) {
    const withSec = s.length === 16 ? `${s}:00` : s;
    return `${withSec.replace(" ", "T")}+05:30`;
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return "";
  return s;
}

function timestampMs(raw: string): number {
  const normalized = normalizeVelocityDate(raw);
  if (!normalized) return 0;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Strictly READ-ONLY Velocity API request helper with polite retry backoff
 * for transient 403/429/5xx responses.
 */
async function velocityReadRequest<T>(
  path: "/custom/api/v1/order-tracking" | "/custom/api/v1/shipments",
  body: Record<string, unknown>,
  timeoutMs = 20000,
): Promise<T | null> {
  const cfg = getVelocityConfig();
  if (!cfg) return null;
  const url = `${cfg.baseUrl}${path}`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as T | null;
        return json && typeof json === "object" ? json : null;
      }
      if ([403, 429, 502, 503, 504].includes(res.status) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 750 * attempt));
        continue;
      }
      return null;
    } catch {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
      return null;
    }
  }
  return null;
}

export type ParsedVelocityTracking = {
  awb: string;
  rawStatus: string;
  status: string;
  pickupDate: string;
  deliveredDate: string;
  rtoDeliveredDate: string;
  etd: string;
  currentLocation: string;
  lastScanAt: string;
  lastActivity: string;
  ndrReason: string;
  courier: string;
  trackingUrl: string;
  activities: Array<{ date: string; status: string; activity: string; location: string }>;
};

export function parseVelocityTrackingEntry(
  awb: string,
  entry: unknown,
): ParsedVelocityTracking | null {
  if (!entry || typeof entry !== "object") return null;
  const rec = entry as Record<string, unknown>;
  const td =
    rec.tracking_data && typeof rec.tracking_data === "object"
      ? (rec.tracking_data as Record<string, unknown>)
      : null;
  if (!td) return null;

  const trackHead =
    Array.isArray(td.shipment_track) && td.shipment_track[0] && typeof td.shipment_track[0] === "object"
      ? (td.shipment_track[0] as Record<string, unknown>)
      : null;
  const rawActivities = Array.isArray(td.shipment_track_activities)
    ? (td.shipment_track_activities as Array<Record<string, unknown>>)
    : [];

  const rawStatus = str(td.shipment_status || trackHead?.current_status);
  if (!rawStatus && !trackHead && rawActivities.length === 0) return null;

  const activities = rawActivities
    .map((a) => ({
      date: str(a.date || a.event_date_time || a.updated_at),
      status: str(a.status),
      activity: str(a.activity || a.description || a.status),
      location: str(a.location || a.last_location),
      _ms: timestampMs(str(a.date || a.event_date_time || a.updated_at)),
    }))
    .sort((a, b) => b._ms - a._ms)
    .map(({ date, status, activity, location }) => ({
      date,
      status,
      activity,
      location,
    }));

  const status = mapVelocityStatus(rawStatus, "", Boolean(awb));
  let pickupDate = normalizeVelocityDate(trackHead?.pickup_date);
  if (!pickupDate) {
    // Fallback: earliest pickup scan in activities
    for (let i = activities.length - 1; i >= 0; i--) {
      const txt = `${activities[i].status} ${activities[i].activity}`.toLowerCase();
      if (/picked[\s_-]*up|pickup[\s_-]*done|in[\s_-]*transit|manifest/.test(txt)) {
        const d = normalizeVelocityDate(activities[i].date);
        if (d) {
          pickupDate = d;
          break;
        }
      }
    }
  }

  let deliveredDate = "";
  if (status === "DELIVERED") {
    deliveredDate = normalizeVelocityDate(trackHead?.delivered_date);
    if (!deliveredDate && activities[0]?.date) {
      deliveredDate = normalizeVelocityDate(activities[0].date);
    }
  }

  let rtoDeliveredDate = "";
  if (status === "RTO DELIVERED") {
    const rtoAct = activities.find((a) =>
      /return[\s_-]*to[\s_-]*(?:seller|origin).*deliver|rto.*deliver|\brtd\b/i.test(
        `${a.status} ${a.activity}`,
      ),
    );
    rtoDeliveredDate = normalizeVelocityDate(rtoAct?.date || activities[0]?.date);
  }

  const latestScan = activities[0];
  const lastScanAt = normalizeVelocityDate(latestScan?.date);
  const currentLocation = str(latestScan?.location || trackHead?.destination);
  const lastActivity = str(latestScan?.activity || latestScan?.status);
  const etd = str(td.estimated_delivery_date || td.original_edd || trackHead?.edd);

  let ndrReason = "";
  if (status === "UNDELIVERED" || status.startsWith("RTO")) {
    const ndrAct = activities.find((a) =>
      /ndr|not[\s_-]*deliver|undeliver|refus|cancel|uncontact|unavailable|address/i.test(
        `${a.status} ${a.activity}`,
      ),
    );
    if (ndrAct?.activity) ndrReason = ndrAct.activity;
  }

  const courier = str(trackHead?.courier_name || td.courier_name);
  const cleanAwb = str(trackHead?.awb_code || awb);

  return {
    awb: cleanAwb,
    rawStatus,
    status,
    pickupDate,
    deliveredDate,
    rtoDeliveredDate,
    etd,
    currentLocation,
    lastScanAt,
    lastActivity,
    ndrReason,
    courier,
    trackingUrl: cleanAwb
      ? `https://www.velocityshipping.in/track/${encodeURIComponent(cleanAwb)}`
      : "",
    activities: activities.slice(0, 20),
  };
}

/**
 * Batch-fetch live tracking statuses from Velocity (`POST /custom/api/v1/order-tracking`),
 * up to 50 AWBs per request. Strictly READ-ONLY.
 */
export async function fetchVelocityOrderTrackingBatch(
  awbs: string[],
): Promise<Map<string, ParsedVelocityTracking>> {
  const out = new Map<string, ParsedVelocityTracking>();
  const cleanAwbs = Array.from(new Set(awbs.map((a) => a.trim()).filter(Boolean))).slice(0, 50);
  if (cleanAwbs.length === 0 || !isVelocityConfigured()) return out;

  const response = await velocityReadRequest<Record<string, unknown>>(
    "/custom/api/v1/order-tracking",
    { awbs: cleanAwbs },
  );
  if (!response) return out;

  const resultObj =
    response.result && typeof response.result === "object"
      ? (response.result as Record<string, unknown>)
      : response;

  for (const awb of cleanAwbs) {
    const parsed = parseVelocityTrackingEntry(awb, resultObj[awb]);
    if (parsed) out.set(awb, parsed);
  }
  return out;
}

export async function fetchVelocityShipmentByOrderCode(orderCode: string): Promise<{
  awb: string;
  courier: string;
  status: string;
  rawStatus: string;
  ndrReason: string;
  deliveredAt: string;
  trackingUrl: string;
} | null> {
  const clean = str(orderCode).replace(/^#/, "");
  if (!clean || !isVelocityConfigured()) return null;

  const variants = Array.from(
    new Set(
      expandOrderCodeVariants(clean)
        .slice(0, 3)
        .flatMap((v) => [v, `#${v}`]),
    ),
  );
  const res = await velocityReadRequest<{
    data?: Array<{
      attributes?: {
        tracking_number?: string | null;
        status?: string | null;
        sub_status?: string | null;
        delivered_at?: string | null;
        ndr_reason?: string | null;
        rto_reason?: string | null;
        carrier?: { name?: string | null } | null;
      };
    }>;
  }>("/custom/api/v1/shipments", {
    page: 1,
    per_page: 5,
    order_display_id: variants,
  });

  const attr = res?.data?.[0]?.attributes;
  if (!attr) return null;
  const awb = str(attr.tracking_number);
  const rawStatus = str(attr.status || attr.sub_status);
  const status = mapVelocityStatus(attr.status, attr.sub_status, Boolean(awb));
  const ndrReason = str(attr.ndr_reason || attr.rto_reason).replace(/_/g, " ");
  const deliveredAt = status === "DELIVERED" ? normalizeVelocityDate(attr.delivered_at) : "";
  const courier = str(attr.carrier?.name);

  return {
    awb,
    courier,
    status,
    rawStatus,
    ndrReason,
    deliveredAt,
    trackingUrl: awb ? `https://www.velocityshipping.in/track/${encodeURIComponent(awb)}` : "",
  };
}

async function persistVelocityUpdateToOrderRow(
  orderId: number,
  existingRaw: unknown,
  existingRow: {
    status?: unknown;
    awb?: unknown;
    courier?: unknown;
    shipped_at?: unknown;
    delivered_at?: unknown;
    ndr_reason?: unknown;
  },
  update: {
    awb?: string;
    courier?: string;
    status: string;
    rawStatus: string;
    pickupDate?: string;
    deliveredDate?: string;
    rtoDeliveredDate?: string;
    lastScanAt?: string;
    lastActivity?: string;
    currentLocation?: string;
    etd?: string;
    ndrReason?: string;
    trackingUrl?: string;
  },
): Promise<boolean> {
  const db = await operationsDb();
  const prevRaw = parseJsonObject(existingRaw);
  const nowIso = new Date().toISOString();

  const mergedRaw = JSON.stringify({
    ...prevRaw,
    fulfillment_provider: "velocity",
    velocity_status: update.rawStatus || update.status,
    velocity_synced_at: nowIso,
    ...(update.trackingUrl && !prevRaw.shopify_tracking_url
      ? { shopify_tracking_url: update.trackingUrl }
      : {}),
    ...(update.lastScanAt ? { velocity_last_scan_at: update.lastScanAt } : {}),
    ...(update.lastActivity ? { velocity_last_activity: update.lastActivity } : {}),
    ...(update.currentLocation ? { velocity_last_location: update.currentLocation } : {}),
    ...(update.etd ? { velocity_etd: update.etd } : {}),
    ...(update.rtoDeliveredDate
      ? { velocity_rto_delivered_at: update.rtoDeliveredDate }
      : {}),
  });

  const nextStatus = str(update.status).toUpperCase();
  const prevStatus = str(existingRow.status).toUpperCase();
  const nextDeliveredAt =
    nextStatus === "DELIVERED" ? str(update.deliveredDate) : "";
  const nextShippedAt = str(update.pickupDate);
  const nextNdr = str(update.ndrReason);
  const nextCourier = str(update.courier);
  const nextAwb = str(update.awb);

  await db
    .prepare(
      `UPDATE orders
       SET status = CASE WHEN ? <> '' THEN ? ELSE status END,
           awb = CASE WHEN COALESCE(awb, '') = '' AND ? <> '' THEN ? ELSE awb END,
           courier = CASE WHEN COALESCE(courier, '') IN ('', 'OTHER') AND ? <> '' THEN ? ELSE courier END,
           shipped_at = CASE WHEN COALESCE(shipped_at, '') = '' AND ? <> '' THEN ? ELSE shipped_at END,
           delivered_at = CASE WHEN COALESCE(delivered_at, '') = '' AND ? <> '' THEN ? ELSE delivered_at END,
           ndr_reason = CASE WHEN ? <> '' THEN ? ELSE ndr_reason END,
           raw_json = ?,
           synced_at = now()
       WHERE id = ?`,
    )
    .bind(
      nextStatus,
      nextStatus,
      nextAwb,
      nextAwb,
      nextCourier,
      nextCourier,
      nextShippedAt,
      nextShippedAt,
      nextDeliveredAt,
      nextDeliveredAt,
      nextNdr,
      nextNdr,
      mergedRaw,
      orderId,
    )
    .run();

  return prevStatus !== nextStatus || Boolean(nextDeliveredAt && !str(existingRow.delivered_at));
}

/**
 * Fetch live Velocity tracking for a single order (by AWB or orderCode) and
 * self-heal the local `orders` table with the authoritative Velocity status.
 */
export async function fetchVelocityLiveTracking(params: {
  orderId?: number | null;
  awb?: string;
  orderCode?: string;
  courier?: string;
  preferredUrl?: string;
  existingOrderRow?: Record<string, unknown> | null;
}): Promise<{
  awb: string;
  courier: string;
  orderCode: string;
  status: string;
  trackingUrl: string;
  etd: string;
  currentLocation: string;
  ndrReason: string;
  activities: Array<{ date: string; status: string; activity: string; location: string }>;
  source: "velocity_live";
} | null> {
  if (!isVelocityConfigured()) return null;

  let awb = str(params.awb || params.existingOrderRow?.awb);
  let courier = str(params.courier || params.existingOrderRow?.courier);
  const orderCode = str(params.orderCode || params.existingOrderRow?.channel_order_id);
  let shipmentMeta: Awaited<ReturnType<typeof fetchVelocityShipmentByOrderCode>> = null;

  if (!awb && orderCode) {
    shipmentMeta = await fetchVelocityShipmentByOrderCode(orderCode);
    if (shipmentMeta?.awb) awb = shipmentMeta.awb;
    if (!courier && shipmentMeta?.courier) courier = shipmentMeta.courier;
  }

  let parsed: ParsedVelocityTracking | null = null;
  if (awb) {
    const batch = await fetchVelocityOrderTrackingBatch([awb]);
    parsed = batch.get(awb) || null;
  }

  if (!parsed && !shipmentMeta) return null;

  const finalStatus = parsed?.status || shipmentMeta?.status || "PROCESSING";
  const finalRawStatus = parsed?.rawStatus || shipmentMeta?.rawStatus || finalStatus;
  const finalCourier = parsed?.courier || shipmentMeta?.courier || courier || "Velocity Shipping";
  const finalNdr = shipmentMeta?.ndrReason || parsed?.ndrReason || str(params.existingOrderRow?.ndr_reason);
  const finalUrl =
    str(params.preferredUrl) ||
    parsed?.trackingUrl ||
    shipmentMeta?.trackingUrl ||
    (awb ? `https://www.velocityshipping.in/track/${encodeURIComponent(awb)}` : "");

  const orderId = Number(params.orderId || params.existingOrderRow?.id || 0);
  if (orderId > 0) {
    await persistVelocityUpdateToOrderRow(
      orderId,
      params.existingOrderRow?.raw_json,
      {
        status: params.existingOrderRow?.status,
        awb: params.existingOrderRow?.awb,
        courier: params.existingOrderRow?.courier,
        shipped_at: params.existingOrderRow?.shipped_at,
        delivered_at: params.existingOrderRow?.delivered_at,
        ndr_reason: params.existingOrderRow?.ndr_reason,
      },
      {
        awb,
        courier: finalCourier,
        status: finalStatus,
        rawStatus: finalRawStatus,
        pickupDate: parsed?.pickupDate,
        deliveredDate: parsed?.deliveredDate || shipmentMeta?.deliveredAt,
        rtoDeliveredDate: parsed?.rtoDeliveredDate,
        lastScanAt: parsed?.lastScanAt,
        lastActivity: parsed?.lastActivity,
        currentLocation: parsed?.currentLocation,
        etd: parsed?.etd,
        ndrReason: finalNdr,
        trackingUrl: finalUrl,
      },
    ).catch(() => null);
  }

  return {
    awb,
    courier: finalCourier,
    orderCode,
    status: finalStatus,
    trackingUrl: finalUrl,
    etd: parsed?.etd || "",
    currentLocation: parsed?.currentLocation || "",
    ndrReason: finalNdr,
    activities: parsed?.activities || [],
    source: "velocity_live",
  };
}

export type VelocitySyncSummary = {
  configured: boolean;
  scanned: number;
  batches: number;
  matched: number;
  updated: number;
  deliveredMarked: number;
  rtoDeliveredMarked: number;
  rtoActiveMarked: number;
  undeliveredMarked: number;
  canceledOrLostMarked: number;
};

/**
 * Batch-syncs live Velocity shipment statuses (`POST /custom/api/v1/order-tracking`, 50 AWBs/call)
 * for non-terminal Velocity orders in PostgreSQL, prioritizing unsynced and stalest rows first.
 * Paced politely to stay well within Velocity's AWS WAF 50-requests-per-5-minutes limit.
 */
export async function syncVelocityStatusesForOpenOrders(options?: {
  limit?: number;
  lookbackDays?: number;
  staleMinutes?: number;
  batchDelayMs?: number;
}): Promise<VelocitySyncSummary> {
  const empty: VelocitySyncSummary = {
    configured: isVelocityConfigured(),
    scanned: 0,
    batches: 0,
    matched: 0,
    updated: 0,
    deliveredMarked: 0,
    rtoDeliveredMarked: 0,
    rtoActiveMarked: 0,
    undeliveredMarked: 0,
    canceledOrLostMarked: 0,
  };
  if (!empty.configured) return empty;

  const limit = Math.max(1, Math.min(2500, Math.round(options?.limit ?? 350)));
  const lookbackDays = Math.max(0, Math.min(365, Math.round(options?.lookbackDays ?? 90)));
  const staleMinutes = Math.max(0, Math.round(options?.staleMinutes ?? 30));
  const batchDelayMs = Math.max(0, Math.round(options?.batchDelayMs ?? 650));

  const db = await operationsDb();
  const candidates = await db
    .prepare(
      `SELECT id, channel_order_id, awb, courier, status, shipped_at, delivered_at,
              order_date, ndr_reason, raw_json
       FROM orders
       WHERE COALESCE(awb, '') <> ''
         AND COALESCE(NULLIF(delivered_at, ''), '') = ''
         AND UPPER(TRIM(COALESCE(status, ''))) NOT IN (
           'DELIVERED', 'RTO DELIVERED', 'CANCELED', 'CANCELLED', 'DISPOSED OFF', 'LOST'
         )
         AND (
           COALESCE(raw_json, '') ILIKE '%velocityshipping%'
           OR COALESCE(raw_json, '') ILIKE '%"fulfillment_provider":"velocity"%'
           OR COALESCE(raw_json, '') ILIKE '%"fulfillment_provider": "velocity"%'
           OR awb ILIKE '%VEY'
           OR awb ILIKE 'VETP%'
         )
       ORDER BY id DESC
       LIMIT 3000`,
    )
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  const nowMs = Date.now();
  const lookbackCutoffMs = lookbackDays > 0 ? nowMs - lookbackDays * 86_400_000 : 0;
  const staleCutoffMs = staleMinutes > 0 ? nowMs - staleMinutes * 60_000 : nowMs + 1;

  // Filter by lookback window & staleness, then sort unsynced / oldest-synced first
  const eligible = candidates.results
    .map((row) => {
      const rawObj = parseJsonObject(row.raw_json);
      const syncedAtMs = timestampMs(str(rawObj.velocity_synced_at));
      const orderMs = timestampMs(str(row.shipped_at || row.order_date));
      return { row, syncedAtMs, orderMs };
    })
    .filter(({ syncedAtMs, orderMs }) => {
      if (lookbackCutoffMs > 0 && orderMs > 0 && orderMs < lookbackCutoffMs) return false;
      if (staleMinutes > 0 && syncedAtMs > staleCutoffMs) return false;
      return true;
    })
    .sort((a, b) => a.syncedAtMs - b.syncedAtMs || a.orderMs - b.orderMs)
    .slice(0, limit);

  if (eligible.length === 0) return empty;

  const summary: VelocitySyncSummary = {
    ...empty,
    scanned: eligible.length,
  };

  for (let i = 0; i < eligible.length; i += 50) {
    if (i > 0 && batchDelayMs > 0) {
      await new Promise((r) => setTimeout(r, batchDelayMs));
    }
    const chunk = eligible.slice(i, i + 50);
    const awbs = chunk.map((c) => str(c.row.awb)).filter(Boolean);
    if (awbs.length === 0) continue;

    summary.batches += 1;
    const trackedMap = await fetchVelocityOrderTrackingBatch(awbs);

    for (const { row } of chunk) {
      const awb = str(row.awb);
      const parsed = trackedMap.get(awb);
      if (!parsed) continue;
      summary.matched += 1;

      const prevStatus = str(row.status).toUpperCase();
      const changed = await persistVelocityUpdateToOrderRow(
        Number(row.id),
        row.raw_json,
        {
          status: row.status,
          awb: row.awb,
          courier: row.courier,
          shipped_at: row.shipped_at,
          delivered_at: row.delivered_at,
          ndr_reason: row.ndr_reason,
        },
        {
          awb: parsed.awb,
          courier: parsed.courier,
          status: parsed.status,
          rawStatus: parsed.rawStatus,
          pickupDate: parsed.pickupDate,
          deliveredDate: parsed.deliveredDate,
          rtoDeliveredDate: parsed.rtoDeliveredDate,
          lastScanAt: parsed.lastScanAt,
          lastActivity: parsed.lastActivity,
          currentLocation: parsed.currentLocation,
          etd: parsed.etd,
          ndrReason: parsed.ndrReason,
          trackingUrl: parsed.trackingUrl,
        },
      ).catch(() => false);

      if (changed) {
        summary.updated += 1;
        if (parsed.status === "DELIVERED" && prevStatus !== "DELIVERED") {
          summary.deliveredMarked += 1;
        } else if (parsed.status === "RTO DELIVERED" && prevStatus !== "RTO DELIVERED") {
          summary.rtoDeliveredMarked += 1;
        } else if (
          ["RTO INITIATED", "RTO IN TRANSIT", "RTO NDR"].includes(parsed.status) &&
          prevStatus !== parsed.status
        ) {
          summary.rtoActiveMarked += 1;
        } else if (parsed.status === "UNDELIVERED" && prevStatus !== "UNDELIVERED") {
          summary.undeliveredMarked += 1;
        } else if (
          ["CANCELED", "CANCELLED", "LOST"].includes(parsed.status) &&
          prevStatus !== parsed.status
        ) {
          summary.canceledOrLostMarked += 1;
        }
      }
    }
  }

  return summary;
}
