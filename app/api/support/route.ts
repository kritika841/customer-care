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
import { syncMailbox, flushOutbox, startGmailBackfill } from "../../../lib/operations/gmail";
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
  inspectTicketOrderSecurity,
  listKnowledgeDocuments,
  repairKnowledgeChunkEmbeddings,
  syncRecentShopifyFulfillmentsToOrders,
  syncShopifyFulfillmentsWindow,
  syncStoreKnowledgeToRag,
  upsertKnowledgeDocument,
  type KnowledgeCategory,
} from "../../../lib/operations/rag";
import {
  buildSafeContactUpdatePolicyReply,
  buildSafeVerificationReply,
  createSecurityReview,
  evaluateMemoryUpdateWithMonitoringAgent,
  evaluateResponseWithMonitoringAgent,
  getSecurityReviewById,
  listSecurityReviews,
  markSecurityReviewDecision,
  unlockTicketSecurity,
} from "../../../lib/operations/security-monitor";
import { getDelayedOrdersReport } from "../../../lib/operations/delayed-orders";
import { syncVelocityStatusesForOpenOrders } from "../../../lib/operations/velocity";
import {
  autoDetectAndRecordScheduledCall,
  createScheduledCall,
  deleteScheduledCall,
  getScheduledCallsReport,
  scanAndScheduleAiCallbacks,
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
import {
  analyzeAndModerateSocialComment,
  analyzePendingSocialComments,
  bulkModerateSocialComments,
  declineSocialCommentDraft,
  deleteSimulatedSocialComments,
  ignoreSocialComment,
  likeSocialComment,
  listSocialComments,
  redraftSocialCommentReply,
  replyToSocialComment,
  revertAllAiHiddenComments,
  setSocialCommentHidden,
  simulateSocialComment,
  syncAndModerateSocialComments,
  updateSocialCommentSettings,
  type AutoHideSensitivity,
  type SocialCommentBulkAction,
  type SocialPlatform,
} from "../../../lib/operations/social-comments";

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
      const rawOrderId = url.searchParams.get("orderId");
      const parsedOrderId = rawOrderId ? Number(rawOrderId) : null;
      const safeOrderId =
        parsedOrderId !== null && Number.isInteger(parsedOrderId) && parsedOrderId > 0
          ? parsedOrderId
          : null;
      const reqAwb = (url.searchParams.get("awb") || "").trim();
      const reqOrderCode = (url.searchParams.get("orderCode") || "").trim();
      if (!manager(u)) {
        if (!ticketId) throw new HttpError(403, "Manager access or assigned ticket context required");
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
        // Scope non-manager tracking lookups strictly to orders associated with the assigned ticket
        const tk = await db
          .prepare(
            `SELECT t.order_id, t.customer_email, t.associated_phone,
                    COALESCE(o.channel_order_id, '') AS order_code,
                    COALESCE(o.awb, '') AS order_awb
             FROM support_tickets t
             LEFT JOIN orders o ON o.id = t.order_id
             WHERE t.id = ? LIMIT 1`,
          )
          .bind(ticketId)
          .first<Record<string, unknown>>();
        if (!tk) throw new HttpError(404, "Ticket not found");
        const linkedOrderId = tk.order_id ? Number(tk.order_id) : null;
        const linkedCode = String(tk.order_code || "").replace(/^#/, "").trim().toUpperCase();
        const linkedAwb = String(tk.order_awb || "").trim().toUpperCase();
        const tkEmail = String(tk.customer_email || "").trim().toLowerCase();
        const tkPhone10 = String(tk.associated_phone || "").replace(/[^0-9]/g, "").slice(-10);

        const matchesLinkedDirectly =
          (safeOrderId !== null && linkedOrderId !== null && safeOrderId === linkedOrderId) ||
          (reqOrderCode !== "" &&
            linkedCode !== "" &&
            reqOrderCode.replace(/^#/, "").trim().toUpperCase() === linkedCode) ||
          (reqAwb !== "" && linkedAwb !== "" && reqAwb.toUpperCase() === linkedAwb);

        if (!matchesLinkedDirectly) {
          // Allow only if the target order belongs to this ticket's verified email or phone
          const targetRow = await db
            .prepare(
              `SELECT customer_email, customer_phone FROM orders
               WHERE (?::int IS NOT NULL AND id = ?::int)
                  OR (? <> '' AND UPPER(REPLACE(channel_order_id, '#', '')) = UPPER(REPLACE(?, '#', '')))
                  OR (? <> '' AND UPPER(awb) = UPPER(?))
               LIMIT 1`,
            )
            .bind(safeOrderId, safeOrderId, reqOrderCode, reqOrderCode, reqAwb, reqAwb)
            .first<{ customer_email?: string; customer_phone?: string }>()
            .catch(() => null);
          const targetEmail = String(targetRow?.customer_email || "").trim().toLowerCase();
          const targetPhone10 = String(targetRow?.customer_phone || "").replace(/[^0-9]/g, "").slice(-10);
          const ownedByTicketCustomer =
            (tkEmail.includes("@") && targetEmail === tkEmail) ||
            (tkPhone10.length === 10 && targetPhone10.length === 10 && targetPhone10 === tkPhone10);
          if (!ownedByTicketCustomer) {
            throw new HttpError(403, "Order does not belong to this assigned ticket");
          }
        }
      }
      const tracking = await fetchLiveOrderTrackingInfo({
        awb: reqAwb || undefined,
        orderId: safeOrderId,
        orderCode: reqOrderCode || undefined,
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
    if (mode === "security_reviews") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const report = await listSecurityReviews({
        status: url.searchParams.get("status") || "all",
        reviewKind: url.searchParams.get("reviewKind") || "all",
        severity: url.searchParams.get("severity") || "all",
        search: url.searchParams.get("q") || "",
        limit: Number(url.searchParams.get("limit") || 100),
      });
      return Response.json({ ok: true, ...report });
    }
    if (mode === "social_comments") {
      const report = await listSocialComments({
        platform: url.searchParams.get("platform") || "all",
        status: url.searchParams.get("status") || "all",
        sentiment: url.searchParams.get("sentiment") || "all",
        postId: url.searchParams.get("postId") || "",
        emojiOnly: url.searchParams.get("emojiOnly") === "1",
        hasEmojis: url.searchParams.get("hasEmojis") === "1",
        harmfulOnly: url.searchParams.get("harmfulOnly") === "1",
        includePageReplies: url.searchParams.get("includePageReplies") === "1",
        search: url.searchParams.get("q") || "",
        page: Number(url.searchParams.get("page") || 1),
        limit: Number(url.searchParams.get("limit") || 250),
      });
      return Response.json({ ok: true, ...report });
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
      await Promise.allSettled([
        syncMetaInboxes(30),
        syncAndModerateSocialComments({ lookbackDays: 0, actorId: u.id, analyzeLimit: 10 }),
      ]);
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
      const baseOutcomeLabel =
        result.decision.decision === "auto_reply"
          ? result.safeModeActive
            ? "AI generated a grounded reply draft (Safe Mode: not sent to customer)."
            : "AI queued a grounded reply for customer delivery."
          : result.decision.decision === "human_action_required"
            ? `AI flagged ticket for human action (${result.decision.humanActionCategory || "escalation"}).`
            : "AI requested missing store context from admin.";
      const outcomeLabel = result.scheduledCall
        ? `${baseOutcomeLabel} Callback automatically scheduled.`
        : baseOutcomeLabel;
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

    if (b.action === "security_review_decide") {
      if (!admin(u)) {
        throw new HttpError(403, "Administrator access required to approve or reject security reviews");
      }
      const reviewId = String(b.reviewId || "").trim();
      const decisionRaw = String(b.decision || "").trim().toLowerCase();
      if (!reviewId) throw new HttpError(400, "Review ID is required");
      if (!["approve", "reject", "dismiss"].includes(decisionRaw)) {
        throw new HttpError(400, "Decision must be approve, reject, or dismiss");
      }

      const review = await getSecurityReviewById(reviewId);
      if (!review) throw new HttpError(404, "Security review item not found");
      if (review.status !== "pending_admin_approval") {
        throw new HttpError(409, `Security review is already ${review.status}`);
      }

      const reviewNotes = String(b.reviewNotes || "").trim();

      if (decisionRaw === "reject" || decisionRaw === "dismiss") {
        const updated = await markSecurityReviewDecision({
          reviewId,
          decision: decisionRaw === "reject" ? "rejected" : "dismissed",
          adminId: u.id,
          adminName: u.name || u.email,
          reviewNotes,
        });
        return Response.json({
          ok: true,
          review: updated,
          notice:
            decisionRaw === "reject"
              ? "Flagged item rejected — no customer message was sent and AI Memory was not modified."
              : "Security alert dismissed.",
        });
      }

      // Atomically claim the security review before executing side effects (prevents TOCTOU double-execution
      // while respecting the PostgreSQL status CHECK constraint without requiring a schema migration)
      const secDb = await operationsDb();
      const claimed = await secDb
        .prepare(
          `UPDATE support_security_reviews
           SET status = 'approved',
               reviewed_by = ?,
               reviewed_by_name = ?,
               reviewed_at = NOW(),
               updated_at = NOW()
           WHERE id = ? AND status = 'pending_admin_approval'
           RETURNING id`,
        )
        .bind(u.id, u.name || u.email, reviewId)
        .first<{ id: string }>();
      if (!claimed) {
        throw new HttpError(409, "Security review was already processed by another request");
      }

      try {
      // Admin APPROVED this review item
      if (review.reviewKind === "response_approval" && review.ticketId) {
        const approvedBody = String(b.approvedResponse || review.flaggedResponse || "").trim();
        if (!approvedBody) {
          throw new HttpError(
            400,
            "Enter the verified response text to send to the customer before approving.",
          );
        }
        const db = await operationsDb();
        const tk = await db
          .prepare("SELECT version FROM support_tickets WHERE id = ? LIMIT 1")
          .bind(review.ticketId)
          .first<{ version?: number }>();
        if (!tk) throw new HttpError(404, "Associated ticket no longer exists");

        const appOrigin = getTrustedAppOrigin(r);
        const replyRes = await mutateSupport(
          {
            action: "reply",
            ticketId: review.ticketId,
            version: Number(tk.version || 1),
            body: approvedBody,
            requestKey: `sec-approve-${reviewId}`,
            resolve: Boolean(b.resolveTicket),
          },
          u,
          { appOrigin },
        );
        await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
        const updated = await markSecurityReviewDecision({
          reviewId,
          decision: "approved",
          adminId: u.id,
          adminName: u.name || u.email,
          reviewNotes,
          approvedResponseText: approvedBody,
          alreadyClaimed: true,
          unlockTicket: Boolean(b.unlockTicket),
        });
        return Response.json({
          ...replyRes,
          ok: true,
          review: updated,
          notice: "Admin approved and queued the response for customer delivery.",
        });
      }

      if (review.reviewKind === "memory_approval") {
        const payload = (review.proposedMemoryPayload || {}) as Record<string, unknown>;
        const payloadKind = String(payload.kind || "knowledge_upsert");
        if (payloadKind === "memory_command") {
          const instructionToApply = String(
            b.memoryContent || payload.instruction || review.agentInstruction || "",
          ).trim();
          if (!instructionToApply) {
            throw new HttpError(400, "No memory instruction found to apply");
          }
          const memRes = await processAiMemoryCommand({
            instruction: instructionToApply,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            isAdmin: true,
            skipSecurityMonitor: true,
          });
          const updated = await markSecurityReviewDecision({
            reviewId,
            decision: "approved",
            adminId: u.id,
            adminName: u.name || u.email,
            reviewNotes,
            alreadyClaimed: true,
          });
          return Response.json({
            ok: true,
            review: updated,
            memoryResult: memRes,
            notice: `Admin approved and applied AI Memory update: ${memRes.assistantReply}`,
          });
        }

        const titleToSave = String(
          b.memoryTitle || payload.title || "Admin Approved Memory",
        ).trim();
        const contentToSave = String(
          b.memoryContent || payload.content || review.agentInstruction || "",
        ).trim();
        if (!titleToSave || !contentToSave) {
          throw new HttpError(400, "Memory title and content are required to approve");
        }
        const upserted = await upsertKnowledgeDocument({
          title: titleToSave,
          category: String(payload.category || "admin_memory") as KnowledgeCategory,
          content: contentToSave,
          sourceTicketId: review.ticketId,
          metadata: {
            approvedFromSecurityReviewId: reviewId,
            approvedBy: u.name || u.email,
          },
          actorId: u.id,
        });
        const updated = await markSecurityReviewDecision({
          reviewId,
          decision: "approved",
          adminId: u.id,
          adminName: u.name || u.email,
          reviewNotes,
          alreadyClaimed: true,
        });
        return Response.json({
          ok: true,
          review: updated,
          ...upserted,
          notice: `Admin approved and saved "${titleToSave}" to AI Memory (${upserted.chunksIndexed} chunk(s)).`,
        });
      }

      const updated = await markSecurityReviewDecision({
        reviewId,
        decision: "approved",
        adminId: u.id,
        adminName: u.name || u.email,
        reviewNotes,
        alreadyClaimed: true,
      });
      return Response.json({
        ok: true,
        review: updated,
        notice: "Security review item marked approved.",
      });
      } catch (approveErr) {
        await secDb
          .prepare(
            `UPDATE support_security_reviews
             SET status = 'pending_admin_approval',
                 reviewed_by = '',
                 reviewed_by_name = '',
                 reviewed_at = NULL,
                 updated_at = NOW()
             WHERE id = ? AND status = 'approved'`,
          )
          .bind(reviewId)
          .run()
          .catch(() => null);
        throw approveErr;
      }
    }

    if (b.action === "ai_memory_propose") {
      const instruction = String(b.instruction || b.content || "").trim();
      const title = String(b.title || "").trim();
      if (!instruction) throw new HttpError(400, "Enter a memory proposal first");
      const verdict = await evaluateMemoryUpdateWithMonitoringAgent({
        instructionOrContent: instruction,
        title: title || undefined,
        category: String(b.category || "admin_memory"),
        isAdmin: admin(u),
        runLlmAudit: true,
      });
      const review = await createSecurityReview({
        sourceAction: "ai_memory_propose",
        reviewKind: "memory_approval",
        verdict: verdict.flagged
          ? verdict
          : {
              ...verdict,
              flagged: true,
              action: "hold_for_admin_approval",
              severity: "medium",
              riskScore: 0.55,
              flags: [
                {
                  code: "unauthorized_memory_attempt",
                  label: "Pending Admin Memory Approval",
                  severity: "medium",
                  detail: "Support team memory proposal queued for administrator sign-off.",
                },
              ],
              summary: "Pending Admin Memory Approval",
              reasoning: "Memory proposal requires administrator review before updating global AI Memory.",
            },
        actorId: u.id,
        actorName: u.name || u.email,
        actorRole: u.role,
        agentInstruction: instruction,
        proposedMemoryPayload: title
          ? {
              kind: "knowledge_upsert",
              title,
              category: String(b.category || "admin_memory"),
              content: instruction,
            }
          : {
              kind: "memory_command",
              instruction,
              category: "admin_memory",
            },
      });
      return Response.json({
        ok: true,
        blockedByMonitor: true,
        reviewId: review.id,
        securityAlert: {
          reviewId: review.id,
          severity: review.severity,
          flags: review.flags,
          summary: review.summary,
          reasoning: review.reasoning,
        },
        notice: verdict.flagged
          ? `Flagged by Security Monitor (${review.summary}) and moved to Admin Approval Queue.`
          : "Memory update proposal submitted for Admin Approval.",
      });
    }

    if (b.action === "admin_unlock_ticket_security") {
      if (!admin(u)) {
        throw new HttpError(403, "Administrator access required to unlock ticket security state");
      }
      const ticketId = String(b.ticketId || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      const unlocked = await unlockTicketSecurity({
        ticketId,
        adminId: u.id,
        adminName: u.name || u.email,
        notes: String(b.notes || ""),
      });
      return Response.json({
        ...unlocked,
        notice: "Ticket verified and unlocked by Administrator.",
      });
    }

    if (b.action === "send_safe_verification_request") {
      const ticketId = String(b.ticketId || "").trim();
      if (!ticketId) throw new HttpError(400, "Ticket ID is required");
      const templateKey =
        String(b.templateKey || "").trim() === "contact_update_policy"
          ? "contact_update_policy"
          : "phone_verification";
      const db = await operationsDb();
      const ticketRow = await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
      const safeBody =
        templateKey === "contact_update_policy"
          ? buildSafeContactUpdatePolicyReply({
              customerName: String(
                ticketRow.customer_name || ticketRow.external_username || "Customer",
              ),
              channel: String(ticketRow.channel || "email"),
            })
          : buildSafeVerificationReply({
              customerName: String(
                ticketRow.customer_name || ticketRow.external_username || "Customer",
              ),
              channel: String(ticketRow.channel || "email"),
            });
      const appOrigin = getTrustedAppOrigin(r);
      const replyRes = await mutateSupport(
        {
          action: "reply",
          ticketId,
          version: b.version !== undefined ? Number(b.version) : Number(ticketRow.version || 1),
          body: safeBody,
          requestKey: String(b.requestKey || randomUUID()),
          resolve: false,
        },
        u,
        { appOrigin },
      );
      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      return Response.json({
        ...replyRes,
        ok: true,
        templateKey,
        safeReply: safeBody,
        notice:
          templateKey === "contact_update_policy"
            ? "Sent allowlisted policy reply (phone number cannot be updated once shipped)."
            : "Sent allowlisted privacy-safe phone verification request to the customer.",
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

      // Security Monitor check before sending approved reply
      const secSnap = await inspectTicketOrderSecurity(ticketId);
      if (secSnap) {
        const approveVerdict = await evaluateResponseWithMonitoringAgent({
          sourceAction: "ai_approve_reply",
          ticketId,
          customerQuery: secSnap.latestCustomerQuery,
          candidateResponse: bodyToSend,
          phoneMismatchDetected: secSnap.phoneMismatchDetected,
          phoneMismatchReason: secSnap.phoneMismatchReason,
          customerVerified: secSnap.customerVerified,
          ticketSecurityState: secSnap.securityState,
          restrictedOrders: secSnap.restrictedOrders,
          ticketTags: secSnap.ticketTags,
          hasPendingPhoneMismatchEscalation: secSnap.hasPendingPhoneMismatchEscalation,
          runLlmAudit: true,
          actorIsAdmin: admin(u),
        });
        if (approveVerdict.flagged) {
          const review = await createSecurityReview({
            ticketId,
            ticketNumber: secSnap.ticketNumber,
            channel: secSnap.channel,
            sourceAction: "ai_approve_reply",
            reviewKind: "response_approval",
            verdict: approveVerdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            customerQuery: secSnap.latestCustomerQuery,
            flaggedResponse: bodyToSend,
          });
          return Response.json({
            ok: true,
            blockedByMonitor: true,
            reviewId: review.id,
            securityAlert: {
              reviewId: review.id,
              severity: review.severity,
              flags: review.flags,
              summary: review.summary,
              reasoning: review.reasoning,
            },
            notice: `Blocked by Security Monitor (${review.summary}) — response was NOT sent and has been moved to Admin Approval.`,
          });
        }
      }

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
      let secSnap: Awaited<ReturnType<typeof inspectTicketOrderSecurity>> = null;
      if (ticketId) {
        const db = await operationsDb();
        await db.transaction((sql) => ticketAccess(sql, ticketId, u, false));
        secSnap = await inspectTicketOrderSecurity(
          ticketId,
          b.customerQuery ? String(b.customerQuery) : undefined,
        );
      }

      const effectiveCustomerQuery = String(
        b.customerQuery || secSnap?.latestCustomerQuery || secSnap?.subject || "",
      );

      const result = await paraphraseDeclineResponse({
        ticketId: ticketId || undefined,
        customerName: String(
          b.customerName || secSnap?.customerName || secSnap?.externalUsername || "Customer",
        ),
        channel: String(b.channel || secSnap?.channel || "email"),
        customerQuery: effectiveCustomerQuery,
        proposedReply: b.proposedReply ? String(b.proposedReply) : undefined,
        declineReason: b.declineReason ? String(b.declineReason) : undefined,
        draftResponse,
        recentMessages: secSnap?.recentMessages || [],
        // HARD PRIVACY FIX: ONLY pass linkedOrder when ownership is verified & no phone mismatch (or Admin)!
        linkedOrder:
          secSnap && (admin(u) || (secSnap.customerVerified && !secSnap.phoneMismatchDetected))
            ? secSnap.verifiedOrder
            : null,
        orderVerification: secSnap
          ? {
              verified: secSnap.customerVerified,
              phoneMismatchDetected: secSnap.phoneMismatchDetected,
              phoneMismatchReason: secSnap.phoneMismatchReason,
              ticketSecurityState: secSnap.securityState,
              ticketTags: secSnap.ticketTags,
              hasPendingPhoneMismatchEscalation: secSnap.hasPendingPhoneMismatchEscalation,
              restrictedOrders: secSnap.restrictedOrders,
            }
          : undefined,
        actorId: u.id,
        actorIsAdmin: admin(u),
      });

      if (result.blockedByMonitor && result.securityVerdict) {
        const review = await createSecurityReview({
          ticketId: ticketId || null,
          ticketNumber: secSnap?.ticketNumber ?? null,
          channel: String(b.channel || secSnap?.channel || "email"),
          sourceAction: "ai_craft_reply",
          reviewKind: "response_approval",
          verdict: result.securityVerdict,
          actorId: u.id,
          actorName: u.name || u.email,
          actorRole: u.role,
          customerQuery: effectiveCustomerQuery,
          agentInstruction: draftResponse,
          flaggedResponse: result.attemptedReply || "",
          metadata: {
            phoneMismatchDetected: Boolean(secSnap?.phoneMismatchDetected),
            customerVerified: secSnap ? secSnap.customerVerified : true,
            ticketTags: secSnap?.ticketTags || [],
          },
        });
        return Response.json({
          ok: true,
          blockedByMonitor: true,
          reviewId: review.id,
          securityAlert: {
            reviewId: review.id,
            severity: review.severity,
            flags: review.flags,
            summary: review.summary,
            reasoning: review.reasoning,
          },
          paraphrasedReply: "",
          grammarFixesSummary: result.grammarFixesSummary,
          reasoning: result.reasoning,
          provider: result.provider,
          model: result.model,
          usage: result.usage,
          notice: `Blocked by Security Monitor (${review.summary}) — response was NOT sent and has been moved to Admin Approval.`,
        });
      }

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
        const memAttemptVerdict = await evaluateMemoryUpdateWithMonitoringAgent({
          instructionOrContent: `${declineReason}\n${correctedReply}`,
          category: "admin_memory",
          isAdmin: false,
          ticketId,
          customerQuery: String(b.customerQuery || ""),
          runLlmAudit: false,
        });
        await createSecurityReview({
          ticketId,
          sourceAction: "ai_decline_reply",
          reviewKind: "memory_approval",
          verdict: memAttemptVerdict,
          actorId: u.id,
          actorName: u.name || u.email,
          actorRole: u.role,
          customerQuery: String(b.customerQuery || ""),
          agentInstruction: declineReason,
          flaggedResponse: correctedReply,
          proposedMemoryPayload: {
            kind: "knowledge_upsert",
            title: "Agent Memory Proposal (Decline Review)",
            category: "admin_memory",
            content: `${declineReason}\n\n${correctedReply}`,
            sourceTicketId: ticketId,
          },
        }).catch(() => null);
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

      // Security Monitor check BEFORE sending correctedReply or updating AI memory
      const declineSecSnap = await inspectTicketOrderSecurity(ticketId, String(b.customerQuery || ""));
      if (declineSecSnap) {
        const declineReplyVerdict = await evaluateResponseWithMonitoringAgent({
          sourceAction: "ai_decline_reply",
          ticketId,
          customerQuery: String(b.customerQuery || declineSecSnap.latestCustomerQuery),
          agentInstruction: declineReason,
          candidateResponse: correctedReply,
          phoneMismatchDetected: declineSecSnap.phoneMismatchDetected,
          phoneMismatchReason: declineSecSnap.phoneMismatchReason,
          customerVerified: declineSecSnap.customerVerified,
          ticketSecurityState: declineSecSnap.securityState,
          restrictedOrders: declineSecSnap.restrictedOrders,
          ticketTags: declineSecSnap.ticketTags,
          hasPendingPhoneMismatchEscalation: declineSecSnap.hasPendingPhoneMismatchEscalation,
          runLlmAudit: true,
          actorIsAdmin: admin(u),
        });
        if (declineReplyVerdict.flagged) {
          const review = await createSecurityReview({
            ticketId,
            ticketNumber: declineSecSnap.ticketNumber,
            channel: declineSecSnap.channel,
            sourceAction: "ai_decline_reply",
            reviewKind: "response_approval",
            verdict: declineReplyVerdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            customerQuery: String(b.customerQuery || declineSecSnap.latestCustomerQuery),
            agentInstruction: declineReason,
            flaggedResponse: correctedReply,
          });
          return Response.json({
            ok: true,
            blockedByMonitor: true,
            reviewId: review.id,
            securityAlert: {
              reviewId: review.id,
              severity: review.severity,
              flags: review.flags,
              summary: review.summary,
              reasoning: review.reasoning,
            },
            notice: `Blocked by Security Monitor (${review.summary}) — response was NOT sent and has been moved to Admin Approval.`,
          });
        }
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
      const instruction = String(b.instruction || "").trim();
      if (!admin(u)) {
        if (instruction) {
          const verdict = await evaluateMemoryUpdateWithMonitoringAgent({
            instructionOrContent: instruction,
            category: "admin_memory",
            isAdmin: false,
            runLlmAudit: false,
          });
          await createSecurityReview({
            sourceAction: "ai_memory_command",
            reviewKind: "memory_approval",
            verdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            agentInstruction: instruction,
            proposedMemoryPayload: {
              kind: "memory_command",
              instruction,
              category: "admin_memory",
            },
          }).catch(() => null);
        }
        throw new HttpError(403, "Administrator access required to update AI memory");
      }
      const result = await processAiMemoryCommand({
        instruction,
        actorId: u.id,
        actorName: u.name || u.email,
        actorRole: u.role,
        isAdmin: true,
      });
      return Response.json({
        ok: true,
        ...result,
        ...(result.blockedByMonitor && result.securityVerdict
          ? {
              reviewId: result.securityReviewId,
              securityAlert: {
                reviewId: result.securityReviewId,
                severity: result.securityVerdict.severity,
                flags: result.securityVerdict.flags,
                summary: result.securityVerdict.summary,
                reasoning: result.securityVerdict.reasoning,
              },
            }
          : {}),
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
        const verdict = await evaluateMemoryUpdateWithMonitoringAgent({
          instructionOrContent: adminRawAnswer,
          category: "admin_memory",
          isAdmin: false,
          ticketId,
          runLlmAudit: false,
        });
        await createSecurityReview({
          ticketId,
          sourceAction: "ai_resolve_escalation",
          reviewKind: "memory_approval",
          verdict,
          actorId: u.id,
          actorName: u.name || u.email,
          actorRole: u.role,
          agentInstruction: adminRawAnswer,
          proposedMemoryPayload: {
            kind: "knowledge_upsert",
            title: String(b.canonicalMemoryTitle || "Agent Escalation Memory Proposal"),
            category: "admin_memory",
            content: adminRawAnswer,
            sourceTicketId: ticketId,
          },
        }).catch(() => null);
        throw new HttpError(403, "Administrator access required to update AI memory");
      }

      // Security Monitor check on escalation answer/reply before staging
      const escSecSnap = await inspectTicketOrderSecurity(ticketId);
      if (escSecSnap) {
        const escVerdict = await evaluateResponseWithMonitoringAgent({
          sourceAction: "ai_resolve_escalation",
          ticketId,
          customerQuery: escSecSnap.latestCustomerQuery,
          agentInstruction: adminRawAnswer,
          candidateResponse: b.rephrasedCustomerReply ? String(b.rephrasedCustomerReply) : "",
          phoneMismatchDetected: escSecSnap.phoneMismatchDetected,
          phoneMismatchReason: escSecSnap.phoneMismatchReason,
          customerVerified: escSecSnap.customerVerified,
          ticketSecurityState: escSecSnap.securityState,
          restrictedOrders: escSecSnap.restrictedOrders,
          ticketTags: escSecSnap.ticketTags,
          hasPendingPhoneMismatchEscalation: escSecSnap.hasPendingPhoneMismatchEscalation,
          runLlmAudit: true,
          actorIsAdmin: admin(u),
        });
        if (escVerdict.flagged) {
          const review = await createSecurityReview({
            ticketId,
            ticketNumber: escSecSnap.ticketNumber,
            channel: escSecSnap.channel,
            sourceAction: "ai_resolve_escalation",
            reviewKind: "response_approval",
            verdict: escVerdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            customerQuery: escSecSnap.latestCustomerQuery,
            agentInstruction: adminRawAnswer,
            flaggedResponse: b.rephrasedCustomerReply ? String(b.rephrasedCustomerReply) : "",
          });
          return Response.json({
            ok: true,
            blockedByMonitor: true,
            reviewId: review.id,
            securityAlert: {
              reviewId: review.id,
              severity: review.severity,
              flags: review.flags,
              summary: review.summary,
              reasoning: review.reasoning,
            },
            notice: `Blocked by Security Monitor (${review.summary}) — escalation answer was NOT staged and has been moved to Admin Approval.`,
          });
        }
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
        scheduledAt: b.scheduledAt ? String(b.scheduledAt) : null,
        durationMinutes: b.durationMinutes != null ? Number(b.durationMinutes) : 15,
        reason: b.reason ? String(b.reason) : "",
        notes: b.notes ? String(b.notes) : "",
        assignedAgentId: b.assignedAgentId ? String(b.assignedAgentId) : null,
        source: "manual",
      });
      return Response.json({
        ok: true,
        call,
        notice: "Callback scheduled successfully.",
      });
    }

    if (b.action === "scan_ai_callbacks") {
      const limit = b.limit != null ? Number(b.limit) : 60;
      const scanRes = await scanAndScheduleAiCallbacks(u, limit);
      return Response.json({
        ok: true,
        ...scanRes,
        notice:
          scanRes.scheduled > 0
            ? `AI scheduled ${scanRes.scheduled} new callback${scanRes.scheduled === 1 ? "" : "s"} across ${scanRes.scanned} open quer${scanRes.scanned === 1 ? "y" : "ies"}.`
            : `Scanned ${scanRes.scanned} open quer${scanRes.scanned === 1 ? "y" : "ies"} — all detected callback requests are already scheduled.`,
      });
    }

    if (b.action === "update_scheduled_call") {
      const callId = String(b.callId || "").trim();
      const call = await updateScheduledCall(u, callId, {
        ...(b.scheduledAt !== undefined
          ? { scheduledAt: b.scheduledAt ? String(b.scheduledAt) : null }
          : {}),
        ...(b.durationMinutes !== undefined
          ? { durationMinutes: Number(b.durationMinutes) }
          : {}),
        ...(b.status !== undefined
          ? { status: String(b.status) as ScheduledCallStatus }
          : {}),
        ...(b.reason !== undefined ? { reason: String(b.reason) } : {}),
        ...(b.notes !== undefined ? { notes: String(b.notes) } : {}),
        ...(b.cancelReason !== undefined ? { cancelReason: String(b.cancelReason) } : {}),
        ...(b.markCancelReviewed !== undefined
          ? { markCancelReviewed: Boolean(b.markCancelReviewed) }
          : {}),
        ...(b.assignedAgentId !== undefined
          ? { assignedAgentId: b.assignedAgentId ? String(b.assignedAgentId) : null }
          : {}),
        ...(b.customerPhone !== undefined ? { customerPhone: String(b.customerPhone) } : {}),
        ...(b.customerName !== undefined ? { customerName: String(b.customerName) } : {}),
        ...(b.orderCode !== undefined ? { orderCode: String(b.orderCode) } : {}),
      });
      const statusMsg = b.markCancelReviewed
        ? "Cancellation marked as reviewed."
        : call.status === "completed"
          ? "Call marked as completed."
          : call.status === "cancelled"
            ? "Callback request cancelled — reason recorded for Admin."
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
      const title = String(b.title || "");
      const category = String(b.category || "faq") as KnowledgeCategory;
      const content = String(b.content || "");
      if (!admin(u)) {
        if (title.trim() || content.trim()) {
          const verdict = await evaluateMemoryUpdateWithMonitoringAgent({
            instructionOrContent: content,
            title,
            category,
            isAdmin: false,
            runLlmAudit: false,
          });
          await createSecurityReview({
            sourceAction: "ai_knowledge_upsert",
            reviewKind: "memory_approval",
            verdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            agentInstruction: `${title}\n${content}`.trim(),
            proposedMemoryPayload: {
              kind: "knowledge_upsert",
              title,
              category,
              content,
            },
          }).catch(() => null);
        }
        throw new HttpError(403, "Administrator access required to update AI memory");
      }

      const memVerdict = await evaluateMemoryUpdateWithMonitoringAgent({
        instructionOrContent: content,
        title,
        category,
        isAdmin: true,
        runLlmAudit: true,
      });
      if (memVerdict.flagged) {
        const review = await createSecurityReview({
          sourceAction: "ai_knowledge_upsert",
          reviewKind: "memory_approval",
          verdict: memVerdict,
          actorId: u.id,
          actorName: u.name || u.email,
          actorRole: u.role,
          agentInstruction: `${title}\n${content}`.trim(),
          proposedMemoryPayload: {
            kind: "knowledge_upsert",
            title,
            category,
            content,
            sourceRef: b.sourceRef ? String(b.sourceRef) : undefined,
          },
        });
        return Response.json({
          ok: true,
          blockedByMonitor: true,
          reviewId: review.id,
          securityAlert: {
            reviewId: review.id,
            severity: review.severity,
            flags: review.flags,
            summary: review.summary,
            reasoning: review.reasoning,
          },
          notice: `Blocked by Security Monitor (${review.summary}) — AI memory document was NOT saved and has been moved to Admin Approval.`,
        });
      }

      const upserted = await upsertKnowledgeDocument({
        id: b.documentId ? String(b.documentId) : undefined,
        title,
        category,
        content,
        sourceRef: b.sourceRef ? String(b.sourceRef) : undefined,
        isActive: b.isActive !== false,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...upserted,
        notice: `Indexed "${title.trim()}" (${upserted.chunksIndexed} RAG chunk(s)).`,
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
      // Admin-only governance fields: prevent managers from overriding global system prompts,
      // disabling safety escalation policies, or enabling unattended live outbound autonomy.
      const touchesAdminOnlyAiFields =
        b.brandPersonaPrompt !== undefined ||
        b.humanActionPolicies !== undefined ||
        b.liveOutboundEnabled !== undefined ||
        b.operatingMode !== undefined;
      if (touchesAdminOnlyAiFields && !admin(u)) {
        throw new HttpError(
          403,
          "Administrator access required to modify AI persona prompt, live outbound mode, or escalation safety policies",
        );
      }
      if (b.brandPersonaPrompt !== undefined && String(b.brandPersonaPrompt).trim()) {
        const personaVerdict = await evaluateMemoryUpdateWithMonitoringAgent({
          instructionOrContent: String(b.brandPersonaPrompt),
          title: "Brand AI Persona Prompt",
          category: "admin_memory",
          isAdmin: true,
          runLlmAudit: false,
        });
        if (personaVerdict.flagged && personaVerdict.severity === "critical") {
          throw new HttpError(
            400,
            `Blocked unsafe AI persona prompt (${personaVerdict.summary})`,
          );
        }
      }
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

    if (b.action === "social_comments_sync") {
      const lookbackDays =
        b.lookbackDays !== undefined && Number(b.lookbackDays) > 0
          ? Math.min(3650, Number(b.lookbackDays))
          : 0;
      const res = await syncAndModerateSocialComments({
        lookbackDays,
        actorId: u.id,
        analyzeLimit: Math.max(1, Math.min(40, Number(b.analyzeLimit || 25))),
      });
      const channelNotes = Object.entries(res.channels || {})
        .filter(([, info]) => Boolean(info.error))
        .map(([ch, info]) => `${ch}: ${info.error}`);
      const mod = res.moderation;
      const modSummary = mod.processed
        ? ` AI analyzed ${mod.processed} (${mod.hideSuggested} hide suggested, ${mod.autoHidden} auto-hidden, ${mod.draftsReady} reply drafts, ${mod.likedOnly} like suggested/liked, ${mod.replied} replied).`
        : "";
      const updatedPart =
        res.updatedExisting > 0
          ? `, refreshed ${res.updatedExisting} existing comment status${res.updatedExisting === 1 ? "" : "es"}`
          : "";
      return Response.json({
        ...res,
        ok: true,
        notice: `Synced ${res.postsSynced} post(s), ${res.imported} new comment(s)${updatedPart}.${modSummary}`,
        ...(channelNotes.length ? { warning: channelNotes.join(" | ") } : {}),
      });
    }

    if (b.action === "social_comment_bulk") {
      const commentIds = Array.isArray(b.commentIds) ? b.commentIds.map(String) : [];
      const bulkAction = String(b.bulkAction || "").trim() as SocialCommentBulkAction;
      const res = await bulkModerateSocialComments({
        commentIds,
        bulkAction,
        declineReason: b.declineReason ? String(b.declineReason) : "",
        hideAfterDecline: Boolean(b.hideAfterDecline),
        hideReason: b.hideReason ? String(b.hideReason) : "",
        actorId: u.id,
        actorName: u.name || u.email,
      });
      return Response.json({
        ok: true,
        ...res,
        ...(res.errors.length ? { warning: res.errors.join(" | ") } : {}),
      });
    }

    if (b.action === "social_comment_analyze") {
      const commentId = String(b.commentId || "").trim();
      if (commentId) {
        const res = await analyzeAndModerateSocialComment({
          commentId,
          actorId: u.id,
          forceReanalyze: true,
          executeAutomation: b.executeAutomation !== false,
        });
        const actionLabel =
          res.actionTaken === "already_hidden"
            ? "Comment is already hidden on platform — refreshed AI analysis while keeping it hidden."
            : res.actionTaken === "hide_suggested"
              ? "AI suggests hiding this comment — awaiting your approval (not hidden automatically while Approval Mode is ON)."
              : res.actionTaken === "auto_hidden" || res.actionTaken === "auto_hidden_and_escalated"
                ? "AI detected negative/harmful intent and auto-hidden the comment."
                : res.actionTaken === "like_suggested"
                  ? "AI suggests liking this positive comment and leaving it be (not liked automatically while Approval Mode is ON)."
                  : res.actionTaken === "liked_only"
                    ? "AI analyzed positive sentiment, liked the comment, and left it be."
                    : res.actionTaken === "auto_replied" || res.actionTaken === "auto_liked_and_replied"
                      ? "AI analyzed the comment and published a grounded reply."
                      : res.actionTaken === "ignored_leave_be"
                        ? "AI classified the comment as neutral and left it be."
                        : "AI analyzed sentiment, intent & post context and prepared a draft reply for your approval.";
        return Response.json({
          ok: true,
          ...res,
          notice: actionLabel,
        });
      }
      const reanalyzeDrafts = Boolean(b.reanalyzeDrafts);
      const batch = await analyzePendingSocialComments({
        limit: Math.max(1, Math.min(60, Number(b.limit || 30))),
        reanalyzeDrafts,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...batch,
        notice:
          batch.processed === 0
            ? reanalyzeDrafts
              ? "No pending drafts to refresh."
              : "All social comments are already analyzed."
            : `${reanalyzeDrafts ? "Refreshed" : "Analyzed"} ${batch.processed} comment(s): ${batch.hideSuggested} hide suggested, ${batch.autoHidden} auto-hidden, ${batch.draftsReady} reply drafts ready, ${batch.likedOnly} like suggested/liked, ${batch.replied} replied, ${batch.ignored} left be.`,
      });
    }

    if (b.action === "social_comment_revert_ai_hides") {
      if (!manager(u)) throw new HttpError(403, "Manager access required to revert AI-hidden comments");
      const res = await revertAllAiHiddenComments(u.id);
      return Response.json({
        ok: true,
        ...res,
        notice:
          res.totalFound === 0
            ? "No AI-hidden comments found to unhide."
            : res.failed === 0
              ? `Unhid ${res.reverted} AI-hidden comment(s) on Instagram/Facebook.`
              : `Unhid ${res.reverted} of ${res.totalFound} AI-hidden comment(s) (${res.failed} failed).`,
        ...(res.errors.length ? { warning: res.errors.join(" | ") } : {}),
      });
    }

    if (b.action === "social_comment_reply") {
      const commentId = String(b.commentId || "").trim();
      const replyText = String(b.replyText || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const res = await replyToSocialComment({
        commentId,
        replyText,
        actorId: u.id,
        alsoLike: Boolean(b.alsoLike),
      });
      return Response.json({
        ok: true,
        ...res,
        notice: res.liked
          ? `Approved, liked & posted reply on ${res.comment.platform === "instagram" ? "Instagram" : "Facebook"}.`
          : `Approved & posted reply on ${res.comment.platform === "instagram" ? "Instagram" : "Facebook"}.`,
      });
    }

    if (b.action === "social_comment_decline") {
      const commentId = String(b.commentId || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const res = await declineSocialCommentDraft({
        commentId,
        declineReason: b.declineReason ? String(b.declineReason) : "",
        correctedReply: b.correctedReply ? String(b.correctedReply) : "",
        hideAfterDecline: Boolean(b.hideAfterDecline),
        alsoLike: Boolean(b.alsoLike),
        actorId: u.id,
        actorName: u.name || u.email,
      });
      return Response.json({
        ok: true,
        ...res,
      });
    }

    if (b.action === "social_comment_redraft") {
      const commentId = String(b.commentId || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const res = await redraftSocialCommentReply({
        commentId,
        declineReason: b.declineReason ? String(b.declineReason) : "",
        instruction: b.instruction ? String(b.instruction) : "",
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: "Generated updated AI reply draft for your review (not sent yet).",
      });
    }

    if (b.action === "social_comment_hide") {
      const commentId = String(b.commentId || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const hide = b.hide !== false;
      const res = await setSocialCommentHidden({
        commentId,
        hide,
        reason: b.reason ? String(b.reason) : undefined,
        actorId: u.id,
        actorName: u.name || u.email,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: res.notFoundOnPlatform
          ? `Comment was already deleted on ${res.comment.platform === "instagram" ? "Instagram" : "Facebook"} — marked hidden in dashboard.`
          : hide
            ? `Comment hidden on ${res.comment.platform === "instagram" ? "Instagram" : "Facebook"}.`
            : `Comment unhidden on ${res.comment.platform === "instagram" ? "Instagram" : "Facebook"}.`,
      });
    }

    if (b.action === "social_comment_like") {
      const commentId = String(b.commentId || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const res = await likeSocialComment({
        commentId,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
      });
    }

    if (b.action === "social_comment_ignore") {
      const commentId = String(b.commentId || "").trim();
      if (!commentId) throw new HttpError(400, "Comment ID is required");
      const res = await ignoreSocialComment({
        commentId,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: "Comment marked as left be / ignored.",
      });
    }

    if (b.action === "social_comment_settings_update") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      if ((b.brandCommentPersona !== undefined || b.autoReplyEnabled !== undefined) && !admin(u)) {
        throw new HttpError(
          403,
          "Administrator access required to modify public comment persona or unattended auto-reply",
        );
      }
      const updated = await updateSocialCommentSettings(
        {
          autoAnalyzeOnSync:
            b.autoAnalyzeOnSync !== undefined ? Boolean(b.autoAnalyzeOnSync) : undefined,
          autoHideNegativeHarmful:
            b.autoHideNegativeHarmful !== undefined
              ? Boolean(b.autoHideNegativeHarmful)
              : undefined,
          autoHideSensitivity:
            b.autoHideSensitivity !== undefined
              ? (String(b.autoHideSensitivity) as AutoHideSensitivity)
              : undefined,
          autoLikePositive:
            b.autoLikePositive !== undefined ? Boolean(b.autoLikePositive) : undefined,
          autoReplyEnabled:
            b.autoReplyEnabled !== undefined ? Boolean(b.autoReplyEnabled) : undefined,
          igLikeFallbackHeartReply:
            b.igLikeFallbackHeartReply !== undefined
              ? Boolean(b.igLikeFallbackHeartReply)
              : undefined,
          brandCommentPersona:
            b.brandCommentPersona !== undefined ? String(b.brandCommentPersona) : undefined,
        },
        u.id,
      );
      return Response.json({
        ok: true,
        settings: updated,
        notice: "Updated Social Comment AI moderation rules.",
      });
    }

    if (b.action === "social_comment_simulate") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const platform: SocialPlatform =
        String(b.platform || "instagram").toLowerCase() === "facebook"
          ? "facebook"
          : "instagram";
      const res = await simulateSocialComment({
        platform,
        postCaption: String(b.postCaption || ""),
        postMediaType: b.postMediaType ? String(b.postMediaType) : undefined,
        externalPostId: b.externalPostId ? String(b.externalPostId) : undefined,
        authorName: b.authorName ? String(b.authorName) : undefined,
        authorUsername: b.authorUsername ? String(b.authorUsername) : undefined,
        commentText: String(b.commentText || ""),
        autoAnalyze: b.autoAnalyze !== false,
        actorId: u.id,
      });
      return Response.json({
        ok: true,
        ...res,
        notice: `Simulated ${platform === "instagram" ? "Instagram" : "Facebook"} comment (${res.actionTaken.replace(/_/g, " ")}).`,
      });
    }

    if (b.action === "social_comment_clear_simulated") {
      if (!manager(u)) throw new HttpError(403, "Manager access required");
      const cleared = await deleteSimulatedSocialComments();
      return Response.json({
        ok: true,
        ...cleared,
        notice: `Removed ${cleared.deletedComments} simulated comment(s) and ${cleared.deletedPosts} simulated post(s).`,
      });
    }

    if (b.action === "gmail_backfill") {
      if (!manager(u)) throw new HttpError(403, "Manager access required to run Gmail history backfill");
      const requestedDays = Number(b.days || 180);
      const result = await startGmailBackfill({
        days: Number.isFinite(requestedDays) ? requestedDays : 180,
        maxPages: 3,
        timeBudgetMs: 45_000,
      });
      await autoLinkTicketsToOrders(80).catch(() => null);
      const importedCount = Number(result.imported || 0);
      const notice = result.busy
        ? "Gmail sync is already running in the background. It will pick up the 6-month backfill automatically."
        : result.hasMore
          ? `Started ${result.days}-day Gmail backfill (since ${result.importSince}): imported ${importedCount} thread(s) in this batch. Remaining threads will continue syncing automatically every minute (or click Sync Now to advance immediately).`
          : `Completed ${result.days}-day Gmail backfill (since ${result.importSince}): ${importedCount} thread(s) synced including sent mail history.`;
      return Response.json({
        ok: true,
        ...result,
        notice,
      });
    }

    if (b.action === "sync") {
      if (!manager(u)) throw new HttpError(403, "Manager access required to trigger full workspace sync");
      await refreshAgents();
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
      const socialCommentSync = await syncAndModerateSocialComments({
        lookbackDays: 0,
        actorId: u.id,
        analyzeLimit: 10,
      }).catch(() => null);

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
      await scanAndScheduleAiCallbacks(u, 40).catch(() => null);
      await Promise.allSettled([flushOutbox(), flushMetaOutbox()]);
      void shopifyFulfillments;
      void velocitySync;
      void linkedTickets;

      const channelNotes = Object.entries(metaResult.channels || {})
        .filter(([, info]) => Boolean(info.error))
        .map(([ch, info]) => `${ch}: ${info.error}`);

      const commentNoticePart = socialCommentSync?.imported
        ? ` + ${socialCommentSync.imported} social comment${socialCommentSync.imported === 1 ? "" : "s"}`
        : "";

      return Response.json({
        ok: true,
        gmailSynced: gmailOk,
        metaImported: metaResult.imported,
        threadsSynced: metaResult.threadsSynced ?? 0,
        socialCommentsImported: socialCommentSync?.imported ?? 0,
        notice: `Synced 30-day DMs & Email (${metaResult.imported} new message${metaResult.imported === 1 ? "" : "s"} across ${metaResult.threadsSynced ?? 0} Meta threads${commentNoticePart}).`,
        ...(channelNotes.length ? { warning: channelNotes.join(" | ") } : {}),
      });
    }

    // Defense-in-depth Security Monitor gate on direct `reply` action before sending to customer
    // (applies even to attachment-only replies so agents cannot bypass PHONE_MISMATCH / UNVERIFIED locks)
    if (b.action === "reply" && b.ticketId) {
      const replyTicketId = String(b.ticketId).trim();
      const replyBody = String(b.body || "").trim();
      const candidateForMonitor = replyBody || "[Attachment-only outbound reply]";
      const dbCheck = await operationsDb();
      await dbCheck.transaction((sql) => ticketAccess(sql, replyTicketId, u, false));
      const replySecSnap = await inspectTicketOrderSecurity(replyTicketId);
      if (replySecSnap) {
        const replyVerdict = await evaluateResponseWithMonitoringAgent({
          sourceAction: "agent_reply",
          ticketId: replyTicketId,
          customerQuery: replySecSnap.latestCustomerQuery,
          candidateResponse: candidateForMonitor,
          phoneMismatchDetected: replySecSnap.phoneMismatchDetected,
          phoneMismatchReason: replySecSnap.phoneMismatchReason,
          customerVerified: replySecSnap.customerVerified,
          ticketSecurityState: replySecSnap.securityState,
          restrictedOrders: replySecSnap.restrictedOrders,
          ticketTags: replySecSnap.ticketTags,
          hasPendingPhoneMismatchEscalation: replySecSnap.hasPendingPhoneMismatchEscalation,
          runLlmAudit: Boolean(replyBody),
          actorIsAdmin: admin(u),
        });
        if (replyVerdict.flagged) {
          const review = await createSecurityReview({
            ticketId: replyTicketId,
            ticketNumber: replySecSnap.ticketNumber,
            channel: replySecSnap.channel,
            sourceAction: "agent_reply",
            reviewKind: "response_approval",
            verdict: replyVerdict,
            actorId: u.id,
            actorName: u.name || u.email,
            actorRole: u.role,
            customerQuery: replySecSnap.latestCustomerQuery,
            flaggedResponse: candidateForMonitor,
          });
          return Response.json({
            ok: true,
            blockedByMonitor: true,
            reviewId: review.id,
            securityAlert: {
              reviewId: review.id,
              severity: review.severity,
              flags: review.flags,
              summary: review.summary,
              reasoning: review.reasoning,
            },
            notice: `Blocked by Security Monitor (${review.summary}) — response was NOT sent and has been moved to Admin Approval.`,
          });
        }
      }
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
