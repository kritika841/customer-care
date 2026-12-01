import { randomUUID } from "node:crypto";
import { withRequestDatabase } from "../../../lib/database";
import { errorResponse, errorResponse as requestErrorResponse, getTrustedAppOrigin, HttpError } from "../../../lib/http";
import { access, admin, manager } from "../../../lib/operations/access";
import { operationsDb } from "../../../lib/operations/schema";
import {
  supportData,
  mutateSupport,
  refreshAgents,
  searchCustomersAndOrders,
  supportEvent,
  supportInsights,
  ticketAccess,
} from "../../../lib/operations/support";
import { syncMailbox, flushOutbox } from "../../../lib/operations/gmail";
import {
  connectMetaToken,
  listMetaPages,
  syncMetaInboxes,
  flushMetaOutbox,
} from "../../../lib/operations/meta";
import {
  autoLinkTicketsToOrders,
  deleteKnowledgeDocument,
  fetchLiveOrderTrackingInfo,
  listKnowledgeDocuments,
  repairKnowledgeChunkEmbeddings,
  syncRecentShopifyFulfillmentsToOrders,
  syncShopifyFulfillmentsWindow,
  syncStoreKnowledgeToRag,
  upsertKnowledgeDocument,
  type KnowledgeCategory,
} from "../../../lib/operations/rag";
import { getDelayedOrdersReport } from "../../../lib/operations/delayed-orders";
import { syncVelocityStatusesForOpenOrders } from "../../../lib/operations/velocity";
import {
  autoDetectAndRecordScheduledCall,
  createScheduledCall,
  deleteScheduledCall,
  getScheduledCallsReport,
  updateScheduledCall,
  type ScheduledCallStatus,
} from "../../../lib/operations/scheduled-calls";
import {
  autoDraftPendingInboundTickets,
  getAiSettings,
  getAiTokenSpendReport,
  paraphraseDeclineResponse,
  parseAiTokenTraceDetails,
  processAiMemoryCommand,
  recordDeclineAndMaybeLearn,
  rephraseAdminClarification,
  resolveAiEscalationWithAdminAnswer,
  runAiAgentOnTicket,
  simulateAiAgentQuery,
  updateAiSettings,
  type AiOperatingMode,
} from "../../../lib/operations/ai-agent";
import {
  allowEmailDomain,
  listEmailDomainIntelligence,
  restrictEmailDomains,
  scanAndFlagNoResponseDomains,
  unrestrictEmailDomain,
} from "../../../lib/operations/email-domains";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function GETHandler(r: Request) {
  try {
    const u = await access(r, "support");
    const url = new URL(r.url);
    const mode = url.searchParams.get("mode");
    if (mode === "customer_search") {
      if (!manager(u)) {
        const ticketId = (url.searchParams.get("ticketId") || "").trim();
        if (!ticketId) throw new HttpError(403, "Manager access or assigned ticket context required");
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      }
      const results = await searchCustomersAndOrders(url.searchParams.get("q") || "");
      return Response.json({ results });
    }
    if (mode === "track_order") {
      const ticketId = (url.searchParams.get("ticketId") || "").trim();
      if (!manager(u)) {
        if (!ticketId) throw new HttpError(403, "Manager access or assigned ticket context required");
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      }
      const rawOrderId = url.searchParams.get("orderId");
      const parsedOrderId = rawOrderId ? Number(rawOrderId) : null;
      const safeOrderId =
        parsedOrderId !== null && Number.isInteger(parsedOrderId) && parsedOrderId > 0
          ? parsedOrderId
          : null;
      const tracking = await fetchLiveOrderTrackingInfo({
        awb: url.searchParams.get("awb") || undefined,
        orderId: safeOrderId,
        orderCode: url.searchParams.get("orderCode") || undefined,
      });
      if (!tracking) throw new HttpError(404, "No tracking details found for this order");
      return Response.json({ ok: true, tracking });
    }
    if (mode === "insights") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const days = Number(url.searchParams.get("days") || 14);
      return Response.json(await supportInsights(days));
    }
    if (mode === "delayed_orders") {
      const minDays = Number(url.searchParams.get("minDays") || 7);
      const lookbackParam = url.searchParams.get("lookbackDays");
      const lookbackDays =
        lookbackParam === "0" || lookbackParam === "all"
          ? 0
          : Number(lookbackParam || 60);
      const report = await getDelayedOrdersReport(u, {
        minDays,
        lookbackDays,
        aggregator: url.searchParams.get("aggregator") || "all",
        courier: url.searchParams.get("courier") || "all",
        status: url.searchParams.get("status") || "all",
        includeRtoAndLost: url.searchParams.get("includeRtoAndLost") === "1",
        onlyWithTicket: url.searchParams.get("onlyWithTicket") === "1",
        search: url.searchParams.get("q") || "",
      });
      return Response.json({ ok: true, ...report });
    }
    if (mode === "scheduled_calls") {
      const report = await getScheduledCallsReport(u, {
        status: url.searchParams.get("status") || "all",
        search: url.searchParams.get("q") || "",
        assigneeId: url.searchParams.get("assigneeId") || "all",
      });
      return Response.json({ ok: true, ...report });
    }
    if (mode === "token_usage") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const days = Number(url.searchParams.get("days") || 30);
      return Response.json(await getAiTokenSpendReport(days));
    }
    if (mode === "ticket_token_logs") {
      const ticketId = (url.searchParams.get("ticketId") || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      const db = await operationsDb();
      if (!manager(u)) {
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      }
      const rows = await db
        .prepare(
          `SELECT id, ticket_id, message_id, operation_type, provider, model,
                  input_tokens, output_tokens, total_tokens, estimated_cost_usd,
                  actor_id, details, created_at
           FROM support_ai_token_usage
           WHERE ticket_id = ?
           ORDER BY created_at DESC
           LIMIT 60`,
        )
        .bind(ticketId)
        .all<Record<string, unknown>>();
      return Response.json({
        ok: true,
        logs: (rows.results || []).map((row) => ({
          id: String(row.id || ""),
          ticketId: row.ticket_id ? String(row.ticket_id) : null,
          messageId: row.message_id ? String(row.message_id) : null,
          operationType: String(row.operation_type || ""),
          provider: String(row.provider || ""),
          model: String(row.model || ""),
          inputTokens: Number(row.input_tokens || 0),
          outputTokens: Number(row.output_tokens || 0),
          totalTokens: Number(row.total_tokens || 0),
          estimatedCostUsd: Number(row.estimated_cost_usd || 0),
          actorId: String(row.actor_id || ""),
          details: parseAiTokenTraceDetails(row.details),
          createdAt: String(row.created_at || ""),
        })),
      });
    }
    if (mode === "email_domains") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      return Response.json({ ok: true, ...(await listEmailDomainIntelligence()) });
    }
    if (mode === "knowledge") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const category = url.searchParams.get("category") || "all";
      const search = url.searchParams.get("q") || "";
      const db = await operationsDb();
      const [documents, aiSettings, pendingEscalations, aiTimeline] = await Promise.all([
        listKnowledgeDocuments({ category, search }),
        getAiSettings(),
        db
          .prepare(
            `SELECT e.*, t.ticket_number, t.subject, t.customer_name, t.customer_email, t.channel, t.external_username
             FROM support_ai_escalations e
             JOIN support_tickets t ON t.id = e.ticket_id
             WHERE e.status = 'pending'
             ORDER BY e.created_at DESC
             LIMIT 40`,
          )
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Record<string, unknown>[] })),
        db
          .prepare(
            `SELECT
               t.id AS ticket_id,
               t.ticket_number,
               t.subject,
               t.customer_name,
               t.customer_email,
               t.channel,
               t.external_username,
               t.ai_status,
               t.ai_confidence,
               COALESCE(
                 (SELECT LEFT(TRIM(REGEXP_REPLACE(sm_in.body, '<[^>]+>', ' ', 'g')), 500)
                  FROM support_messages sm_in
                  WHERE sm_in.ticket_id = t.id AND sm_in.direction = 'inbound'
                    AND NOT (sm_in.body ~* '^(Facebook created this chat because |Facebook ने यह चैट इसलिए बनाई है क्योंकि |Auto-label added:|Lead stage set to |You are responding to a user comment)')
                  ORDER BY sm_in.created_at DESC LIMIT 1),
                 t.subject
               ) AS customer_query,
               COALESCE(ai_msg.body, '') AS ai_reply_body,
               ai_msg.created_at AS ai_reply_at,
               COALESCE(ai_msg.delivery_status, '') AS ai_delivery_status,
               COALESCE(esc.ai_question_for_admin, '') AS ai_question_for_admin,
               COALESCE(esc.escalation_type, '') AS escalation_type,
               COALESCE(esc.action_category, '') AS action_category,
               COALESCE(esc.status, '') AS escalation_status,
               COALESCE(ai_msg.created_at, esc.created_at, t.updated_at) AS activity_at
             FROM support_tickets t
             LEFT JOIN LATERAL (
               SELECT body, created_at, delivery_status
               FROM support_messages sm
               WHERE sm.ticket_id = t.id
                 AND (sm.delivery_status = 'ai_draft' OR sm.created_by = 'ai_agent')
               ORDER BY sm.created_at DESC LIMIT 1
             ) ai_msg ON TRUE
             LEFT JOIN LATERAL (
               SELECT ai_question_for_admin, escalation_type, action_category, status, created_at
               FROM support_ai_escalations e
               WHERE e.ticket_id = t.id
               ORDER BY e.created_at DESC LIMIT 1
             ) esc ON TRUE
             WHERE ai_msg.body IS NOT NULL OR esc.ai_question_for_admin IS NOT NULL
             ORDER BY COALESCE(ai_msg.created_at, esc.created_at, t.updated_at) DESC
             LIMIT 60`,
          )
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Record<string, unknown>[] })),
      ]);
      return Response.json({
        documents,
        aiSettings,
        pendingEscalations: pendingEscalations.results,
        aiTimeline: aiTimeline.results,
      });
    }
    return Response.json(
      await supportData(
        u,
        url.searchParams.get("ticket") || undefined,
        {
          page: Number(url.searchParams.get("page") || 1),
          queue: url.searchParams.get("queue") || "all",
          channel: url.searchParams.get("channel") || "all",
          search: url.searchParams.get("q") || "",
          sort: url.searchParams.get("sort") || "newest",
        },
      ),
    );
  } catch (e) {
    return errorResponse(e);
  }
}

async function POSTHandler(r: Request) {
  try {
    const u = await access(r, "support");
    const b = await r.json();

    if (b.action === "meta_pages") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      if (b.accessToken && !admin(u)) {
        throw new HttpError(403, "Administrator access required to supply a custom Meta token");
      }
      const pages = await listMetaPages(b.accessToken ? String(b.accessToken) : undefined);
      return Response.json({ ok: true, pages });
    }

    if (b.action === "meta_connect") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      if (b.accessToken && !admin(u)) {
        throw new HttpError(403, "Administrator access required to update Meta token");
      }
      const connected = await connectMetaToken(
        b.accessToken ? String(b.accessToken) : undefined,
        u.id,
        b.pageId ? String(b.pageId) : undefined,
      );
      await syncMetaInboxes(30).catch(() => null);
      const missingNotice = connected.missingPermissions?.length
        ? ` Missing permissions on System Token: ${connected.missingPermissions.join(", ")}.`
        : "";
      const noticeParts = [
        connected.facebookPage?.name
          ? `Connected Facebook Page (${connected.facebookPage.name})`
          : "",
        connected.instagramAccount?.username
          ? `Connected Instagram (${connected.instagramAccount.username})`
          : "",
      ].filter(Boolean);
      return Response.json({
        ok: true,
        ...connected,
        notice: (noticeParts.join(" & ") || "Connected Meta inbox") + "." + missingNotice,
      });
    }

    if (b.action === "team") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      await refreshAgents();
      return Response.json({ ok: true, notice: "Refreshed support team." });
    }

    if (b.action === "ai_run_ticket") {
      const ticketId = String(b.ticketId || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      const db = await operationsDb();
      await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      const result = await runAiAgentOnTicket({
        ticketId,
        actorId: u.id,
        forceCompact: b.forceCompact === true,
      });
      const outcomeLabel =
        result.decision.decision === "auto_reply"
          ? result.safeModeActive
            ? "AI generated a grounded reply draft (Safe Mode: not sent to customer)."
            : "AI queued a grounded reply for customer delivery."
          : result.decision.decision === "human_action_required"
            ? `AI flagged ticket for human action (${result.decision.humanActionCategory || "escalation"}).`
            : "AI requested missing store context from admin.";
      return Response.json({
        ok: true,
        ...result,
        notice: outcomeLabel,
      });
    }

    if (b.action === "ai_batch_triage") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const db = await operationsDb();
      const candidates = await db
        .prepare(
          `SELECT id FROM support_tickets
           WHERE status <> 'resolved'
             AND COALESCE(ai_status, 'idle') = 'idle'
           ORDER BY updated_at DESC
           LIMIT 8`,
        )
        .all<{ id: string }>();
      let drafts = 0;
      let askedAdmin = 0;
      let humanActions = 0;
      const paceMs = Math.max(0, Number(process.env.AI_BATCH_PACE_MS ?? 650));
      for (let idx = 0; idx < candidates.results.length; idx++) {
        if (idx > 0 && paceMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, paceMs));
        }
        const row = candidates.results[idx];
        const res = await runAiAgentOnTicket({
          ticketId: String(row.id),
          actorId: u.id,
        });
        if (res.decision.decision === "auto_reply") drafts++;
        else if (res.decision.decision === "human_action_required") humanActions++;
        else askedAdmin++;
      }
      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      return Response.json({
        ok: true,
        processed: candidates.results.length,
        drafts,
        askedAdmin,
        humanActions,
        notice: `AI Triage processed ${candidates.results.length} ticket(s): ${drafts} prepared, ${askedAdmin} asking for input, ${humanActions} flagged for human action.`,
      });
    }

    if (b.action === "ai_approve_reply") {
      const ticketId = String(b.ticketId || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      const db = await operationsDb();
      await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      const draftRow = await db
        .prepare(
          "SELECT body, resolve_after_send FROM support_messages WHERE ticket_id = ? AND delivery_status = 'ai_draft' ORDER BY created_at DESC LIMIT 1",
        )
        .bind(ticketId)
        .first<{ body?: string; resolve_after_send?: boolean }>();
      const bodyToSend = String(b.proposedReply || draftRow?.body || "").trim();
      if (!bodyToSend) throw new HttpError(400, "No proposed AI reply found to approve");

      const appOrigin = getTrustedAppOrigin(r);
      const replyRes = await mutateSupport(
        {
          action: "reply",
          ticketId,
          version: b.version,
          body: bodyToSend,
          requestKey: String(b.requestKey || randomUUID()),
          resolve: b.resolve !== undefined ? Boolean(b.resolve) : Boolean(draftRow?.resolve_after_send),
        },
        u,
        { appOrigin },
      );

      await db.transaction(async (sql) => {
        await sql`
          UPDATE support_tickets
          SET ai_approval_status = 'approved',
              ai_decline_reason = ''
          WHERE id = ${ticketId}
        `;
        await supportEvent(sql, u.id, ticketId, "ai_reply_approved", {});
      });

      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      const approvedMeta = await db
        .prepare(
          `SELECT t.customer_name, t.customer_email, t.associated_phone, t.assignee_id,
                  COALESCE(ord.channel_order_id, '') AS order_code,
                  COALESCE(ord.customer_phone, '') AS order_phone
           FROM support_tickets t
           LEFT JOIN orders ord ON ord.id = t.order_id
           WHERE t.id = ? LIMIT 1`,
        )
        .bind(ticketId)
        .first<Record<string, unknown>>()
        .catch(() => null);
      await autoDetectAndRecordScheduledCall({
        ticketId,
        text: bodyToSend,
        customerName: String(approvedMeta?.customer_name || ""),
        customerPhone: String(approvedMeta?.associated_phone || approvedMeta?.order_phone || ""),
        customerEmail: String(approvedMeta?.customer_email || ""),
        orderCode: String(approvedMeta?.order_code || ""),
        assignedAgentId: approvedMeta?.assignee_id ? String(approvedMeta.assignee_id) : u.id,
        reason: "Call schedule confirmed in approved response",
      }).catch(() => null);
      return Response.json({
        ...replyRes,
        ok: true,
        notice: "Approved and queued AI response for delivery.",
      });
    }

    if (b.action === "ai_paraphrase_reply") {
      const draftResponse = String(b.draftResponse || b.correctedReply || "").trim();
      if (!draftResponse) {
        throw new HttpError(400, "Tell Satmi AI what to answer first before crafting a reply");
      }
      const ticketId = String(b.ticketId || "").trim();
      let ticketMeta: {
        channel?: string;
        customer_name?: string;
        external_username?: string;
        subject?: string;
        order_id?: number | null;
      } | null = null;
      let recentMessages: Array<{ direction: string; body: string }> = [];
      let linkedOrder: {
        orderCode: string;
        status: string;
        awb?: string;
        courier?: string;
        total?: number;
      } | null = null;
      if (ticketId) {
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
        ticketMeta = await db
          .prepare(
            "SELECT channel, customer_name, external_username, subject, order_id FROM support_tickets WHERE id = ?",
          )
          .bind(ticketId)
          .first<{
            channel?: string;
            customer_name?: string;
            external_username?: string;
            subject?: string;
            order_id?: number | null;
          }>();
        const msgRows = await db
          .prepare(
            `SELECT direction, body
             FROM support_messages
             WHERE ticket_id = ?
               AND direction IN ('inbound', 'outbound')
               AND delivery_status <> 'ai_draft'
             ORDER BY created_at DESC
             LIMIT 6`,
          )
          .bind(ticketId)
          .all<{ direction: string; body: string }>()
          .catch(() => ({ results: [] as Array<{ direction: string; body: string }> }));
        recentMessages = [...(msgRows.results || [])].reverse();
        if (ticketMeta?.order_id) {
          const ordRow = await db
            .prepare(
              "SELECT channel_order_id, status, awb, courier, total FROM orders WHERE id = ?",
            )
            .bind(ticketMeta.order_id)
            .first<{
              channel_order_id?: string;
              status?: string;
              awb?: string;
              courier?: string;
              total?: number | string | null;
            }>()
            .catch(() => null);
          if (ordRow) {
            linkedOrder = {
              orderCode: String(ordRow.channel_order_id || `#${ticketMeta.order_id}`),
              status: String(ordRow.status || ""),
              awb: ordRow.awb ? String(ordRow.awb) : undefined,
              courier: ordRow.courier ? String(ordRow.courier) : undefined,
              total: ordRow.total != null ? Number(ordRow.total) : undefined,
            };
          }
        }
      }
      const latestInboundMsg = [...recentMessages]
        .reverse()
        .find((m) => m.direction === "inbound")?.body;
      const result = await paraphraseDeclineResponse({
        ticketId: ticketId || undefined,
        customerName: String(
          b.customerName || ticketMeta?.customer_name || ticketMeta?.external_username || "Customer",
        ),
        channel: String(b.channel || ticketMeta?.channel || "email"),
        customerQuery: String(b.customerQuery || latestInboundMsg || ticketMeta?.subject || ""),
        proposedReply: b.proposedReply ? String(b.proposedReply) : undefined,
        declineReason: b.declineReason ? String(b.declineReason) : undefined,
        draftResponse,
        recentMessages,
        linkedOrder,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...result,
      });
    }

    if (b.action === "ai_decline_reply") {
      const ticketId = String(b.ticketId || "").trim();
      const declineReason = String(b.declineReason || "").trim();
      const correctedReply = String(b.correctedReply || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      if (!declineReason) throw new HttpError(400, "Please enter a reason for declining");
      if (!correctedReply) throw new HttpError(400, "Please enter the corrected response");

      if (b.saveToMemory === true && !admin(u)) {
        throw new HttpError(403, "Administrator access required to update AI memory");
      }
      const allowMemoryUpdate =
        admin(u) && (b.saveToMemory !== undefined ? Boolean(b.saveToMemory) : true);

      const db = await operationsDb();
      await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));

      const ticketSnapshot = await db
        .prepare(
          `SELECT t.subject,
                  t.version,
                  COALESCE(
                    (SELECT sm.body FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.direction = 'inbound' ORDER BY sm.created_at DESC LIMIT 1),
                    t.subject
                  ) AS latest_query,
                  COALESCE(
                    (SELECT sm_ai.body FROM support_messages sm_ai WHERE sm_ai.ticket_id = t.id AND (sm_ai.delivery_status = 'ai_draft' OR sm_ai.created_by = 'ai_agent') ORDER BY sm_ai.created_at DESC LIMIT 1),
                    ''
                  ) AS proposed_reply
           FROM support_tickets t
           WHERE t.id = ?`,
        )
        .bind(ticketId)
        .first<{ subject?: string; version?: number; latest_query?: string; proposed_reply?: string }>();

      if (!ticketSnapshot || Number(b.version) !== Number(ticketSnapshot.version)) {
        throw new HttpError(
          409,
          "This ticket was updated by another teammate. Refresh before saving or replying.",
        );
      }

      const learningResult = await recordDeclineAndMaybeLearn({
        ticketId,
        customerQuery: String(b.customerQuery || ticketSnapshot?.latest_query || ticketSnapshot?.subject || ""),
        proposedReply: String(b.proposedReply || ticketSnapshot?.proposed_reply || ""),
        declineReason,
        correctedReply,
        saveToMemory: allowMemoryUpdate,
        actorId: u.id,
        actorName: u.name || u.email,
      });

      const appOrigin = getTrustedAppOrigin(r);
      const replyRes = await mutateSupport(
        {
          action: "reply",
          ticketId,
          version: b.version,
          body: correctedReply,
          requestKey: String(b.requestKey || randomUUID()),
          resolve: b.resolve !== false,
        },
        u,
        { appOrigin },
      );

      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      const opsSummary = learningResult.memoryOperations
        .map((op) => `${op.op.toUpperCase()}: ${op.summary}`)
        .join("; ");
      const learnNote = learningResult.learnedToMemory
        ? ` AI Memory updated (${opsSummary || learningResult.memoryTitle}).`
        : !allowMemoryUpdate
          ? " AI Memory was not updated."
          : ` Skipped global AI learning (${learningResult.skipReason || "order-specific query"}).`;

      return Response.json({
        ...replyRes,
        ok: true,
        ...learningResult,
        notice: `Sent response to customer.${learnNote}`,
      });
    }

    if (b.action === "ai_memory_command") {
      if (!admin(u)) throw new HttpError(403, "Administrator access required to update AI memory");
      const instruction = String(b.instruction || "").trim();
      const result = await processAiMemoryCommand({
        instruction,
        actorId: u.id,
        actorName: u.name || u.email,
      });
      return Response.json({
        ok: true,
        ...result,
        notice: result.assistantReply,
      });
    }

    if (b.action === "ai_rephrase_preview") {
      const adminRawAnswer = String(b.adminRawAnswer || "").trim();
      if (!adminRawAnswer) throw new HttpError(400, "Enter your answer for the AI first");
      const ticketId = b.ticketId ? String(b.ticketId).trim() : "";
      if (ticketId) {
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      }
      const preview = await rephraseAdminClarification({
        ticketId: ticketId || undefined,
        escalationId: b.escalationId ? String(b.escalationId) : undefined,
        customerName: b.customerName ? String(b.customerName) : undefined,
        channel: b.channel ? String(b.channel) : undefined,
        customerQuery: String(b.customerQuery || ""),
        aiQuestionForAdmin: b.aiQuestionForAdmin ? String(b.aiQuestionForAdmin) : undefined,
        adminRawAnswer,
      });
      return Response.json({ ok: true, ...preview });
    }

    if (b.action === "ai_resolve_escalation") {
      const ticketId = String(b.ticketId || "").trim();
      const adminRawAnswer = String(b.adminRawAnswer || "").trim();
      if (!ticketId || !adminRawAnswer) {
        throw new HttpError(400, "Ticket ID and admin answer are required");
      }
      const db = await operationsDb();
      await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      const wantsMemorySave = b.saveToMemory === true;
      if (wantsMemorySave && !admin(u)) {
        throw new HttpError(403, "Administrator access required to update AI memory");
      }
      const res = await resolveAiEscalationWithAdminAnswer({
        ticketId,
        escalationId: b.escalationId ? String(b.escalationId) : undefined,
        adminRawAnswer,
        rephrasedCustomerReply: b.rephrasedCustomerReply
          ? String(b.rephrasedCustomerReply)
          : undefined,
        saveToMemory: wantsMemorySave,
        canonicalMemoryTitle: b.canonicalMemoryTitle
          ? String(b.canonicalMemoryTitle)
          : undefined,
        canonicalQuestion: b.canonicalQuestion ? String(b.canonicalQuestion) : undefined,
        canonicalAnswer: b.canonicalAnswer ? String(b.canonicalAnswer) : undefined,
        resolveTicket: b.resolveTicket !== false,
        actorId: u.id,
        actorName: u.name || u.email,
      });
      return Response.json({
        ...res,
        notice: res.savedToMemory
          ? `AI rephrased your answer into the ticket draft and saved the generalized Q&A (${res.chunksIndexed} chunk(s)) to Store RAG Memory.`
          : "AI rephrased your answer into the ticket draft (not saved to global AI memory).",
      });
    }

    if (b.action === "ai_dismiss_escalation") {
      const ticketId = String(b.ticketId || "").trim();
      const escalationId = b.escalationId ? String(b.escalationId).trim() : "";
      if (!ticketId) {
        throw new HttpError(400, "Ticket ID is required");
      }
      const db = await operationsDb();
      await db.transaction(async (sql) => {
        const ticket = await ticketAccess(sql, ticketId, u, true);
        if (escalationId) {
          await sql`
            UPDATE support_ai_escalations
            SET status = 'dismissed', answered_by = ${u.id}, answered_at = NOW()
            WHERE id = ${escalationId} AND ticket_id = ${ticketId} AND status = 'pending'
          `;
        } else {
          await sql`
            UPDATE support_ai_escalations
            SET status = 'dismissed', answered_by = ${u.id}, answered_at = NOW()
            WHERE ticket_id = ${ticketId} AND status = 'pending'
          `;
        }
        const [remaining] = await sql`
          SELECT id FROM support_ai_escalations
          WHERE ticket_id = ${ticketId} AND status = 'pending'
          LIMIT 1
        `;
        if (
          !remaining &&
          (ticket.ai_status === "needs_human_action" ||
            ticket.ai_status === "needs_admin_input")
        ) {
          const [draftMsg] = await sql`
            SELECT id FROM support_messages
            WHERE ticket_id = ${ticketId} AND delivery_status = 'ai_draft'
            LIMIT 1
          `;
          const nextAiStatus = draftMsg ? "draft_ready" : "idle";
          await sql`
            UPDATE support_tickets
            SET ai_status = ${nextAiStatus},
                version = version + 1,
                updated_at = NOW()
            WHERE id = ${ticketId}
          `;
        }
        await supportEvent(sql, u.id, ticketId, "ai_escalation_dismissed", {
          escalationId: escalationId || null,
        });
      });
      return Response.json({
        ok: true,
        notice: "AI escalation alert dismissed.",
      });
    }

    if (b.action === "sync_delayed_orders") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const lookbackDays = Math.max(7, Math.min(180, Number(b.lookbackDays || 45)));
      const maxPages = Math.max(1, Math.min(30, Number(b.maxPages || 20)));
      const velocityLimit = Math.max(50, Math.min(1000, Number(b.velocityLimit || 500)));
      const [shopifyRes, velocityRes, linked] = await Promise.all([
        syncShopifyFulfillmentsWindow(lookbackDays, maxPages),
        syncVelocityStatusesForOpenOrders({
          limit: velocityLimit,
          lookbackDays,
          staleMinutes: 15,
          batchDelayMs: 550,
        }).catch(() => ({
          configured: false,
          scanned: 0,
          batches: 0,
          matched: 0,
          updated: 0,
          deliveredMarked: 0,
          rtoDeliveredMarked: 0,
          rtoActiveMarked: 0,
          undeliveredMarked: 0,
          canceledOrLostMarked: 0,
        })),
        autoLinkTicketsToOrders(150).catch(() => ({ scanned: 0, linked: 0 })),
      ]);
      const parts: string[] = [];
      if (shopifyRes.fetched > 0) {
        parts.push(
          `Shopify: ${shopifyRes.fetched} checked (${shopifyRes.updated} updated, ${shopifyRes.deliveredMarked} delivered)`,
        );
      }
      if (velocityRes.configured) {
        parts.push(
          `Velocity: ${velocityRes.scanned} checked (${velocityRes.updated} updated · ${velocityRes.rtoDeliveredMarked} RTO delivered, ${velocityRes.rtoActiveMarked} RTO active, ${velocityRes.deliveredMarked} delivered)`,
        );
      }
      if (linked.linked > 0) {
        parts.push(`${linked.linked} ticket(s) linked`);
      }
      return Response.json({
        ok: true,
        ...shopifyRes,
        velocity: velocityRes,
        ticketsLinked: linked.linked,
        notice:
          parts.length > 0
            ? `Synced live shipment statuses — ${parts.join(" | ")}.`
            : "Live shipment sync completed (all open orders are up to date).",
      });
    }

    if (b.action === "schedule_call") {
      const call = await createScheduledCall(u, {
        ticketId: b.ticketId ? String(b.ticketId) : null,
        customerName: b.customerName ? String(b.customerName) : "",
        customerPhone: b.customerPhone ? String(b.customerPhone) : "",
        customerEmail: b.customerEmail ? String(b.customerEmail) : "",
        orderCode: b.orderCode ? String(b.orderCode) : "",
        scheduledAt: String(b.scheduledAt || ""),
        durationMinutes: b.durationMinutes != null ? Number(b.durationMinutes) : 15,
        reason: b.reason ? String(b.reason) : "",
        notes: b.notes ? String(b.notes) : "",
        assignedAgentId: b.assignedAgentId ? String(b.assignedAgentId) : null,
        source: "manual",
      });
      return Response.json({
        ok: true,
        call,
        notice: "Call scheduled successfully.",
      });
    }

    if (b.action === "update_scheduled_call") {
      const callId = String(b.callId || "").trim();
      const call = await updateScheduledCall(u, callId, {
        ...(b.scheduledAt !== undefined ? { scheduledAt: String(b.scheduledAt) } : {}),
        ...(b.durationMinutes !== undefined
          ? { durationMinutes: Number(b.durationMinutes) }
          : {}),
        ...(b.status !== undefined
          ? { status: String(b.status) as ScheduledCallStatus }
          : {}),
        ...(b.reason !== undefined ? { reason: String(b.reason) } : {}),
        ...(b.notes !== undefined ? { notes: String(b.notes) } : {}),
        ...(b.assignedAgentId !== undefined
          ? { assignedAgentId: b.assignedAgentId ? String(b.assignedAgentId) : null }
          : {}),
        ...(b.customerPhone !== undefined ? { customerPhone: String(b.customerPhone) } : {}),
        ...(b.customerName !== undefined ? { customerName: String(b.customerName) } : {}),
        ...(b.orderCode !== undefined ? { orderCode: String(b.orderCode) } : {}),
      });
      const statusMsg =
        call.status === "completed"
          ? "Call marked as completed."
          : call.status === "cancelled"
            ? "Scheduled call cancelled."
            : call.status === "missed"
              ? "Call marked as missed."
              : "Call schedule updated.";
      return Response.json({
        ok: true,
        call,
        notice: statusMsg,
      });
    }

    if (b.action === "delete_scheduled_call") {
      const callId = String(b.callId || "").trim();
      await deleteScheduledCall(u, callId);
      return Response.json({
        ok: true,
        notice: "Scheduled call removed.",
      });
    }

    if (b.action === "ai_knowledge_sync") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const syncRes = await syncStoreKnowledgeToRag(u.id);
      const shopifyPart = syncRes.shopifyConfigured
        ? `, ${syncRes.shopifyProductsSynced} Shopify product(s)`
        : "";
      return Response.json({
        ok: true,
        ...syncRes,
        notice: `Synced Store Knowledge to RAG (${syncRes.totalDocuments} documents, ${syncRes.totalChunks} indexed chunks${shopifyPart}).`,
      });
    }

    if (b.action === "ai_knowledge_reembed") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const repairRes = await repairKnowledgeChunkEmbeddings({
        forceAll: b.forceAll === true,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...repairRes,
        notice: `Repaired RAG embeddings (${repairRes.reEmbedded} chunk(s) re-embedded to ${repairRes.targetModel}, ${repairRes.alreadyHealthy} already healthy).`,
      });
    }

    if (b.action === "ai_knowledge_upsert") {
      if (!admin(u)) throw new HttpError(403, "Administrator access required to update AI memory");
      const upserted = await upsertKnowledgeDocument({
        id: b.documentId ? String(b.documentId) : undefined,
        title: String(b.title || ""),
        category: String(b.category || "faq") as KnowledgeCategory,
        content: String(b.content || ""),
        sourceRef: b.sourceRef ? String(b.sourceRef) : undefined,
        isActive: b.isActive !== false,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...upserted,
        notice: `Indexed "${String(b.title || "").trim()}" (${upserted.chunksIndexed} RAG chunk(s)).`,
      });
    }

    if (b.action === "ai_knowledge_delete") {
      if (!admin(u)) throw new HttpError(403, "Administrator access required to update AI memory");
      const docId = String(b.documentId || "").trim();
      if (!docId) throw new HttpError(400, "Document ID is required");
      await deleteKnowledgeDocument(docId);
      return Response.json({ ok: true, notice: "Knowledge document removed from RAG." });
    }

    if (b.action === "email_domains_restrict") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const res = await restrictEmailDomains({
        domains: b.domains ?? b.domain ?? "",
        reason: b.reason ? String(b.reason) : undefined,
        actorId: u.id,
        resolveExistingOpen: Boolean(b.resolveExistingOpen),
      });
      const resolvedPart =
        res.resolvedTicketsCount > 0
          ? ` Resolved ${res.resolvedTicketsCount} open ticket(s) from ${res.addedDomains.join(", ")}.`
          : "";
      return Response.json({
        ok: true,
        ...res,
        notice: `Restricted ${res.addedDomains.length} email domain(s): ${res.addedDomains.join(", ")}.${resolvedPart}`,
      });
    }

    if (b.action === "email_domains_unrestrict") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const res = await unrestrictEmailDomain({
        domain: String(b.domain || ""),
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: `Removed "${res.removedDomain}" from restricted email domains.`,
      });
    }

    if (b.action === "email_domains_allow") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const res = await allowEmailDomain({
        domain: String(b.domain || ""),
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: `Marked "${res.domain}" as an active domain that requires replies.`,
      });
    }

    if (b.action === "email_domains_ai_scan") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const scanRes = await scanAndFlagNoResponseDomains({ actorId: u.id });
      return Response.json({
        ok: true,
        ...scanRes,
        notice:
          scanRes.scannedCount === 0
            ? "All observed non-consumer email domains have already been reviewed."
            : `Scanned ${scanRes.scannedCount} inbox domain(s) and flagged ${scanRes.flaggedCount} no-response domain(s).`,
      });
    }

    if (b.action === "ai_simulate") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const query = String(b.query || "").trim();
      if (!query) throw new HttpError(400, "Enter a test customer query to simulate");
      const sim = await simulateAiAgentQuery({
        query,
        channel: b.channel ? String(b.channel) : "instagram",
        customerEmail: b.customerEmail ? String(b.customerEmail) : undefined,
        customerPhone: b.customerPhone ? String(b.customerPhone) : undefined,
      });
      return Response.json({ ok: true, simulation: sim });
    }

    if (b.action === "nomenclature_update") {
      if (!admin(u)) throw new HttpError(403, "Admin access required to rename ticketing nomenclature");
      const updated = await updateAiSettings(
        {
          ticketLabelSingular:
            b.ticketLabelSingular !== undefined ? String(b.ticketLabelSingular) : undefined,
          ticketLabelPlural:
            b.ticketLabelPlural !== undefined ? String(b.ticketLabelPlural) : undefined,
        },
        u.id,
      );
      return Response.json({
        ok: true,
        aiSettings: updated,
        notice: `Updated nomenclature to "${updated.ticketLabelSingular}" / "${updated.ticketLabelPlural}".`,
      });
    }

    if (b.action === "ai_settings_update") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const updated = await updateAiSettings(
        {
          operatingMode: b.operatingMode as AiOperatingMode | undefined,
          approvalModeEnabled:
            b.approvalModeEnabled !== undefined ? Boolean(b.approvalModeEnabled) : undefined,
          liveOutboundEnabled:
            b.liveOutboundEnabled !== undefined ? Boolean(b.liveOutboundEnabled) : undefined,
          testRecipientAllowlist: b.testRecipientAllowlist as string[] | string | undefined,
          compactionTokenThreshold:
            b.compactionTokenThreshold !== undefined
              ? Number(b.compactionTokenThreshold)
              : undefined,
          autoReplyConfidenceThreshold:
            b.autoReplyConfidenceThreshold !== undefined
              ? Number(b.autoReplyConfidenceThreshold)
              : undefined,
          vipOrderValueThreshold:
            b.vipOrderValueThreshold !== undefined
              ? Number(b.vipOrderValueThreshold)
              : undefined,
          debounceSeconds:
            b.debounceSeconds !== undefined ? Number(b.debounceSeconds) : undefined,
          humanActionPolicies: Array.isArray(b.humanActionPolicies)
            ? b.humanActionPolicies.map((s: unknown) => String(s).trim()).filter(Boolean)
            : typeof b.humanActionPolicies === "string"
              ? b.humanActionPolicies.split(",").map((s: string) => s.trim()).filter(Boolean)
              : undefined,
          brandPersonaPrompt:
            b.brandPersonaPrompt !== undefined ? String(b.brandPersonaPrompt) : undefined,
          ...(admin(u) && b.ticketLabelSingular !== undefined
            ? { ticketLabelSingular: String(b.ticketLabelSingular) }
            : {}),
          ...(admin(u) && b.ticketLabelPlural !== undefined
            ? { ticketLabelPlural: String(b.ticketLabelPlural) }
            : {}),
        },
        u.id,
      );
      const modeDesc = updated.approvalModeEnabled
        ? "Approval Mode ON (Excel Review Table)"
        : updated.envLiveOutboundEnabled
          ? `Auto-Send Mode ON (Confidence ≥ ${Math.round(updated.autoReplyConfidenceThreshold * 100)}%)`
          : `Auto-Send Mode ON in Dashboard (Confidence ≥ ${Math.round(updated.autoReplyConfidenceThreshold * 100)}%; external send held by AI_LIVE_OUTBOUND_ENABLED=false)`;
      return Response.json({
        ok: true,
        aiSettings: updated,
        notice: `Updated AI settings: ${modeDesc}.`,
      });
    }

    if (b.action === "sync") {
      if (manager(u)) {
        await refreshAgents();
      }
      let gmailOk = false;
      try {
        await syncMailbox();
        await flushOutbox();
        gmailOk = true;
      } catch {
        // Gmail may not be connected yet; continue syncing Meta inboxes
      }
      const metaResult = await syncMetaInboxes(30).catch((err) => ({
        imported: 0,
        threadsSynced: 0,
        channels: {} as Record<string, { threads: number; imported: number; error: string }>,
        error: err instanceof Error ? err.message : "Meta sync failed",
      }));
      await flushMetaOutbox().catch(() => null);

      // Enrich recent SELF FULFILLED / Velocity orders via Shopify Admin API + Velocity Tracking API and link unlinked tickets
      const shopifyFulfillments = await syncRecentShopifyFulfillmentsToOrders(120).catch(() => null);
      const velocitySync = await syncVelocityStatusesForOpenOrders({
        limit: 150,
        lookbackDays: 60,
        staleMinutes: 30,
        batchDelayMs: 500,
      }).catch(() => null);
      const linkedTickets = await autoLinkTicketsToOrders(60).catch(() => null);

      // Interactive Sync Now caps synchronous AI auto-drafts at 3 tickets to stay well under Nginx proxy timeouts;
      // background cron handles larger sweeps every 5 minutes.
      await autoDraftPendingInboundTickets(3).catch(() => null);
      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      void shopifyFulfillments;
      void velocitySync;
      void linkedTickets;

      const channelNotes = Object.entries(metaResult.channels || {})
        .filter(([, info]) => Boolean(info.error))
        .map(([ch, info]) => `${ch}: ${info.error}`);

      return Response.json({
        ok: true,
        gmailSynced: gmailOk,
        metaImported: metaResult.imported,
        threadsSynced: metaResult.threadsSynced ?? 0,
        notice: `Synced 30-day DMs & Email (${metaResult.imported} new message${metaResult.imported === 1 ? "" : "s"} across ${metaResult.threadsSynced ?? 0} Meta threads).`,
        ...(channelNotes.length ? { warning: channelNotes.join(" | ") } : {}),
      });
    }

    const appOrigin = getTrustedAppOrigin(r);
    const result = await mutateSupport(b, u, { appOrigin });
    if (b.action === "reply" && b.ticketId && b.body) {
      const db = await operationsDb();
      const tkMeta = await db
        .prepare(
          `SELECT t.customer_name, t.customer_email, t.associated_phone, t.assignee_id,
                  COALESCE(ord.channel_order_id, '') AS order_code,
                  COALESCE(ord.customer_phone, '') AS order_phone
           FROM support_tickets t
           LEFT JOIN orders ord ON ord.id = t.order_id
           WHERE t.id = ? LIMIT 1`,
        )
        .bind(String(b.ticketId))
        .first<Record<string, unknown>>()
        .catch(() => null);
      await autoDetectAndRecordScheduledCall({
        ticketId: String(b.ticketId),
        text: String(b.body),
        customerName: String(tkMeta?.customer_name || ""),
        customerPhone: String(tkMeta?.associated_phone || tkMeta?.order_phone || ""),
        customerEmail: String(tkMeta?.customer_email || ""),
        orderCode: String(tkMeta?.order_code || ""),
        assignedAgentId: tkMeta?.assignee_id ? String(tkMeta.assignee_id) : u.id,
        reason: "Call schedule confirmed in reply",
      }).catch(() => null);
    }
    if (b.action === "reply" || b.action === "retry") {
      try {
        await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
        const msgId = "messageId" in result ? String(result.messageId || "") : "";
        if (msgId) {
          const db = await operationsDb();
          const msgRow = await db
            .prepare(
              `SELECT m.delivery_status, m.last_error, t.channel
               FROM support_messages m
               JOIN support_tickets t ON t.id = m.ticket_id
               WHERE m.id = ?`,
            )
            .bind(msgId)
            .first<{ delivery_status?: string; last_error?: string; channel?: string }>();
          if (msgRow?.delivery_status === "failed") {
            return Response.json({
              ...result,
              deliveryStatus: "failed",
              deliveryError: msgRow.last_error || "Message delivery failed",
            });
          }
          if (msgRow?.delivery_status === "sent") {
            const channelName =
              msgRow.channel === "instagram"
                ? "Instagram DM"
                : msgRow.channel === "facebook"
                  ? "Facebook Messenger"
                  : "Email";
            return Response.json({
              ...result,
              deliveryStatus: "sent",
              notice: `Reply sent to ${channelName}.`,
            });
          }
        }
      } catch {
        return Response.json({
          ...result,
          notice:
            "Reply saved in the outbox and will be delivered on next sync.",
        });
      }
    }
    return Response.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function GET(...args: Parameters<typeof GETHandler>) {
  try { return await withRequestDatabase(() => GETHandler(...args), 35000); }
  catch (error) { return requestErrorResponse(error); }
}

export async function POST(...args: Parameters<typeof POSTHandler>) {
  try { return await withRequestDatabase(() => POSTHandler(...args), 270000); }
  catch (error) { return requestErrorResponse(error); }
}
