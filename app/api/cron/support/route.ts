import { withRequestDatabase } from "../../../../lib/database";
import { errorResponse as requestErrorResponse } from "../../../../lib/http";
import { timingSafeEqual } from "node:crypto";
import { runSupport } from "../../../../lib/operations/gmail";
import { syncMetaInboxes, flushMetaOutbox } from "../../../../lib/operations/meta";
import { syncAndModerateSocialComments } from "../../../../lib/operations/social-comments";
import { autoLinkTicketsToOrders, syncRecentShopifyFulfillmentsToOrders } from "../../../../lib/operations/rag";
import { syncVelocityStatusesForOpenOrders } from "../../../../lib/operations/velocity";
import { autoDraftPendingInboundTickets } from "../../../../lib/operations/ai-agent";
import { scanAndScheduleAiCallbacks } from "../../../../lib/operations/scheduled-calls";
import { errorResponse } from "../../../../lib/http";
export const maxDuration = 300;
async function GETHandler(r: Request) {
  const actual = Buffer.from(r.headers.get("authorization") || ""),
    expected = Buffer.from("Bearer " + (process.env.CRON_SECRET || ""));
  if (
    !process.env.CRON_SECRET ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const gmail = await runSupport().catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : "Gmail sync skipped",
    }));
    const meta = await syncMetaInboxes(30).catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : "Meta sync skipped",
    }));
    await flushMetaOutbox().catch(() => null);
    const socialComments = await syncAndModerateSocialComments({
      lookbackDays: 0,
      actorId: "cron",
      analyzeLimit: 25,
    }).catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : "Social comments sync skipped",
    }));
    const shopify = await syncRecentShopifyFulfillmentsToOrders(150).catch(() => null);
    const velocity = await syncVelocityStatusesForOpenOrders({
      limit: 250,
      lookbackDays: 60,
      staleMinutes: 30,
      batchDelayMs: 650,
    }).catch(() => null);
    const linked = await autoLinkTicketsToOrders(80).catch(() => null);
    const ai = await autoDraftPendingInboundTickets(15).catch(() => null);
    const aiCallbacks = await scanAndScheduleAiCallbacks(undefined, 60).catch(() => null);
    const hasMore = Boolean(
      gmail && typeof gmail === "object" && "hasMore" in gmail && gmail.hasMore,
    );
    return Response.json({
      ok: true,
      hasMore,
      gmail,
      meta,
      socialComments,
      shopify,
      velocity,
      linked,
      ai,
      aiCallbacks,
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function GET(...args: Parameters<typeof GETHandler>) {
  try { return await withRequestDatabase(() => GETHandler(...args), 270000); }
  catch (error) { return requestErrorResponse(error); }
}
