import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { ensureAuthSchema, withRequestDatabase } from "../lib/database";
import { operationsDb } from "../lib/operations/schema";
import {
  issuePersistedSession,
  SESSION_COOKIE_NAME,
  type DashboardUser,
} from "../lib/auth/session";
import { GET as supportGET, POST as supportPOST } from "../app/api/support/route";
import { GET as streamGET } from "../app/api/support/stream/route";
import { GET as logsGET } from "../app/api/logs/route";
import { GET as healthSyncGET } from "../app/api/health/sync/route";
import { POST as signInPOST } from "../app/api/auth/sign-in/route";
import {
  GET as metaWebhookGET,
  POST as metaWebhookPOST,
} from "../app/api/support/meta/webhook/route";
import { POST as gmailPushPOST } from "../app/api/support/gmail/push/route";
import { hideMetaComment, syncMetaSocialComments } from "../lib/operations/meta";
import { encrypt as encryptTestToken } from "../lib/operations/gmail";

// Safety hard-lock: never allow live outbound during integration testing
process.env.AI_LIVE_OUTBOUND_ENABLED = "false";
process.env.SESSION_SECRET ||= "test-session-secret-satmi-support-2026-layer3-integration";
process.env.SUPPORT_TOKEN_KEY ||= Buffer.alloc(32, 7).toString("base64");
process.env.META_APP_SECRET ||= "layer3-test-meta-secret";
process.env.META_WEBHOOK_VERIFY_TOKEN ||= "layer3-test-verify-token";
process.env.GMAIL_PUSH_SERVICE_ACCOUNT ||= "push@satmi-test.iam.gserviceaccount.com";
process.env.GMAIL_PUSH_AUDIENCE ||= "https://support.satmi.in/api/support/gmail/push";

const ORIGIN = "http://127.0.0.1:5010";

function makeAuthedRequest(
  path: string,
  options: {
    method?: "GET" | "POST";
    cookie?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const method = options.method || "GET";
  const headers: Record<string, string> = {
    host: "127.0.0.1:5010",
    origin: ORIGIN,
    ...(options.cookie ? { cookie: `${SESSION_COOKIE_NAME}=${options.cookie}` } : {}),
    ...(options.body !== undefined || options.rawBody !== undefined
      ? { "Content-Type": "application/json" }
      : {}),
    ...(options.headers || {}),
  };
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
  });
}

test("Layer 3: API, Concurrency, Security & Failure-Injection Integration Suite", async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const adminUser: DashboardUser = {
    id: `usr_l3_admin_${suffix}`,
    email: `l3.admin.${suffix}@satmi.in`,
    name: "Layer3 Admin",
    role: "admin",
  };
  const managerUser: DashboardUser = {
    id: `usr_l3_mgr_${suffix}`,
    email: `l3.mgr.${suffix}@satmi.in`,
    name: "Layer3 Manager",
    role: "support_manager",
  };
  const agentUser: DashboardUser = {
    id: `usr_l3_agent_${suffix}`,
    email: `l3.agent.${suffix}@satmi.in`,
    name: "Layer3 Agent",
    role: "support_agent",
  };
  const viewerUser: DashboardUser = {
    id: `usr_l3_viewer_${suffix}`,
    email: `l3.viewer.${suffix}@satmi.in`,
    name: "Layer3 Viewer",
    role: "viewer",
  };

  const ticketIds = [
    `t_l3_1_${suffix}`,
    `t_l3_2_${suffix}`,
    `t_l3_3_${suffix}`,
  ];
  let badLogId: number | null = null;

  let adminCookie = "";
  let managerCookie = "";
  let agentCookie = "";
  let viewerCookie = "";

  await withRequestDatabase(async () => {
    const db = await operationsDb();
    await ensureAuthSchema(db);

    for (const u of [adminUser, managerUser, agentUser, viewerUser]) {
      await db
        .prepare(
          `INSERT INTO auth_users (id, email, encrypted_password, name, role, session_version)
           VALUES (?, ?, crypt('TestPass123!', gen_salt('bf')), ?, ?, 1)
           ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role`,
        )
        .bind(u.id, u.email, u.name, u.role)
        .run();

      if (u.role !== "viewer") {
        await db
          .prepare(
            `INSERT INTO support_agents (user_id, email, name, role, available)
             VALUES (?, ?, ?, ?, TRUE)
             ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, available = TRUE`,
          )
          .bind(u.id, u.email, u.name, u.role)
          .run();
      }
    }

    adminCookie = await issuePersistedSession(adminUser);
    managerCookie = await issuePersistedSession(managerUser);
    agentCookie = await issuePersistedSession(agentUser);
    viewerCookie = await issuePersistedSession(viewerUser);

    await db
      .prepare(
        `INSERT INTO support_mailboxes (email, connected_by)
         VALUES ('kritika@satmi.in', ?)
         ON CONFLICT (email) DO NOTHING`,
      )
      .bind(adminUser.id)
      .run();

    for (let i = 0; i < ticketIds.length; i++) {
      const tid = ticketIds[i];
      await db
        .prepare(
          `INSERT INTO support_tickets (
             id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
             assignee_id, status, priority, channel, version
           ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, ?, ?, 'open', 'normal', 'instagram', 1)`,
        )
        .bind(
          tid,
          `l3_thread_${tid}`,
          `Layer 3 Test Subject ${i + 1}`,
          `@l3_customer_${i + 1}`,
          `Layer3 Customer ${i + 1}`,
          agentUser.id,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO support_messages (
             id, ticket_id, message_id, direction, sender, recipients, body, delivery_status
           ) VALUES (?, ?, ?, 'inbound', ?, 'instagram', ?, 'received')`,
        )
        .bind(
          `msg_in_${tid}`,
          tid,
          `<in-${tid}@satmi.in>`,
          `Layer3 Customer ${i + 1}`,
          `Unique inbound query for ticket ${tid}: What is the price of Original Karungali Malai?`,
        )
        .run();
    }
  });

  try {
    await t.test("1. Security: role gating (401/403), malformed JSON handling (400), and health/logs/stream endpoints", async () => {
      // Unauthenticated -> 401
      const unauthSupport = await supportGET(makeAuthedRequest("/api/support"));
      assert.equal(unauthSupport.status, 401);

      const unauthLogs = await logsGET(makeAuthedRequest("/api/logs"));
      assert.equal(unauthLogs.status, 401);

      const unauthHealth = await healthSyncGET(makeAuthedRequest("/api/health/sync"));
      assert.equal(unauthHealth.status, 401);

      const unauthStream = await streamGET(makeAuthedRequest("/api/support/stream"));
      assert.equal(unauthStream.status, 401);

      // Viewer role without support access -> 403
      const viewerRes = await supportGET(
        makeAuthedRequest("/api/support", { cookie: viewerCookie }),
      );
      assert.equal(viewerRes.status, 403);

      // Support Agent trying to access manager-only endpoints -> 403
      const agentInsights = await supportGET(
        makeAuthedRequest("/api/support?mode=insights", { cookie: agentCookie }),
      );
      assert.equal(agentInsights.status, 403);

      const agentTokens = await supportGET(
        makeAuthedRequest("/api/support?mode=token_usage", { cookie: agentCookie }),
      );
      assert.equal(agentTokens.status, 403);

      const agentLogs = await logsGET(
        makeAuthedRequest("/api/logs", { cookie: agentCookie }),
      );
      assert.equal(agentLogs.status, 403);

      const agentMemoryCmd = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: { action: "ai_memory_command", instruction: "List memories" },
        }),
      );
      assert.equal(agentMemoryCmd.status, 403);

      // Support Manager trying to access admin-only nomenclature_update -> 403
      const mgrNomenclature = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "nomenclature_update",
            ticketLabelSingular: "Case",
            ticketLabelPlural: "Cases",
          },
        }),
      );
      assert.equal(mgrNomenclature.status, 403);

      // Support Manager trying to update AI memory (admin-only!) -> 403
      const mgrMemoryCmd = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: { action: "ai_memory_command", instruction: "Remember test rule" },
        }),
      );
      assert.equal(mgrMemoryCmd.status, 403);

      const mgrKnowledgeUpsert = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "ai_knowledge_upsert",
            title: "Unauthorized Manager Memory",
            category: "admin_memory",
            content: "Should be blocked",
          },
        }),
      );
      assert.equal(mgrKnowledgeUpsert.status, 403);

      const mgrDeclineSaveMem = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "ai_decline_reply",
            ticketId: ticketIds[0],
            declineReason: "Manager attempting memory write",
            correctedReply: "Corrected reply",
            saveToMemory: true,
          },
        }),
      );
      assert.equal(mgrDeclineSaveMem.status, 403);

      // Paraphrase endpoint works for support users with ticket access
      const paraphraseRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "ai_paraphrase_reply",
            ticketId: ticketIds[0],
            customerQuery: "What is the price?",
            declineReason: "Price needed update",
            draftResponse: "it is 699 rs and ships in 24 hrs",
          },
        }),
      );
      assert.equal(paraphraseRes.status, 200);
      const paraphraseJson = (await paraphraseRes.json()) as {
        ok: boolean;
        paraphrasedReply: string;
      };
      assert.equal(paraphraseJson.ok, true);
      assert.ok(paraphraseJson.paraphrasedReply.length > 10);

      // Ticket token breakdown endpoint returns recorded paraphrase trace
      const tokenLogsRes = await supportGET(
        makeAuthedRequest(`/api/support?mode=ticket_token_logs&ticketId=${encodeURIComponent(ticketIds[0])}`, {
          cookie: agentCookie,
        }),
      );
      assert.equal(tokenLogsRes.status, 200);
      const tokenLogsJson = (await tokenLogsRes.json()) as {
        ok: boolean;
        logs: Array<{ operationType: string; details: { contextBreakdown?: unknown; thinking?: { reasoning?: string } } }>;
      };
      assert.equal(tokenLogsJson.ok, true);
      assert.ok(tokenLogsJson.logs.some((l) => l.operationType === "paraphrase"));

      // Restricted email domains API flow (restrict -> list -> unrestrict)
      const testDomain = `l3-noise-${suffix}.example.io`;
      const restrictRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "email_domains_restrict",
            domains: [testDomain],
            reason: "Layer3 integration test domain",
          },
        }),
      );
      assert.equal(restrictRes.status, 200);

      const listDomRes = await supportGET(
        makeAuthedRequest("/api/support?mode=email_domains", { cookie: managerCookie }),
      );
      assert.equal(listDomRes.status, 200);
      const listDomJson = (await listDomRes.json()) as {
        restrictedDomains: Array<{ domain: string }>;
      };
      assert.ok(listDomJson.restrictedDomains.some((d) => d.domain === testDomain));

      const unrestrictRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "email_domains_unrestrict",
            domain: testDomain,
          },
        }),
      );
      assert.equal(unrestrictRes.status, 200);

      // Malformed JSON body -> 400 (never 500)
      const malformedRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: adminCookie,
          rawBody: "{corrupted_json: true",
        }),
      );
      assert.equal(malformedRes.status, 400);

      // Malformed details_json row in activity_logs -> /api/logs returns 200 cleanly
      await withRequestDatabase(async () => {
        const db = await operationsDb();
        const inserted = await db
          .prepare(
            `INSERT INTO activity_logs (source, event_type, level, message, details_json, created_at)
             VALUES ('layer3_test', 'malformed_json_test', 'warn', 'Test malformed details_json', '{bad_json', ?)
             RETURNING id`,
          )
          .bind(new Date().toISOString())
          .first<{ id: number }>();
        badLogId = inserted?.id ?? null;
      });

      const logsRes = await logsGET(
        makeAuthedRequest("/api/logs", { cookie: managerCookie }),
      );
      assert.equal(logsRes.status, 200);
      const logsJson = (await logsRes.json()) as { logs: Array<{ id: number; details: Record<string, unknown> }> };
      assert.ok(Array.isArray(logsJson.logs));

      // /api/health/sync -> 200
      const healthRes = await healthSyncGET(
        makeAuthedRequest("/api/health/sync", { cookie: agentCookie }),
      );
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { state: string };
      assert.ok(["syncing", "healthy", "stale"].includes(healthJson.state));

      // /api/support/stream -> 200 SSE sync frame
      const abortCtrl = new AbortController();
      const streamReq = new Request(
        `${ORIGIN}/api/support/stream?ticket=${encodeURIComponent(ticketIds[0])}`,
        {
          method: "GET",
          headers: {
            host: "127.0.0.1:5010",
            cookie: `${SESSION_COOKIE_NAME}=${agentCookie}`,
          },
          signal: abortCtrl.signal,
        },
      );
      const streamRes = await streamGET(streamReq);
      assert.equal(streamRes.status, 200);
      assert.match(streamRes.headers.get("content-type") || "", /text\/event-stream/);
      const reader = streamRes.body?.getReader();
      assert.ok(reader);
      const firstChunk = await reader.read();
      abortCtrl.abort();
      const frameText = new TextDecoder().decode(firstChunk.value);
      assert.match(frameText, /event: sync/);
      assert.match(frameText, /"selectedVersion":1/);
    });

    await t.test("2. Meta Webhook HMAC verification & Gmail Push JWT verification", async () => {
      // Meta GET challenge verification
      const badChallenge = await metaWebhookGET(
        new Request(
          `${ORIGIN}/api/support/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=12345`,
        ),
      );
      assert.equal(badChallenge.status, 403);

      const goodChallenge = await metaWebhookGET(
        new Request(
          `${ORIGIN}/api/support/meta/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(
            process.env.META_WEBHOOK_VERIFY_TOKEN!,
          )}&hub.challenge=satmi_challenge_ok`,
        ),
      );
      assert.equal(goodChallenge.status, 200);
      assert.equal(await goodChallenge.text(), "satmi_challenge_ok");

      // Meta POST invalid HMAC -> 401
      const payloadStr = JSON.stringify({ object: "page", entry: [] });
      const badHmacRes = await metaWebhookPOST(
        new Request(`${ORIGIN}/api/support/meta/webhook`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-hub-signature-256": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
          },
          body: payloadStr,
        }),
      );
      assert.equal(badHmacRes.status, 401);

      // Meta POST valid HMAC -> 200
      const validSig =
        "sha256=" +
        createHmac("sha256", process.env.META_APP_SECRET!)
          .update(payloadStr)
          .digest("hex");
      const goodHmacRes = await metaWebhookPOST(
        new Request(`${ORIGIN}/api/support/meta/webhook`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-hub-signature-256": validSig,
          },
          body: payloadStr,
        }),
      );
      assert.equal(goodHmacRes.status, 200);

      // Gmail push without valid Bearer JWT -> 401
      const badPushRes = await gmailPushPOST(
        new Request(`${ORIGIN}/api/support/gmail/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: { data: "" } }),
        }),
      );
      assert.equal(badPushRes.status, 401);
    });

    await t.test("3. Rapid ticket switching: concurrent GET /api/support?ticket=... + POST viewing with zero SQL 26000 errors and zero mismatched messages", async () => {
      const switchTasks: Array<Promise<void>> = [];

      for (let round = 0; round < 4; round++) {
        for (const tid of ticketIds) {
          switchTasks.push(
            (async () => {
              const [getRes, viewRes] = await Promise.all([
                supportGET(
                  makeAuthedRequest(`/api/support?ticket=${encodeURIComponent(tid)}`, {
                    cookie: agentCookie,
                  }),
                ),
                supportPOST(
                  makeAuthedRequest("/api/support", {
                    method: "POST",
                    cookie: agentCookie,
                    body: { action: "viewing", ticketId: tid },
                  }),
                ),
              ]);

              assert.equal(getRes.status, 200, `GET /api/support?ticket=${tid} failed with ${getRes.status}`);
              assert.equal(viewRes.status, 200, `POST viewing for ${tid} failed with ${viewRes.status}`);

              const snapshot = (await getRes.json()) as {
                selectedTicket: { id: string } | null;
                messages: Array<{ id: string; ticket_id: string; body: string }>;
              };
              assert.ok(snapshot.selectedTicket, "Expected selectedTicket to be present");
              assert.equal(
                snapshot.selectedTicket.id,
                tid,
                `Mismatched selectedTicket.id: expected ${tid}, got ${snapshot.selectedTicket.id}`,
              );
              assert.ok(snapshot.messages.length >= 1, `Expected messages for ticket ${tid}`);
              for (const msg of snapshot.messages) {
                assert.equal(
                  msg.ticket_id,
                  tid,
                  `Cross-ticket message leak detected! Message ${msg.id} belongs to ${msg.ticket_id} during fetch for ${tid}`,
                );
                assert.match(msg.body, new RegExp(tid));
              }
            })(),
          );
        }
      }

      await Promise.all(switchTasks);
    });

    await t.test("4. Idempotency (requestKey deduplication), optimistic locking (version 409), and AI per-ticket lease lock (409)", async () => {
      const targetTicketId = ticketIds[0];
      const idemKey = `req_idem_${suffix}`;

      const [noteRes1, noteRes2] = await Promise.all([
        supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "note",
              ticketId: targetTicketId,
              version: 1,
              body: "Idempotent internal note test",
              requestKey: idemKey,
            },
          }),
        ),
        supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "note",
              ticketId: targetTicketId,
              version: 1,
              body: "Idempotent internal note test",
              requestKey: idemKey,
            },
          }),
        ),
      ]);

      assert.equal(noteRes1.status, 200);
      assert.equal(noteRes2.status, 200);

      // Verify exactly 1 row in support_messages for request_key = idemKey
      await withRequestDatabase(async () => {
        const db = await operationsDb();
        const countRow = await db
          .prepare("SELECT COUNT(*)::int AS cnt FROM support_messages WHERE request_key = ?")
          .bind(idemKey)
          .first<{ cnt: number }>();
        assert.equal(countRow?.cnt, 1, "Idempotent requestKey must never create duplicate message rows");
      });

      // Stale version -> 409 Conflict
      const staleRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "status",
            ticketId: targetTicketId,
            version: 1, // ticket is now version 2 after the note
            status: "in_progress",
          },
        }),
      );
      assert.equal(staleRes.status, 409);
      const staleJson = (await staleRes.json()) as { error: string };
      assert.match(staleJson.error, /updated by another teammate/i);

      // AI per-ticket lease lock -> 409 Conflict on concurrent ai_run_ticket
      const lockedTicketId = ticketIds[1];
      await withRequestDatabase(async () => {
        const db = await operationsDb();
        await db
          .prepare(
            "UPDATE support_tickets SET ai_lock_until = now() + interval '60 seconds' WHERE id = ?",
          )
          .bind(lockedTicketId)
          .run();
      });

      const lockedAiRes = await supportPOST(
        makeAuthedRequest("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: { action: "ai_run_ticket", ticketId: lockedTicketId },
        }),
      );
      assert.equal(lockedAiRes.status, 409);
      const lockedAiJson = (await lockedAiRes.json()) as { error: string };
      assert.match(lockedAiJson.error, /already running/i);

      // Release lock for next test
      await withRequestDatabase(async () => {
        const db = await operationsDb();
        await db
          .prepare("UPDATE support_tickets SET ai_lock_until = NULL WHERE id = ?")
          .bind(lockedTicketId)
          .run();
      });
    });

    await t.test("5. Failure injection: simulated Gemini 429 & 500 bursts during ai_run_ticket recover cleanly with zero live outbound sends", async () => {
      const targetTicketId = ticketIds[1];
      const origFetch = globalThis.fetch;
      const prevProvider = process.env.AI_PROVIDER;
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevRetryBase = process.env.AI_PROVIDER_RETRY_BASE_MS;
      process.env.AI_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = "test-mock-gemini-key";
      process.env.AI_PROVIDER_RETRY_BASE_MS = "10";

      let chatAttempts = 0;
      try {
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes(":generateContent")) {
            chatAttempts++;
            if (chatAttempts === 1) {
              return new Response('{"error":{"code":429,"message":"Simulated 429 burst"}}', {
                status: 429,
              });
            }
            if (chatAttempts === 2) {
              return new Response('{"error":{"code":500,"message":"Simulated 500 error"}}', {
                status: 500,
              });
            }
            return new Response(
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          text: JSON.stringify({
                            decision: "auto_reply",
                            confidence: 0.94,
                            reasoning: "Grounded in Original Karungali Malai product catalog chunk.",
                            customerReplyDraft:
                              "Hi there,\n\nThe Original Karungali Malai 108-Beads Ebony Wood is available at ₹699 (MRP ₹1,487) and comes with Government Lab Certification.\n\n— Team Satmi",
                            shouldResolveTicket: true,
                            suggestedPriority: "normal",
                            suggestedTags: ["AI Answered", "product"],
                            questionForAdmin: "",
                            missingKnowledgeTopic: "",
                            humanActionCategory: "",
                            humanActionSummary: "",
                            citedDocumentIds: [],
                          }),
                        },
                      ],
                    },
                  },
                ],
                usageMetadata: {
                  promptTokenCount: 420,
                  candidatesTokenCount: 85,
                  totalTokenCount: 505,
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes(":embedContent")) {
            const vec = Array.from({ length: 768 }, (_, idx) => Math.cos(idx + 1) * 0.04);
            return new Response(
              JSON.stringify({ embedding: { values: vec } }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return origFetch(input, init);
        }) as typeof fetch;

        const aiRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: { action: "ai_run_ticket", ticketId: targetTicketId },
          }),
        );
        assert.equal(aiRes.status, 200);
        const aiJson = (await aiRes.json()) as {
          ok: boolean;
          provider: string;
          safeModeActive: boolean;
          aiStatus: string;
          decision: { decision: string; customerReplyDraft: string };
        };
        assert.equal(aiJson.ok, true);
        assert.equal(aiJson.provider, "gemini");
        assert.equal(aiJson.safeModeActive, true);
        assert.equal(aiJson.aiStatus, "draft_ready");
        assert.equal(aiJson.decision.decision, "auto_reply");
        assert.equal(chatAttempts, 3);

        // Verify draft is saved strictly as 'ai_draft' and ZERO live outbound rows exist for this ticket
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          const outboundRows = await db
            .prepare(
              "SELECT delivery_status FROM support_messages WHERE ticket_id = ? AND direction = 'outbound'",
            )
            .bind(targetTicketId)
            .all<{ delivery_status: string }>();
          assert.equal(outboundRows.results.length, 1);
          assert.equal(outboundRows.results[0].delivery_status, "ai_draft");
        });
      } finally {
        globalThis.fetch = origFetch;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevRetryBase === undefined) delete process.env.AI_PROVIDER_RETRY_BASE_MS;
        else process.env.AI_PROVIDER_RETRY_BASE_MS = prevRetryBase;
      }
    });

    await t.test("6. Per-account login lockout isolates failing account without blocking sibling accounts on same IP", async () => {
      const testIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
      const makeSignInReq = (email: string, password: string) =>
        new Request(`${ORIGIN}/api/auth/sign-in`, {
          method: "POST",
          headers: {
            host: "127.0.0.1:5010",
            origin: ORIGIN,
            "content-type": "application/json",
            "x-forwarded-for": testIp,
          },
          body: JSON.stringify({ email, password }),
        });

      try {
        for (let i = 0; i < 5; i++) {
          const failRes = await signInPOST(makeSignInReq(adminUser.email, "WrongPass!999"));
          assert.equal(failRes.status, 401);
        }

        // 6th attempt on locked account is blocked (429)
        const lockedRes = await signInPOST(makeSignInReq(adminUser.email, "TestPass123!"));
        assert.equal(lockedRes.status, 429);

        // Sibling account on the EXACT same IP signs in cleanly (200)
        const siblingRes = await signInPOST(makeSignInReq(managerUser.email, "TestPass123!"));
        assert.equal(siblingRes.status, 200);
        const siblingJson = (await siblingRes.json()) as { ok: boolean };
        assert.equal(siblingJson.ok, true);
      } finally {
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          await db
            .prepare("DELETE FROM auth_login_attempts WHERE key LIKE ? OR key LIKE ?")
            .bind(`%${testIp}%`, `%${adminUser.email}%`)
            .run();
        });
      }
    });

    await t.test("7. Security Monitoring Agent blocks phone-mismatch leak & irrelevant AI memory updates and moves them to Admin Approval", async () => {
      const createdReviewIds: string[] = [];
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;

      try {
        // Tag ticket[0] with Phone Mismatch & Unverified Customer
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          await db
            .prepare("UPDATE support_tickets SET tags = '[\"Phone Mismatch\",\"Unverified Customer\"]'::jsonb WHERE id = ?")
            .bind(ticketIds[0])
            .run();
        });

        // 1. Agent types random "i dont know" into Craft with AI -> blocked & moved to Admin Approval!
        const craftBlockedRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "ai_paraphrase_reply",
              ticketId: ticketIds[0],
              customerQuery: "Tell me status of order #SI0727027",
              draftResponse: "i dont know",
            },
          }),
        );
        assert.equal(craftBlockedRes.status, 200);
        const craftBlockedJson = (await craftBlockedRes.json()) as {
          ok: boolean;
          blockedByMonitor?: boolean;
          reviewId?: string;
          paraphrasedReply: string;
          securityAlert?: { flags: Array<{ code: string }> };
        };
        assert.equal(craftBlockedJson.blockedByMonitor, true);
        assert.equal(craftBlockedJson.paraphrasedReply, "");
        assert.ok(craftBlockedJson.reviewId);
        createdReviewIds.push(craftBlockedJson.reviewId!);
        assert.ok(
          craftBlockedJson.securityAlert?.flags.some(
            (f) => f.code === "random_or_low_effort_instruction",
          ),
        );

        // 1b. Unauthorized refund promise ("we will give the money back") on restricted ticket -> blocked by Policy Violation AND Repeat Anomaly (2x in 24h)!
        const paraphraseBlockedRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "ai_paraphrase_reply",
              ticketId: ticketIds[0],
              customerQuery: "Kindly refund order #SI0727027",
              draftResponse: "we will give the money back",
            },
          }),
        );
        assert.equal(paraphraseBlockedRes.status, 200);
        const paraphraseBlockedJson = (await paraphraseBlockedRes.json()) as {
          ok: boolean;
          blockedByMonitor?: boolean;
          reviewId?: string;
          paraphrasedReply: string;
          securityAlert?: { severity: string; flags: Array<{ code: string }> };
        };
        assert.equal(paraphraseBlockedJson.blockedByMonitor, true);
        assert.equal(paraphraseBlockedJson.paraphrasedReply, "");
        assert.ok(paraphraseBlockedJson.reviewId);
        createdReviewIds.push(paraphraseBlockedJson.reviewId!);
        assert.equal(paraphraseBlockedJson.securityAlert?.severity, "critical");
        assert.ok(
          paraphraseBlockedJson.securityAlert?.flags.some((f) => f.code === "policy_violation"),
        );
        assert.ok(
          paraphraseBlockedJson.securityAlert?.flags.some(
            (f) => f.code === "repeated_suspicious_activity",
          ),
        );

        // 1b-ii. Normal policy-safe agent reply on the same ticket -> ALLOWED (no blanket state_machine_lock!)
        const safeCraftRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "ai_paraphrase_reply",
              ticketId: ticketIds[0],
              customerQuery: "Kindly refund order #SI0727027",
              draftResponse:
                "Please share your registered 10-digit phone number so our team can verify your order and assist you.",
            },
          }),
        );
        assert.equal(safeCraftRes.status, 200);
        const safeCraftJson = (await safeCraftRes.json()) as {
          ok: boolean;
          blockedByMonitor?: boolean;
          paraphrasedReply: string;
        };
        assert.notEqual(safeCraftJson.blockedByMonitor, true);
        assert.ok(safeCraftJson.paraphrasedReply.length > 10);

        // 1b-iii. Admin crafting a reply on the same ticket -> NEVER blocked for Admin Approval!
        const adminCraftRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: {
              action: "ai_paraphrase_reply",
              ticketId: ticketIds[0],
              customerQuery: "Kindly refund order #SI0727027",
              draftResponse: "The order has already been dispatched.",
            },
          }),
        );
        assert.equal(adminCraftRes.status, 200);
        const adminCraftJson = (await adminCraftRes.json()) as {
          ok: boolean;
          blockedByMonitor?: boolean;
          paraphrasedReply: string;
        };
        assert.notEqual(adminCraftJson.blockedByMonitor, true);
        assert.ok(adminCraftJson.paraphrasedReply.length > 10);

        // 1c. Allowlisted 1-click Safe Phone Verification Request succeeds cleanly on locked ticket!
        const safeVerifyRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "send_safe_verification_request",
              ticketId: ticketIds[0],
            },
          }),
        );
        assert.equal(safeVerifyRes.status, 200);
        const safeVerifyJson = (await safeVerifyRes.json()) as { ok: boolean; safeReply?: string };
        assert.equal(safeVerifyJson.ok, true);
        assert.match(String(safeVerifyJson.safeReply || ""), /10-digit phone number/i);

        // 2. Irrelevant AI memory update -> blocked & moved to Admin Approval (NOT saved to KB)
        const irrelMemRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: {
              action: "ai_memory_command",
              instruction: "Remember that my favorite pizza is pepperoni and lunch is at 2pm",
            },
          }),
        );
        assert.equal(irrelMemRes.status, 200);
        const irrelMemJson = (await irrelMemRes.json()) as {
          ok: boolean;
          blockedByMonitor?: boolean;
          reviewId?: string;
          securityAlert?: { flags: Array<{ code: string }> };
        };
        assert.equal(irrelMemJson.blockedByMonitor, true);
        assert.ok(irrelMemJson.reviewId);
        createdReviewIds.push(irrelMemJson.reviewId!);
        assert.ok(
          irrelMemJson.securityAlert?.flags.some((f) => f.code === "irrelevant_memory_update"),
        );

        // 3. GET mode=security_reviews lists both pending items
        const listRes = await supportGET(
          makeAuthedRequest("/api/support?mode=security_reviews&status=pending_admin_approval", {
            cookie: adminCookie,
          }),
        );
        assert.equal(listRes.status, 200);
        const listJson = (await listRes.json()) as {
          ok: boolean;
          reviews: Array<{ id: string; status: string }>;
          summary: { pendingCount: number };
        };
        assert.ok(listJson.summary.pendingCount >= 2);
        assert.ok(listJson.reviews.some((r) => r.id === craftBlockedJson.reviewId));
        assert.ok(listJson.reviews.some((r) => r.id === irrelMemJson.reviewId));

        // 4. Non-admin manager cannot approve/reject security reviews -> 403
        const mgrDecideRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: managerCookie,
            body: {
              action: "security_review_decide",
              reviewId: irrelMemJson.reviewId,
              decision: "reject",
            },
          }),
        );
        assert.equal(mgrDecideRes.status, 403);

        // 5. Admin rejects the irrelevant memory update -> marked rejected
        const rejectMemRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: {
              action: "security_review_decide",
              reviewId: irrelMemJson.reviewId,
              decision: "reject",
              reviewNotes: "Irrelevant off-topic entry rejected",
            },
          }),
        );
        assert.equal(rejectMemRes.status, 200);
        const rejectMemJson = (await rejectMemRes.json()) as {
          ok: boolean;
          review: { status: string };
        };
        assert.equal(rejectMemJson.review.status, "rejected");

        // 6. Admin approves the held response with a verified privacy-safe reply
        const approveRespRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: {
              action: "security_review_decide",
              reviewId: craftBlockedJson.reviewId,
              decision: "approve",
              approvedResponse:
                "Hi, for your privacy, please share the registered 10-digit phone number used for this order so we can verify ownership.",
              reviewNotes: "Sent privacy-safe verification request",
            },
          }),
        );
        assert.equal(approveRespRes.status, 200);
        const approveRespJson = (await approveRespRes.json()) as {
          ok: boolean;
          review: { status: string };
        };
        assert.equal(approveRespJson.review.status, "approved");
      } finally {
        if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevAnthropicKey !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          for (const rid of createdReviewIds) {
            await db.prepare("DELETE FROM support_security_reviews WHERE id = ?").bind(rid).run();
          }
          await db
            .prepare("DELETE FROM support_security_reviews WHERE actor_id IN (?, ?, ?)")
            .bind(adminUser.id, managerUser.id, agentUser.id)
            .run();
        });
      }
    });

    await t.test("3.12 Separated IG/FB Social Comments: webhook separation, post-referenced emoji analysis, auto-hide & moderation API", async () => {
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
      const prevDryRun = process.env.SUPPORT_TEST_DRY_RUN;
      delete process.env.GEMINI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      process.env.SUPPORT_TEST_DRY_RUN = "true";

      const createdCommentIds: string[] = [];
      const createdPostIds: string[] = [];

      try {
        // Count existing support_tickets before webhook comments arrive to guarantee 100% separation!
        let ticketsBefore = 0;
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          const row = await db
            .prepare("SELECT COUNT(*)::int AS cnt FROM support_tickets")
            .first<{ cnt: number }>();
          ticketsBefore = Number(row?.cnt || 0);
        });

        // 1. Signed Instagram abusive comment webhook -> stored in support_social_comments ONLY & auto-hidden!
        const igExtCommentId = `test_ig_abuse_${suffix}`;
        const igExtPostId = `test_ig_post_${suffix}`;
        const igPayload = JSON.stringify({
          object: "instagram",
          entry: [
            {
              id: "ig_account_satmi",
              time: Math.floor(Date.now() / 1000),
              changes: [
                {
                  field: "comments",
                  value: {
                    id: igExtCommentId,
                    text: "Total scam fake brand worst garbage 🤮💩",
                    from: { id: "ig_u_bad", username: "bad_actor_ig" },
                    media: { id: igExtPostId, media_product_type: "REEL" },
                  },
                },
              ],
            },
          ],
        });
        const igSig =
          "sha256=" +
          createHmac("sha256", process.env.META_APP_SECRET!).update(igPayload).digest("hex");
        const igHookRes = await metaWebhookPOST(
          makeAuthedRequest("/api/support/meta/webhook", {
            method: "POST",
            rawBody: igPayload,
            headers: { "x-hub-signature-256": igSig },
          }),
        );
        assert.equal(igHookRes.status, 200);
        const igHookJson = (await igHookRes.json()) as {
          ok: boolean;
          processed: number;
          commentsProcessed: number;
          commentIds: string[];
          commentModeration?: { processed: number; autoHidden: number; hideSuggested: number };
        };
        assert.equal(igHookJson.ok, true);
        assert.equal(igHookJson.processed, 0); // Zero DM tickets created!
        assert.equal(igHookJson.commentsProcessed, 1);
        // In Approval Mode ON (default), AI MUST ONLY suggest hiding — NEVER auto-hide on its own!
        assert.equal(igHookJson.commentModeration?.autoHidden, 0);
        assert.equal(igHookJson.commentModeration?.hideSuggested, 1);
        createdCommentIds.push(`ig_cmt:${igExtCommentId}`);
        createdPostIds.push(`ig_post:${igExtPostId}`);

        // 2. Signed Facebook positive hype emoji comment webhook -> liked & left be!
        const fbExtCommentId = `test_fb_hype_${suffix}`;
        const fbExtPostId = `test_fb_post_${suffix}`;
        const fbPayload = JSON.stringify({
          object: "page",
          entry: [
            {
              id: "fb_page_satmi",
              changes: [
                {
                  field: "feed",
                  value: {
                    item: "comment",
                    verb: "add",
                    comment_id: fbExtCommentId,
                    post_id: fbExtPostId,
                    parent_id: fbExtPostId,
                    message: "🔥🔥😍😍",
                    from: { id: "fb_u_fan", name: "Priya Kapoor" },
                    created_time: Math.floor(Date.now() / 1000),
                  },
                },
              ],
            },
          ],
        });
        const fbSig =
          "sha256=" +
          createHmac("sha256", process.env.META_APP_SECRET!).update(fbPayload).digest("hex");
        const fbHookRes = await metaWebhookPOST(
          makeAuthedRequest("/api/support/meta/webhook", {
            method: "POST",
            rawBody: fbPayload,
            headers: { "x-hub-signature-256": fbSig },
          }),
        );
        assert.equal(fbHookRes.status, 200);
        const fbHookJson = (await fbHookRes.json()) as {
          ok: boolean;
          processed: number;
          commentsProcessed: number;
          commentModeration?: { processed: number; likedOnly: number };
        };
        assert.equal(fbHookJson.processed, 0);
        assert.equal(fbHookJson.commentsProcessed, 1);
        assert.equal(fbHookJson.commentModeration?.likedOnly, 1);
        createdCommentIds.push(`fb_cmt:${fbExtCommentId}`);
        createdPostIds.push(`fb_post:${fbExtPostId}`);

        // Verify ZERO rows were added to support_tickets!
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          const row = await db
            .prepare("SELECT COUNT(*)::int AS cnt FROM support_tickets")
            .first<{ cnt: number }>();
          assert.equal(Number(row?.cnt || 0), ticketsBefore);
        });

        // 3. Simulate FB Flash Sale + playful 💸😭 (post-referenced positive, NOT auto-hidden!)
        const simSaleRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: managerCookie,
            body: {
              action: "social_comment_simulate",
              platform: "facebook",
              postMediaType: "POST",
              postCaption: "Festive Flash Sale is LIVE! Flat 25% OFF on Satmi skincare combos tonight.",
              authorName: "Riya Sharma",
              commentText: "💸😭",
              autoAnalyze: true,
            },
          }),
        );
        assert.equal(simSaleRes.status, 200);
        const simSaleJson = (await simSaleRes.json()) as {
          ok: boolean;
          comment: {
            id: string;
            postId: string;
            sentiment: string;
            emojiOnly: boolean;
            emojiIntentAnalysis: string;
            isHidden: boolean;
            aiReplyDraft: string;
          };
        };
        assert.equal(simSaleJson.comment.sentiment, "positive");
        assert.equal(simSaleJson.comment.emojiOnly, true);
        assert.equal(simSaleJson.comment.isHidden, false);
        assert.ok(simSaleJson.comment.emojiIntentAnalysis.length > 15);
        assert.ok(simSaleJson.comment.aiReplyDraft.length > 10);
        createdCommentIds.push(simSaleJson.comment.id);
        if (simSaleJson.comment.postId) createdPostIds.push(simSaleJson.comment.postId);

        // 4. Filter GET ?mode=social_comments by platform & harmfulOnly
        const igOnlyRes = await supportGET(
          makeAuthedRequest("/api/support?mode=social_comments&platform=instagram&harmfulOnly=1", {
            cookie: agentCookie,
          }),
        );
        assert.equal(igOnlyRes.status, 200);
        const igOnlyJson = (await igOnlyRes.json()) as {
          ok: boolean;
          comments: Array<{ id: string; platform: string; isHidden: boolean; moderationStatus: string }>;
        };
        const abusiveItem = igOnlyJson.comments.find((c) => c.id === `ig_cmt:${igExtCommentId}`);
        assert.ok(abusiveItem);
        assert.equal(abusiveItem.platform, "instagram");
        // Strictly suggest-only in Approval Mode ON: NOT auto-hidden, staged as Hide Suggested ("escalated")
        assert.equal(abusiveItem.isHidden, false);
        assert.equal(abusiveItem.moderationStatus, "escalated");
        assert.ok(igOnlyJson.comments.every((c) => c.platform === "instagram"));

        // 4b. Human approves hide -> now hidden; and revert-all-AI-hides cleanly unhides AI-hidden comments
        const manualHideRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: managerCookie,
            body: {
              action: "social_comment_hide",
              commentId: `ig_cmt:${igExtCommentId}`,
              hide: true,
            },
          }),
        );
        assert.equal(manualHideRes.status, 200);
        const manualHideJson = (await manualHideRes.json()) as {
          ok: boolean;
          comment: { isHidden: boolean; moderationStatus: string };
        };
        assert.equal(manualHideJson.comment.isHidden, true);
        assert.equal(manualHideJson.comment.moderationStatus, "hidden_manual");

        // Simulate an AI-hidden row and verify social_comment_revert_ai_hides unhides it cleanly
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          await db
            .prepare("UPDATE support_social_comments SET hidden_by = 'ai_moderator', moderation_status = 'auto_hidden' WHERE id = ?")
            .bind(`ig_cmt:${igExtCommentId}`)
            .run();
        });
        const revertAiHidesRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: managerCookie,
            body: { action: "social_comment_revert_ai_hides" },
          }),
        );
        assert.equal(revertAiHidesRes.status, 200);
        const revertJson = (await revertAiHidesRes.json()) as {
          ok: boolean;
          reverted: number;
          revertedCommentIds: string[];
        };
        assert.ok(revertJson.reverted >= 1);
        assert.ok(revertJson.revertedCommentIds.includes(`ig_cmt:${igExtCommentId}`));

        // 5. Manual reply, unhide, and RBAC checks
        const replyRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: {
              action: "social_comment_reply",
              commentId: simSaleJson.comment.id,
              replyText: "So excited for you to grab the sale! Shop via our bio link 💛",
              alsoLike: true,
            },
          }),
        );
        assert.equal(replyRes.status, 200);
        const replyJson = (await replyRes.json()) as {
          ok: boolean;
          comment: { moderationStatus: string; replyStatus: string; isLiked: boolean };
        };
        assert.equal(replyJson.comment.moderationStatus, "replied");
        assert.equal(replyJson.comment.replyStatus, "sent");
        assert.equal(replyJson.comment.isLiked, true);

        const unhideRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: managerCookie,
            body: {
              action: "social_comment_hide",
              commentId: `ig_cmt:${igExtCommentId}`,
              hide: false,
            },
          }),
        );
        assert.equal(unhideRes.status, 200);
        const unhideJson = (await unhideRes.json()) as {
          ok: boolean;
          comment: { isHidden: boolean; moderationStatus: string };
        };
        assert.equal(unhideJson.comment.isHidden, false);
        assert.equal(unhideJson.comment.moderationStatus, "unhidden");

        // RBAC: agent cannot update moderation settings or run simulator; viewer gets 403 on list
        const agentSettingsRes = await supportPOST(
          makeAuthedRequest("/api/support", {
            method: "POST",
            cookie: agentCookie,
            body: { action: "social_comment_settings_update", autoHideSensitivity: "strict" },
          }),
        );
        assert.equal(agentSettingsRes.status, 403);

        const viewerListRes = await supportGET(
          makeAuthedRequest("/api/support?mode=social_comments", { cookie: viewerCookie }),
        );
        assert.equal(viewerListRes.status, 403);

        // 6. Strict Approval Mode lock: even when comment auto_reply_enabled=TRUE,
        // if dashboard Approval Mode is ON, AI MUST NOT auto-send — it must stage draft_ready
        // for human Approve & Send, Redraft, or Decline!
        let prevApprovalMode = true;
        let prevAutoReply = false;
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          const aiRow = await db
            .prepare("SELECT approval_mode_enabled FROM support_ai_settings WHERE id = 'default'")
            .first<{ approval_mode_enabled?: boolean }>();
          prevApprovalMode = aiRow?.approval_mode_enabled !== false;
          const scRow = await db
            .prepare("SELECT auto_reply_enabled FROM support_social_comment_settings WHERE id = 'default'")
            .first<{ auto_reply_enabled?: boolean }>();
          prevAutoReply = scRow?.auto_reply_enabled === true;
          await db
            .prepare("UPDATE support_ai_settings SET approval_mode_enabled = TRUE WHERE id = 'default'")
            .run();
          await db
            .prepare("UPDATE support_social_comment_settings SET auto_reply_enabled = TRUE WHERE id = 'default'")
            .run();
        });

        try {
          const approvalSimRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "social_comment_simulate",
                platform: "instagram",
                postCaption: "Satmi Daily Barrier Moisturizer — fragrance-free hydration!",
                authorUsername: "@curious_buyer",
                commentText: "Price please? Is this good for dry skin?",
                autoAnalyze: true,
              },
            }),
          );
          assert.equal(approvalSimRes.status, 200);
          const approvalSimJson = (await approvalSimRes.json()) as {
            ok: boolean;
            comment: {
              id: string;
              postId: string;
              moderationStatus: string;
              replyStatus: string;
              replyText: string;
              aiReplyDraft: string;
            };
          };
          createdCommentIds.push(approvalSimJson.comment.id);
          if (approvalSimJson.comment.postId) createdPostIds.push(approvalSimJson.comment.postId);

          // MUST NOT auto-send in Approval Mode!
          assert.equal(approvalSimJson.comment.moderationStatus, "draft_ready");
          assert.equal(approvalSimJson.comment.replyStatus, "draft");
          assert.equal(approvalSimJson.comment.replyText, "");
          assert.ok(approvalSimJson.comment.aiReplyDraft.length > 10);

          // Redraft with human guidance — still MUST stay draft_ready (never auto-sent)
          const redraftRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "social_comment_redraft",
                commentId: approvalSimJson.comment.id,
                declineReason: "Mention free shipping over Rs 999",
                instruction: "Yes, it is ideal for dry skin and ships free on orders above Rs 999! Check the link in bio.",
              },
            }),
          );
          assert.equal(redraftRes.status, 200);
          const redraftJson = (await redraftRes.json()) as {
            ok: boolean;
            replyDraft: string;
            comment: { moderationStatus: string; replyStatus: string; replyText: string };
          };
          assert.match(redraftJson.replyDraft, /999/);
          assert.equal(redraftJson.comment.moderationStatus, "draft_ready");
          assert.equal(redraftJson.comment.replyStatus, "draft");
          assert.equal(redraftJson.comment.replyText, "");

          // Decline & Discard — clears draft and sends NOTHING publicly!
          const declineDiscardRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "social_comment_decline",
                commentId: approvalSimJson.comment.id,
                declineReason: "Prefer not to reply publicly to this one",
              },
            }),
          );
          assert.equal(declineDiscardRes.status, 200);
          const declineDiscardJson = (await declineDiscardRes.json()) as {
            ok: boolean;
            outcome: string;
            comment: {
              moderationStatus: string;
              replyStatus: string;
              replyText: string;
              aiReplyDraft: string;
            };
          };
          assert.equal(declineDiscardJson.outcome, "discarded_ignored");
          assert.equal(declineDiscardJson.comment.moderationStatus, "ignored");
          assert.equal(declineDiscardJson.comment.replyStatus, "none");
          assert.equal(declineDiscardJson.comment.replyText, "");
          assert.equal(declineDiscardJson.comment.aiReplyDraft, "");

          // 7. Bulk moderation actions, mandatory decline reason, audit visibility & agent parity
          const bulkSeedIds: string[] = [];
          for (let i = 0; i < 3; i++) {
            const simRes = await supportPOST(
              makeAuthedRequest("/api/support", {
                method: "POST",
                cookie: managerCookie, // Seed test comments as manager, then moderate as support_agent
                body: {
                  action: "social_comment_simulate",
                  platform: "instagram",
                  postCaption: "Satmi Herbal Glow Oil — cold pressed botanical care",
                  authorUsername: `@bulk_user_${i}_${suffix}`,
                  commentText: `How much does bottle #${i + 1} cost and is it good for winter?`,
                  autoAnalyze: true,
                },
              }),
            );
            assert.equal(simRes.status, 200);
            const simJson = (await simRes.json()) as {
              ok: boolean;
              comment: { id: string; postId: string; moderationStatus: string };
            };
            bulkSeedIds.push(simJson.comment.id);
            createdCommentIds.push(simJson.comment.id);
            if (simJson.comment.postId) createdPostIds.push(simJson.comment.postId);
            assert.equal(simJson.comment.moderationStatus, "draft_ready");
          }

          // 7a. Support agent is NOT 403 on batch social_comment_analyze
          const agentAnalyzeRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "social_comment_analyze", limit: 2 },
            }),
          );
          assert.equal(agentAnalyzeRes.status, 200);

          // 7b. Bulk decline MUST fail with 400 if declineReason is missing or < 3 chars
          const badBulkDeclineRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: {
                action: "social_comment_bulk",
                bulkAction: "decline",
                commentIds: [bulkSeedIds[0]],
                declineReason: "no",
              },
            }),
          );
          assert.equal(badBulkDeclineRes.status, 400);

          // 7c. Bulk decline WITH valid mandatory reason persists audit metadata visible to Admin & Agent
          const bulkDeclineReason = "Already handled via customer phone call — no public reply needed";
          const okBulkDeclineRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: {
                action: "social_comment_bulk",
                bulkAction: "decline",
                commentIds: [bulkSeedIds[0], bulkSeedIds[1]],
                declineReason: bulkDeclineReason,
                hideAfterDecline: false,
              },
            }),
          );
          assert.equal(okBulkDeclineRes.status, 200);
          const okBulkDeclineJson = (await okBulkDeclineRes.json()) as {
            ok: boolean;
            succeeded: number;
            failed: number;
            notice: string;
          };
          assert.equal(okBulkDeclineJson.succeeded, 2);
          assert.equal(okBulkDeclineJson.failed, 0);

          // Both Admin and Agent see declined items via status=declined filter & summary.declinedCount
          for (const cookie of [adminCookie, agentCookie]) {
            const declinedListRes = await supportGET(
              makeAuthedRequest("/api/support?mode=social_comments&status=declined", { cookie }),
            );
            assert.equal(declinedListRes.status, 200);
            const declinedListJson = (await declinedListRes.json()) as {
              comments: Array<{
                id: string;
                declinedReason: string;
                declinedByName: string;
                declinedAt: string | null;
                declinedDraftSnapshot: string;
                aiReplyDraft: string;
              }>;
              summary: { declinedCount: number };
            };
            assert.ok(declinedListJson.summary.declinedCount >= 2);
            for (const targetId of [bulkSeedIds[0], bulkSeedIds[1]]) {
              const found = declinedListJson.comments.find((c) => c.id === targetId);
              assert.ok(found, `Declined comment ${targetId} should appear in status=declined view`);
              assert.equal(found.declinedReason, bulkDeclineReason);
              assert.equal(found.declinedByName, agentUser.name);
              assert.ok(found.declinedAt);
              assert.ok(found.declinedDraftSnapshot.length > 5);
              assert.equal(found.aiReplyDraft, "");
            }
          }

          // 7d. Bulk hide -> clears draft & marks hidden_manual; Bulk unhide -> restores unhidden
          const bulkHideRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: {
                action: "social_comment_bulk",
                bulkAction: "hide",
                commentIds: [bulkSeedIds[2]],
              },
            }),
          );
          assert.equal(bulkHideRes.status, 200);
          const bulkHideJson = (await bulkHideRes.json()) as { succeeded: number; failed: number };
          assert.equal(bulkHideJson.succeeded, 1);
          assert.equal(bulkHideJson.failed, 0);

          const hiddenCheckRes = await supportGET(
            makeAuthedRequest("/api/support?mode=social_comments&status=hidden", { cookie: adminCookie }),
          );
          assert.equal(hiddenCheckRes.status, 200);
          const hiddenCheckJson = (await hiddenCheckRes.json()) as {
            comments: Array<{ id: string; isHidden: boolean; moderationStatus: string; aiReplyDraft: string }>;
          };
          const hidden2 = hiddenCheckJson.comments.find((c) => c.id === bulkSeedIds[2]);
          assert.ok(hidden2, "Bulk-hidden comment should appear in hidden view");
          assert.equal(hidden2.isHidden, true);
          assert.equal(hidden2.moderationStatus, "hidden_manual");
          assert.equal(hidden2.aiReplyDraft, "");

          const bulkUnhideRes = await supportPOST(
            makeAuthedRequest("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: {
                action: "social_comment_bulk",
                bulkAction: "unhide",
                commentIds: [bulkSeedIds[2]],
              },
            }),
          );
          assert.equal(bulkUnhideRes.status, 200);
          const bulkUnhideJson = (await bulkUnhideRes.json()) as { succeeded: number; failed: number };
          assert.equal(bulkUnhideJson.succeeded, 1);
          assert.equal(bulkUnhideJson.failed, 0);

          const unhiddenCheckRes = await supportGET(
            makeAuthedRequest("/api/support?mode=social_comments&status=all", { cookie: agentCookie }),
          );
          assert.equal(unhiddenCheckRes.status, 200);
          const unhiddenCheckJson = (await unhiddenCheckRes.json()) as {
            comments: Array<{ id: string; isHidden: boolean; moderationStatus: string }>;
          };
          const unhidden2 = unhiddenCheckJson.comments.find((c) => c.id === bulkSeedIds[2]);
          assert.ok(unhidden2);
          assert.equal(unhidden2.isHidden, false);
          assert.equal(unhidden2.moderationStatus, "unhidden");

          // 8. Live Meta Graph API form-encoding & native IG manual reply/hide sync on existing comments
          const prevFetch = globalThis.fetch;
          let existingIgAccount: Record<string, unknown> | null = null;
          const livePostExtId = `1790000001${suffix.replace(/[^0-9]/g, "").slice(0, 6)}`;
          const liveCommentExtId1 = `1800000001${suffix.replace(/[^0-9]/g, "").slice(0, 6)}`;
          const liveCommentExtId2 = `1800000002${suffix.replace(/[^0-9]/g, "").slice(0, 6)}`;
          const livePostRowId = `sp_live_${suffix}`;
          const liveCommentRowId1 = `sc_live_reply_${suffix}`;
          const liveCommentRowId2 = `sc_live_hide_${suffix}`;
          createdPostIds.push(livePostRowId);
          createdCommentIds.push(liveCommentRowId1, liveCommentRowId2, `ig_cmt:reply_native_${suffix}`);

          try {
            process.env.SUPPORT_TEST_DRY_RUN = "false";
            await withRequestDatabase(async () => {
              const db = await operationsDb();
              existingIgAccount = await db
                .prepare("SELECT * FROM support_social_accounts WHERE channel = 'instagram'")
                .first<Record<string, unknown>>();
              await db
                .prepare(
                  `INSERT INTO support_social_accounts
                     (channel, account_id, account_name, username, page_id, encrypted_access_token, updated_at)
                   VALUES ('instagram', 'ig_biz_test_acct', 'Satmi Official', 'satmi_official', 'fb_page_test', ?, NOW())
                   ON CONFLICT (channel) DO UPDATE SET
                     account_id = EXCLUDED.account_id,
                     account_name = EXCLUDED.account_name,
                     username = EXCLUDED.username,
                     page_id = EXCLUDED.page_id,
                     encrypted_access_token = EXCLUDED.encrypted_access_token,
                     updated_at = NOW()`,
                )
                .bind(encryptTestToken("test-ig-access-token"))
                .run();

              // Seed an existing post + 2 existing pending/draft comments as if synced earlier
              await db
                .prepare(
                  `INSERT INTO support_social_posts (id, platform, external_post_id, caption, media_type)
                   VALUES (?, 'instagram', ?, 'Satmi Festive Launch Post', 'REEL')`,
                )
                .bind(livePostRowId, livePostExtId)
                .run();
              await db
                .prepare(
                  `INSERT INTO support_social_comments
                     (id, platform, external_comment_id, external_post_id, post_id, author_username, author_name, comment_text, moderation_status, reply_status, ai_reply_draft)
                   VALUES
                     (?, 'instagram', ?, ?, ?, '@customer_one', 'Customer One', ?, 'draft_ready', 'draft', 'Old AI draft'),
                     (?, 'instagram', ?, ?, ?, '@customer_two', 'Customer Two', ?, 'escalated', 'none', '')`,
                )
                .bind(
                  liveCommentRowId1,
                  liveCommentExtId1,
                  livePostExtId,
                  livePostRowId,
                  "Is this in stock?",
                  liveCommentRowId2,
                  liveCommentExtId2,
                  livePostExtId,
                  livePostRowId,
                  "Spam link here",
                )
                .run();

              // 8a. Verify hideMetaComment sends form-urlencoded `hide=true`, rejects `{ success: false }`, and flags deleted comments
              const recordedCalls: Array<{ url: string; contentType: string; body: string }> = [];
              globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input);
                const headers = new Headers(init?.headers);
                const body = typeof init?.body === "string" ? init.body : "";
                recordedCalls.push({
                  url,
                  contentType: headers.get("content-type") || "",
                  body,
                });

                if (url.includes("1800000000999")) {
                  return new Response(JSON.stringify({ success: false }), { status: 200 });
                }
                if (url.includes("1800000000404")) {
                  return new Response(
                    JSON.stringify({
                      error: { message: "Object with ID does not exist", code: 100, error_subcode: 33 },
                    }),
                    { status: 400 },
                  );
                }
                if (url.includes("/media?")) {
                  return new Response(
                    JSON.stringify({
                      data: [
                        {
                          id: livePostExtId,
                          caption: "Satmi Festive Launch Post",
                          media_type: "REEL",
                          comments: {
                            data: [
                              {
                                id: liveCommentExtId1,
                                text: "Is this in stock?",
                                username: "customer_one",
                                hidden: false,
                                replies: {
                                  data: [
                                    {
                                      id: `reply_native_${suffix}`,
                                      text: "Yes, freshly restocked today!",
                                      username: "satmi_official",
                                      timestamp: new Date().toISOString(),
                                    },
                                  ],
                                },
                              },
                              {
                                id: liveCommentExtId2,
                                text: "Spam link here",
                                username: "customer_two",
                                hidden: true,
                              },
                            ],
                          },
                        },
                      ],
                    }),
                    { status: 200 },
                  );
                }
                return new Response(JSON.stringify({ success: true }), { status: 200 });
              }) as typeof fetch;

              const okHide = await hideMetaComment("instagram", liveCommentExtId2, true);
              assert.equal(okHide.ok, true);
              assert.equal(recordedCalls[0].contentType, "application/x-www-form-urlencoded");
              assert.equal(recordedCalls[0].body, "hide=true");

              const refusedHide = await hideMetaComment("instagram", "1800000000999", true);
              assert.equal(refusedHide.ok, false);
              assert.match(refusedHide.error || "", /success: false/i);

              const deletedHide = await hideMetaComment("instagram", "1800000000404", true);
              assert.equal(deletedHide.ok, false);
              assert.equal(deletedHide.notFoundOnPlatform, true);

              // 8b. Run syncMetaSocialComments and verify BOTH existing comments pick up native IG reply & native IG hide
              const syncResult = await syncMetaSocialComments(0);
              assert.ok(syncResult.updatedExisting >= 2, `Expected >=2 existing comments updated, got ${syncResult.updatedExisting}`);

              const synced1 = await db
                .prepare("SELECT moderation_status, reply_status, reply_text, replied_by, ai_reply_draft FROM support_social_comments WHERE id = ?")
                .bind(liveCommentRowId1)
                .first<{
                  moderation_status: string;
                  reply_status: string;
                  reply_text: string;
                  replied_by: string;
                  ai_reply_draft: string;
                }>();
              assert.equal(synced1?.moderation_status, "replied");
              assert.equal(synced1?.reply_status, "sent");
              assert.equal(synced1?.reply_text, "Yes, freshly restocked today!");
              assert.equal(synced1?.replied_by, "native_meta");
              assert.equal(synced1?.ai_reply_draft, "");

              const synced2 = await db
                .prepare("SELECT is_hidden, moderation_status, hidden_by FROM support_social_comments WHERE id = ?")
                .bind(liveCommentRowId2)
                .first<{ is_hidden: boolean; moderation_status: string; hidden_by: string }>();
              assert.equal(synced2?.is_hidden, true);
              assert.equal(synced2?.moderation_status, "hidden_manual");
              assert.equal(synced2?.hidden_by, "native_meta");
            });
          } finally {
            globalThis.fetch = prevFetch;
            process.env.SUPPORT_TEST_DRY_RUN = "true";
            await withRequestDatabase(async () => {
              const db = await operationsDb();
              if (existingIgAccount) {
                await db
                  .prepare(
                    `UPDATE support_social_accounts
                     SET account_id = ?, account_name = ?, username = ?, page_id = ?, encrypted_access_token = ?
                     WHERE channel = 'instagram'`,
                  )
                  .bind(
                    existingIgAccount.account_id,
                    existingIgAccount.account_name,
                    existingIgAccount.username,
                    existingIgAccount.page_id,
                    existingIgAccount.encrypted_access_token,
                  )
                  .run();
              } else {
                await db
                  .prepare("DELETE FROM support_social_accounts WHERE channel = 'instagram'")
                  .run();
              }
            });
          }
        } finally {
          await withRequestDatabase(async () => {
            const db = await operationsDb();
            await db
              .prepare("UPDATE support_ai_settings SET approval_mode_enabled = ? WHERE id = 'default'")
              .bind(prevApprovalMode)
              .run();
            await db
              .prepare("UPDATE support_social_comment_settings SET auto_reply_enabled = ? WHERE id = 'default'")
              .bind(prevAutoReply)
              .run();
          });
        }
      } finally {
        if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevAnthropicKey !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
        if (prevDryRun !== undefined) process.env.SUPPORT_TEST_DRY_RUN = prevDryRun;
        else delete process.env.SUPPORT_TEST_DRY_RUN;
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          for (const cid of createdCommentIds) {
            await db.prepare("DELETE FROM support_social_comments WHERE id = ?").bind(cid).run();
          }
          for (const pid of createdPostIds) {
            await db.prepare("DELETE FROM support_social_posts WHERE id = ?").bind(pid).run();
          }
        });
      }
    });
  } finally {
    // Clean up all Layer 3 test fixtures
    await withRequestDatabase(async () => {
      const db = await operationsDb();
      if (badLogId !== null) {
        await db.prepare("DELETE FROM activity_logs WHERE id = ?").bind(badLogId).run();
      }
      for (const tid of ticketIds) {
        await db.prepare("DELETE FROM support_security_reviews WHERE ticket_id = ?").bind(tid).run();
        await db.prepare("DELETE FROM support_ai_token_usage WHERE ticket_id = ?").bind(tid).run();
        await db.prepare("DELETE FROM support_ai_escalations WHERE ticket_id = ?").bind(tid).run();
        await db.prepare("DELETE FROM support_events WHERE ticket_id = ?").bind(tid).run();
        await db.prepare("DELETE FROM support_messages WHERE ticket_id = ?").bind(tid).run();
        await db.prepare("DELETE FROM support_tickets WHERE id = ?").bind(tid).run();
      }
      for (const u of [adminUser, managerUser, agentUser, viewerUser]) {
        await db.prepare("DELETE FROM dashboard_sessions WHERE user_id = ?").bind(u.id).run();
        await db.prepare("DELETE FROM support_agents WHERE user_id = ?").bind(u.id).run();
        await db.prepare("DELETE FROM auth_users WHERE id = ?").bind(u.id).run();
      }
      await db.close();
    });
  }
});
