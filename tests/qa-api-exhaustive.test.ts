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
import { GET as delayedExportGET } from "../app/api/support/delayed-orders/export/route";
import { findAndLinkOrderForTicket, retrieveStoreContext } from "../lib/operations/rag";
import { GET as attachmentGET } from "../app/api/support/attachment/route";
import { GET as csatGET, POST as csatPOST } from "../app/api/support/csat/route";
import { GET as streamGET } from "../app/api/support/stream/route";
import { GET as logsGET } from "../app/api/logs/route";
import { GET as healthSyncGET } from "../app/api/health/sync/route";
import { GET as cronGET } from "../app/api/cron/support/route";
import { GET as adminUsersGET, POST as adminUsersPOST } from "../app/api/admin/users/route";
import { POST as signInPOST } from "../app/api/auth/sign-in/route";
import { POST as signOutPOST } from "../app/api/auth/sign-out/route";
import { GET as gmailConnectGET } from "../app/api/support/gmail/connect/route";
import { GET as gmailCallbackGET } from "../app/api/support/gmail/callback/route";
import { POST as gmailPushPOST } from "../app/api/support/gmail/push/route";
import {
  GET as metaWebhookGET,
  POST as metaWebhookPOST,
} from "../app/api/support/meta/webhook/route";

// Safety locks: never transmit real customer messages in automated tests
process.env.AI_LIVE_OUTBOUND_ENABLED = "false";
process.env.SUPPORT_TEST_DRY_RUN = "true";
process.env.SESSION_SECRET ||= "qa-exhaustive-session-secret-satmi-support-2026";
process.env.SUPPORT_TOKEN_KEY ||= Buffer.alloc(32, 9).toString("base64");
process.env.META_APP_SECRET ||= "qa-test-meta-app-secret";
process.env.META_WEBHOOK_VERIFY_TOKEN ||= "qa-test-meta-verify-token";
process.env.GMAIL_PUSH_SERVICE_ACCOUNT ||= "push@satmi-qa.iam.gserviceaccount.com";
process.env.GMAIL_PUSH_AUDIENCE ||= "https://support.satmi.in/api/support/gmail/push";
process.env.CRON_SECRET ||= "qa-test-cron-secret-token";

const ORIGIN = "http://127.0.0.1:5010";

function req(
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

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") || "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : "";
}

test("Exhaustive QA Suite: All 14 API Routes, All Modes/Actions, RBAC Matrix & Regression Checks", async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const adminUser: DashboardUser = {
    id: `usr_qa_admin_${suffix}`,
    email: `qa.admin.${suffix}@satmi.in`,
    name: "QA Admin",
    role: "admin",
  };
  const managerUser: DashboardUser = {
    id: `usr_qa_mgr_${suffix}`,
    email: `qa.mgr.${suffix}@satmi.in`,
    name: "QA Manager",
    role: "support_manager",
  };
  const agentUser: DashboardUser = {
    id: `usr_qa_agent_${suffix}`,
    email: `qa.agent.${suffix}@satmi.in`,
    name: "QA Agent",
    role: "support_agent",
  };
  const viewerUser: DashboardUser = {
    id: `usr_qa_viewer_${suffix}`,
    email: `qa.viewer.${suffix}@satmi.in`,
    name: "QA Viewer",
    role: "user",
  };

  let adminCookie = "";
  let managerCookie = "";
  let agentCookie = "";
  let viewerCookie = "";

  const createdTicketIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdDocIds: string[] = [];
  const createdUserIds: string[] = [];
  let seededOrderId: number | null = null;
  let originalAiSettings: Record<string, unknown> | null = null;
  const qaDomain = `qa-promo-${suffix}.example.com`;
  const qaLockEmail = `qa.lockout.${suffix}@satmi.in`;
  const qaLockIp = `198.51.100.${(parseInt(suffix.slice(0, 2), 16) % 200) + 10}`;

  await withRequestDatabase(async () => {
    const db = await operationsDb();
    await ensureAuthSchema(db);

    // Snapshot original AI settings so we restore everything cleanly in finally
    originalAiSettings =
      (await db
        .prepare("SELECT * FROM support_ai_settings WHERE id = 'default'")
        .first<Record<string, unknown>>()) || null;

    for (const u of [adminUser, managerUser, agentUser, viewerUser]) {
      await db
        .prepare(
          `INSERT INTO auth_users (id, email, encrypted_password, name, role, session_version)
           VALUES (?, ?, crypt('QaStrongPass123!', gen_salt('bf')), ?, ?, 1)
           ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, banned_until = NULL`,
        )
        .bind(u.id, u.email, u.name, u.role)
        .run();

      if (u.role !== "user") {
        await db
          .prepare(
            `INSERT INTO support_agents (user_id, email, name, role, available, max_open_tickets)
             VALUES (?, ?, ?, ?, TRUE, 25)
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

    // Seed an order for customer_search, link_customer, and track_order tests
    const syntheticOrderId = 991001;
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO orders (
           id, channel_order_id, channel_id, channel_name, customer_name,
           customer_email, customer_phone, customer_city, customer_state,
           order_date, created_at, updated_at, status, payment_method,
           payment_status, total, awb, courier, products_json, raw_json, synced_at
         ) VALUES (?, ?, 1, 'Shopify', ?, ?, ?, 'Mumbai', 'Maharashtra', ?, ?, ?, 'IN TRANSIT', 'Prepaid', 'paid', 2499.00, ?, 'Delhivery', '[]', '{}', ?)
         ON CONFLICT (id) DO UPDATE SET channel_order_id = EXCLUDED.channel_order_id, awb = EXCLUDED.awb`,
      )
      .bind(
        syntheticOrderId,
        `SATMI-QA-${suffix.toUpperCase()}`,
        "Ananya QA",
        `ananya.qa.${suffix}@example.com`,
        `98765${suffix.replace(/[^0-9]/g, "1").slice(0, 5).padEnd(5, "4")}`,
        nowIso,
        nowIso,
        nowIso,
        `AWBQA${suffix.toUpperCase()}`,
        nowIso,
      )
      .run();
    seededOrderId = syntheticOrderId;
  });

  try {
    // -----------------------------------------------------------------------
    // 1. Auth Sign-In, Sign-Out & Lockout
    // -----------------------------------------------------------------------
    await t.test("1. /api/auth/sign-in and /api/auth/sign-out lifecycle + CSRF + lockout", async () => {
      // Bad CSRF origin -> 403
      const csrfRes = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          headers: { origin: "https://evil-attacker.test" },
          body: { email: adminUser.email, password: "QaStrongPass123!" },
        }),
      );
      assert.equal(csrfRes.status, 403);

      // Missing fields -> 400
      const missingRes = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          body: { email: "", password: "" },
        }),
      );
      assert.equal(missingRes.status, 400);

      // Valid sign-in -> 200 + session cookie
      const okRes = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          body: { email: adminUser.email, password: "QaStrongPass123!" },
        }),
      );
      assert.equal(okRes.status, 200);
      const issuedToken = extractSessionCookie(okRes);
      assert.ok(issuedToken.length > 20, "Sign-in must issue signed session cookie");

      // Verify newly issued cookie works on /api/support
      const authCheck = await supportGET(req("/api/support?page=1", { cookie: issuedToken }));
      assert.equal(authCheck.status, 200);

      // Sign-out with bad origin -> 403
      const badSignOut = await signOutPOST(
        req("/api/auth/sign-out", {
          method: "POST",
          cookie: issuedToken,
          headers: { origin: "https://evil-attacker.test" },
        }),
      );
      assert.equal(badSignOut.status, 403);

      // Sign-out with Request cookie must revoke session in DB (BUG-04 regression)
      const signOutRes = await signOutPOST(
        req("/api/auth/sign-out", { method: "POST", cookie: issuedToken }),
      );
      assert.equal(signOutRes.status, 200);

      // Reusing revoked token must fail 401
      const afterSignOut = await supportGET(req("/api/support?page=1", { cookie: issuedToken }));
      assert.equal(
        afterSignOut.status,
        401,
        "Revoked session token after /api/auth/sign-out must be rejected with 401",
      );

      // Rate-limit lockout after 5 bad attempts -> 429
      for (let i = 0; i < 5; i++) {
        const badRes = await signInPOST(
          req("/api/auth/sign-in", {
            method: "POST",
            headers: { "x-forwarded-for": qaLockIp },
            body: { email: qaLockEmail, password: "WrongPassword999" },
          }),
        );
        assert.equal(badRes.status, 401);
      }
      const lockedRes = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          headers: { "x-forwarded-for": qaLockIp },
          body: { email: qaLockEmail, password: "WrongPassword999" },
        }),
      );
      assert.equal(lockedRes.status, 429, "6th attempt must trigger 429 lockout");
      assert.ok(Number(lockedRes.headers.get("retry-after") || "0") > 0);
    });

    // -----------------------------------------------------------------------
    // 2. /api/admin/users — Full CRUD, RBAC & Nonexistent User Guards
    // -----------------------------------------------------------------------
    await t.test("2. /api/admin/users RBAC, full CRUD, session revocation & missing-user guards", async () => {
      // Unauthenticated -> 401
      assert.equal((await adminUsersGET(req("/api/admin/users"))).status, 401);
      assert.equal(
        (await adminUsersPOST(req("/api/admin/users", { method: "POST", body: { action: "create" } }))).status,
        401,
      );

      // Non-admin roles -> 403
      for (const c of [managerCookie, agentCookie, viewerCookie]) {
        assert.equal((await adminUsersGET(req("/api/admin/users", { cookie: c }))).status, 403);
        assert.equal(
          (
            await adminUsersPOST(
              req("/api/admin/users", {
                method: "POST",
                cookie: c,
                body: { action: "force_logout", userId: adminUser.id },
              }),
            )
          ).status,
          403,
        );
      }

      // Admin GET with Request cookie -> 200 (BUG-04 regression)
      const listRes = await adminUsersGET(req("/api/admin/users", { cookie: adminCookie }));
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as {
        users: Array<{ id: string; email: string }>;
        currentUserId: string;
      };
      assert.equal(listJson.currentUserId, adminUser.id);
      assert.ok(listJson.users.some((u) => u.id === adminUser.id));

      // Create validation errors: weak password & invalid role
      const weakPw = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            name: "Bad User",
            email: `qa.bad.${suffix}@satmi.in`,
            password: "short",
            role: "support_agent",
          },
        }),
      );
      assert.equal(weakPw.status, 400);

      const badRole = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            name: "Bad Role",
            email: `qa.badrole.${suffix}@satmi.in`,
            password: "ValidPassword123",
            role: "superhacker",
          },
        }),
      );
      assert.equal(badRole.status, 400);

      // Valid user creation -> 201
      const tempEmail = `qa.temp.${suffix}@satmi.in`;
      const createRes = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            name: "QA Temp Agent",
            email: tempEmail,
            password: "TempPassword123",
            role: "support_agent",
          },
        }),
      );
      assert.equal(createRes.status, 201);

      // Duplicate email -> 409
      const dupRes = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            name: "QA Temp Agent 2",
            email: tempEmail,
            password: "TempPassword123",
            role: "support_agent",
          },
        }),
      );
      assert.equal(dupRes.status, 409);

      // Locate created userId
      const listAfter = (await (
        await adminUsersGET(req("/api/admin/users", { cookie: adminCookie }))
      ).json()) as { users: Array<{ id: string; email: string; role: string; banned: boolean }> };
      const tempUser = listAfter.users.find((u) => u.email === tempEmail);
      assert.ok(tempUser, "Created user must appear in GET /api/admin/users");
      createdUserIds.push(tempUser.id);

      // Self-protection guards -> 400
      for (const payload of [
        { action: "set_role", userId: adminUser.id, role: "support_agent" },
        { action: "disable", userId: adminUser.id },
        { action: "delete", userId: adminUser.id },
      ]) {
        const res = await adminUsersPOST(
          req("/api/admin/users", { method: "POST", cookie: adminCookie, body: payload }),
        );
        assert.equal(res.status, 400, `Self-protection failed for ${payload.action}`);
      }

      // Nonexistent userId guard -> 404 (BUG-06 regression: must NOT create phantom support_agents row)
      const ghostId = `usr_ghost_${suffix}`;
      const ghostRoleRes = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "set_role", userId: ghostId, role: "support_agent" },
        }),
      );
      assert.equal(ghostRoleRes.status, 404, "set_role on nonexistent userId must return 404");

      await withRequestDatabase(async () => {
        const db = await operationsDb();
        const phantom = await db
          .prepare("SELECT user_id FROM support_agents WHERE user_id = ?")
          .bind(ghostId)
          .first();
        assert.equal(phantom, null, "Must not insert phantom row into support_agents");
      });

      // Sign in as temp user, then force_logout and verify session revoked
      const tempLoginRes = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          body: { email: tempEmail, password: "TempPassword123" },
        }),
      );
      assert.equal(tempLoginRes.status, 200);
      const tempToken = extractSessionCookie(tempLoginRes);

      const forceOut = await adminUsersPOST(
        req("/api/admin/users", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "force_logout", userId: tempUser.id },
        }),
      );
      assert.equal(forceOut.status, 200);
      assert.equal(
        (await supportGET(req("/api/support?page=1", { cookie: tempToken }))).status,
        401,
        "force_logout must invalidate active session immediately",
      );

      // update_info, set_role, disable, enable, set_password, delete
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "update_info", userId: tempUser.id, name: "QA Temp Renamed" },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "set_role", userId: tempUser.id, role: "support_manager" },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "disable", userId: tempUser.id },
            }),
          )
        ).status,
        200,
      );
      // Disabled user cannot sign in
      const disabledLogin = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          body: { email: tempEmail, password: "TempPassword123" },
        }),
      );
      assert.equal(disabledLogin.status, 401);

      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "enable", userId: tempUser.id },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "set_password", userId: tempUser.id, password: "NewStrongPass456" },
            }),
          )
        ).status,
        200,
      );
      const newPwLogin = await signInPOST(
        req("/api/auth/sign-in", {
          method: "POST",
          body: { email: tempEmail, password: "NewStrongPass456" },
        }),
      );
      assert.equal(newPwLogin.status, 200);

      // Delete user -> 200, deleting again -> 404
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "delete", userId: tempUser.id },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await adminUsersPOST(
            req("/api/admin/users", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "delete", userId: tempUser.id },
            }),
          )
        ).status,
        404,
      );
    });

    // -----------------------------------------------------------------------
    // 3. Full Ticket Lifecycle, Status=escalated, Macros, Attachments, CSAT
    // -----------------------------------------------------------------------
    let primaryTicketId = "";
    let primaryAttachmentMsgId = "";
    let primaryAttachmentId = "";
    let primaryCsatToken = "";

    await t.test("3. Ticket CRUD, status=escalated (BUG-01), presence, notes, macros, attachments, link/unlink & CSAT", async () => {
      // Malformed JSON -> 400
      const badJson = await supportPOST(
        req("/api/support", { method: "POST", cookie: adminCookie, rawBody: "{not-valid-json" }),
      );
      assert.equal(badJson.status, 400);

      // Unknown action -> 400
      const unknownAct = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "totally_unknown_action" },
        }),
      );
      assert.equal(unknownAct.status, 400);

      // Invalid email on create -> 400
      const badCreate = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            email: "not-an-email",
            subject: "Bad Email",
            query: "Hello",
            requestKey: randomUUID(),
          },
        }),
      );
      assert.equal(badCreate.status, 400);

      // Valid ticket create + idempotency
      const createKey = `qa-create-${suffix}`;
      const create1 = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            email: `ananya.qa.${suffix}@example.com`,
            customerName: "Ananya QA",
            subject: `QA Lifecycle Ticket ${suffix}`,
            query: "Where is my order and can I get tracking?",
            requestKey: createKey,
          },
        }),
      );
      assert.equal(create1.status, 200);
      const { id: tid } = (await create1.json()) as { id: string };
      assert.ok(tid);
      primaryTicketId = tid;
      createdTicketIds.push(tid);

      const create2 = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            email: `ananya.qa.${suffix}@example.com`,
            subject: `QA Lifecycle Ticket ${suffix}`,
            query: "Duplicate key",
            requestKey: createKey,
          },
        }),
      );
      assert.equal(create2.status, 200);
      assert.equal(((await create2.json()) as { id: string }).id, tid);

      const fetchTicket = async (cookie = adminCookie) => {
        const r = await supportGET(
          req(`/api/support?ticket=${encodeURIComponent(tid)}`, { cookie }),
        );
        assert.equal(r.status, 200);
        return (await r.json()) as {
          selectedTicket: Record<string, unknown>;
          summary: Record<string, number>;
          messages: Array<Record<string, unknown>>;
          linkedCustomer: { isLinked: boolean; linkedOrderId: number | null };
          orders: Array<Record<string, unknown>>;
        };
      };

      // Assign to agentUser via manager
      let snap = await fetchTicket();
      let ver = Number(snap.selectedTicket.version);
      const assignRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: { action: "assign", ticketId: tid, version: ver, agentId: agentUser.id },
        }),
      );
      assert.equal(assignRes.status, 200);

      // Agent cannot re-assign -> 403
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "assign", ticketId: tid, version: ver, agentId: managerUser.id },
            }),
          )
        ).status,
        403,
      );

      // Viewing presence does not increment version
      const viewRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: { action: "viewing", ticketId: tid, leaving: false },
        }),
      );
      assert.equal(viewRes.status, 200);
      const viewLeave = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: { action: "viewing", ticketId: tid, leaving: true },
        }),
      );
      assert.equal(viewLeave.status, 200);
      snap = await fetchTicket();
      assert.equal(Number(snap.selectedTicket.version), ver);

      // Status transition including "escalated" (BUG-01 regression)
      for (const nextStatus of ["in_progress", "waiting", "escalated", "open"] as const) {
        snap = await fetchTicket();
        ver = Number(snap.selectedTicket.version);
        const stRes = await supportPOST(
          req("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: { action: "status", ticketId: tid, version: ver, status: nextStatus },
          }),
        );
        assert.equal(stRes.status, 200, `Status transition to ${nextStatus} must succeed`);
        if (nextStatus === "escalated") {
          const escalatedSnap = await fetchTicket();
          assert.ok(
            Number(escalatedSnap.summary.human_queue || 0) >= 1,
            "summary.human_queue must include manually escalated tickets (BUG-05 regression)",
          );
        }
      }

      // Invalid status -> 400
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "status", ticketId: tid, version: ver, status: "invalid_status" },
            }),
          )
        ).status,
        400,
      );

      // Stale version -> 409
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "priority", ticketId: tid, version: ver - 1, priority: "urgent" },
            }),
          )
        ).status,
        409,
      );

      // Valid priority -> 200
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "priority", ticketId: tid, version: ver, priority: "high" },
            }),
          )
        ).status,
        200,
      );

      // Escalate action with reason
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "escalate", ticketId: tid, version: ver, reason: "VIP customer callback needed" },
            }),
          )
        ).status,
        200,
      );

      // Re-assign back to agentUser so agent can add note & access attachment
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "assign", ticketId: tid, version: ver, agentId: agentUser.id },
            }),
          )
        ).status,
        200,
      );

      // Internal note
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: {
                action: "note",
                ticketId: tid,
                version: ver,
                body: "QA internal note checked",
                requestKey: randomUUID(),
              },
            }),
          )
        ).status,
        200,
      );

      // link_customer with non-numeric orderId must return 400 (BUG-07 regression)
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "link_customer", ticketId: tid, version: ver, orderId: "not-a-number" },
            }),
          )
        ).status,
        400,
      );

      // Valid link_customer + customer_search + track_order + unlink_customer
      if (seededOrderId) {
        const linkRes = await supportPOST(
          req("/api/support", {
            method: "POST",
            cookie: adminCookie,
            body: {
              action: "link_customer",
              ticketId: tid,
              version: ver,
              orderId: seededOrderId,
              customerEmail: `ananya.qa.${suffix}@example.com`,
              customerPhone: "9876543210",
              customerName: "Ananya QA",
            },
          }),
        );
        assert.equal(linkRes.status, 200);

        const searchRes = await supportGET(
          req(`/api/support?mode=customer_search&q=${encodeURIComponent(`SATMI-QA-${suffix.toUpperCase()}`)}&ticketId=${tid}`, {
            cookie: agentCookie,
          }),
        );
        assert.equal(searchRes.status, 200);
        const searchJson = (await searchRes.json()) as { results: Array<{ id: number }> };
        assert.ok(searchJson.results.some((r) => Number(r.id) === seededOrderId));

        const trackRes = await supportGET(
          req(`/api/support?mode=track_order&orderId=${seededOrderId}&ticketId=${tid}`, {
            cookie: agentCookie,
          }),
        );
        assert.equal(trackRes.status, 200);

        // Non-numeric orderId on track_order must NOT 500 (BUG-07 regression)
        const badTrackRes = await supportGET(
          req(`/api/support?mode=track_order&orderId=notanumber`, { cookie: adminCookie }),
        );
        assert.equal(badTrackRes.status, 404);

        snap = await fetchTicket();
        ver = Number(snap.selectedTicket.version);
        assert.equal(snap.linkedCustomer.isLinked, true);
        assert.equal(
          (
            await supportPOST(
              req("/api/support", {
                method: "POST",
                cookie: adminCookie,
                body: { action: "unlink_customer", ticketId: tid, version: ver },
              }),
            )
          ).status,
          200,
        );
      }

      // Reply with inline base64 attachment + macro tags + resolve=true (generates CSAT token)
      snap = await fetchTicket();
      ver = Number(snap.selectedTicket.version);
      const attachmentText = `QA invoice payload ${suffix}`;
      const replyRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "reply",
            ticketId: tid,
            version: ver,
            body: "Your shipment is on the way and should arrive shortly.",
            requestKey: randomUUID(),
            resolve: true,
            macroPriority: "normal",
            macroTags: ["QA_TAG", "TRACKING"],
            attachments: [
              {
                name: "qa-receipt.txt",
                mimeType: "text/plain",
                dataBase64: Buffer.from(attachmentText).toString("base64"),
              },
            ],
          },
        }),
      );
      assert.equal(replyRes.status, 200);
      const replyJson = (await replyRes.json()) as { messageId?: string };
      assert.ok(replyJson.messageId);
      primaryAttachmentMsgId = String(replyJson.messageId);

      // Verify attachment download via /api/support/attachment
      snap = await fetchTicket();
      const outMsg = snap.messages.find((m) => String(m.id) === primaryAttachmentMsgId);
      const atts = (outMsg?.attachments || []) as Array<{ attachmentId: string }>;
      assert.equal(atts.length, 1);
      primaryAttachmentId = atts[0].attachmentId;
      primaryCsatToken = String(snap.selectedTicket.csat_token || "");
      assert.ok(primaryCsatToken.length >= 12, "Resolving reply must generate CSAT token");

      // Attachment endpoint: missing params -> 404, valid -> 200 with exact bytes & nosniff
      assert.equal(
        (await attachmentGET(req("/api/support/attachment", { cookie: adminCookie }))).status,
        404,
      );
      const attRes = await attachmentGET(
        req(
          `/api/support/attachment?message=${encodeURIComponent(primaryAttachmentMsgId)}&attachment=${encodeURIComponent(primaryAttachmentId)}`,
          { cookie: agentCookie },
        ),
      );
      assert.equal(attRes.status, 200);
      assert.equal(attRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await attRes.text(), attachmentText);

      // CSAT public endpoint: GET invalid -> 404, GET valid -> 200, POST invalid -> 400, POST valid -> 200, duplicate -> 409
      assert.equal(
        (await csatGET(req("/api/support/csat?token=nonexistent_token_123456"))).status,
        404,
      );
      const csatInfoRes = await csatGET(
        req(`/api/support/csat?token=${encodeURIComponent(primaryCsatToken)}`),
      );
      assert.equal(csatInfoRes.status, 200);

      assert.equal(
        (
          await csatPOST(
            req("/api/support/csat", {
              method: "POST",
              body: { token: primaryCsatToken, score: 9, comment: "Invalid score" },
            }),
          )
        ).status,
        400,
      );

      const csatSubmit = await csatPOST(
        req("/api/support/csat", {
          method: "POST",
          body: { token: primaryCsatToken, score: 5, comment: "Super helpful support!" },
        }),
      );
      assert.equal(csatSubmit.status, 200);

      const csatDup = await csatPOST(
        req("/api/support/csat", {
          method: "POST",
          body: { token: primaryCsatToken, score: 4, comment: "Second submit" },
        }),
      );
      assert.equal(csatDup.status, 409);
    });

    // -----------------------------------------------------------------------
    // 4. All GET /api/support Modes, Queues, Channels & Sorts + RBAC
    // -----------------------------------------------------------------------
    await t.test("4. GET /api/support all 14 queues, 4 channels, 8 sorts, and all 8 modes + RBAC", async () => {
      for (const q of [
        "all",
        "mine",
        "unassigned",
        "needs_reply",
        "ai_needs_admin",
        "ai_human_action",
        "ai_drafts",
        "human_queue",
        "pending_approval",
        "open",
        "in_progress",
        "waiting",
        "escalated",
        "resolved",
      ]) {
        const res = await supportGET(req(`/api/support?queue=${q}`, { cookie: adminCookie }));
        assert.equal(res.status, 200, `Queue ${q} failed`);
      }

      for (const ch of ["all", "email", "instagram", "facebook"]) {
        const res = await supportGET(req(`/api/support?channel=${ch}`, { cookie: adminCookie }));
        assert.equal(res.status, 200, `Channel ${ch} failed`);
      }

      for (const s of ["newest", "oldest", "updated", "needs_reply", "fifo", "sla", "ticket_desc", "ticket_asc"]) {
        const res = await supportGET(req(`/api/support?sort=${s}&page=abc`, { cookie: adminCookie }));
        assert.equal(res.status, 200, `Sort ${s} failed`);
      }

      // Manager-only modes: 200 for manager/admin, 403 for agent
      for (const modeQuery of [
        "mode=insights&days=7",
        "mode=insights&days=30",
        "mode=token_usage&days=30",
        "mode=email_domains",
        "mode=knowledge&category=all",
      ]) {
        assert.equal(
          (await supportGET(req(`/api/support?${modeQuery}`, { cookie: managerCookie }))).status,
          200,
          `Manager should access ${modeQuery}`,
        );
        assert.equal(
          (await supportGET(req(`/api/support?${modeQuery}`, { cookie: agentCookie }))).status,
          403,
          `Agent must be blocked from ${modeQuery}`,
        );
      }

      // ticket_token_logs
      assert.equal(
        (await supportGET(req("/api/support?mode=ticket_token_logs", { cookie: adminCookie }))).status,
        400,
      );
      assert.equal(
        (
          await supportGET(
            req(`/api/support?mode=ticket_token_logs&ticketId=${primaryTicketId}`, {
              cookie: agentCookie,
            }),
          )
        ).status,
        200,
      );
    });

    // -----------------------------------------------------------------------
    // 5. Templates, Bulk Assign, Team/Agent Settings, Nomenclature, AI Guardrails & Domains
    // -----------------------------------------------------------------------
    await t.test("5. Templates CRUD, bulk_assign, agent_settings, ai_settings_update (BUG-02 & BUG-07), nomenclature & domains", async () => {
      // Template create -> update -> delete (and agent 403)
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "template_create", name: "Denied", body: "Nope" },
            }),
          )
        ).status,
        403,
      );

      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "template_create",
                name: `QA Macro ${suffix}`,
                body: "Hi {{customer_name}}, order {{order_id}} is confirmed.",
                shortcut: `qa_${suffix}`,
                macroStatus: "waiting",
                macroPriority: "normal",
                macroTags: ["QA_MACRO"],
              },
            }),
          )
        ).status,
        200,
      );

      const snapWithTpl = (await (
        await supportGET(req("/api/support?page=1", { cookie: managerCookie }))
      ).json()) as { templates: Array<{ id: string; name: string }> };
      const createdTpl = snapWithTpl.templates.find((tpl) => tpl.name === `QA Macro ${suffix}`);
      assert.ok(createdTpl);
      createdTemplateIds.push(createdTpl.id);

      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "template_update",
                templateId: createdTpl.id,
                name: `QA Macro Updated ${suffix}`,
                body: "Updated macro body.",
                shortcut: `qa_${suffix}`,
              },
            }),
          )
        ).status,
        200,
      );

      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "template_delete", templateId: createdTpl.id },
            }),
          )
        ).status,
        200,
      );

      // bulk_assign: manager allowed, agent 403
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "bulk_assign", ticketIds: [primaryTicketId], agentId: agentUser.id },
            }),
          )
        ).status,
        403,
      );
      const bulkRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: { action: "bulk_assign", ticketIds: [primaryTicketId], agentId: agentUser.id },
        }),
      );
      assert.equal(bulkRes.status, 200);

      // team, availability, agent_settings (including NaN safety — BUG-07)
      assert.equal(
        (await supportPOST(req("/api/support", { method: "POST", cookie: managerCookie, body: { action: "team" } }))).status,
        200,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "availability", agentId: agentUser.id, available: true },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "availability", agentId: managerUser.id, available: false },
            }),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "agent_settings",
                agentId: agentUser.id,
                maxOpenTickets: "not-a-number",
                preferredChannels: ["email", "instagram"],
              },
            }),
          )
        ).status,
        200,
        "Non-numeric maxOpenTickets must fall back safely instead of 500",
      );

      // Nomenclature: admin-only
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "nomenclature_update", ticketLabelSingular: "Case", ticketLabelPlural: "Cases" },
            }),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "nomenclature_update", ticketLabelSingular: "Case", ticketLabelPlural: "Cases" },
            }),
          )
        ).status,
        200,
      );

      // AI settings update: MUST persist humanActionPolicies (BUG-02) & survive NaN inputs (BUG-07)
      const customPolicies = ["arrange_callback", "vip_high_value_order", `qa_policy_${suffix}`];
      const aiSetRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: {
            action: "ai_settings_update",
            compactionTokenThreshold: "NaN-bad",
            autoReplyConfidenceThreshold: "not-a-float",
            vipOrderValueThreshold: 3500,
            debounceSeconds: 25,
            humanActionPolicies: customPolicies,
          },
        }),
      );
      assert.equal(aiSetRes.status, 200, "ai_settings_update must handle NaN cleanly");
      const aiSetJson = (await aiSetRes.json()) as {
        aiSettings: { humanActionPolicies: string[]; vipOrderValueThreshold: number };
      };
      assert.deepEqual(
        aiSetJson.aiSettings.humanActionPolicies,
        customPolicies,
        "ai_settings_update must persist humanActionPolicies (BUG-02 regression)",
      );
      assert.equal(aiSetJson.aiSettings.vipOrderValueThreshold, 3500);

      // Email domain restrict -> allow -> unrestrict + RBAC
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "email_domains_restrict", domains: [qaDomain] },
            }),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "email_domains_restrict", domains: [qaDomain], reason: "QA test block" },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "email_domains_allow", domain: qaDomain },
            }),
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "email_domains_unrestrict", domain: qaDomain },
            }),
          )
        ).status,
        200,
      );
    });

    // -----------------------------------------------------------------------
    // 6. AI Decline Optimistic Lock (BUG-03), AI Knowledge RBAC & Safe Ticket Deletion
    // -----------------------------------------------------------------------
    await t.test("6. AI decline version pre-check (BUG-03), approve/discard, memory RBAC & delete_ticket FK safety", async () => {
      const aiTicketId = `t_qa_ai_${suffix}`;
      createdTicketIds.push(aiTicketId);

      await withRequestDatabase(async () => {
        const db = await operationsDb();
        await db
          .prepare(
            `INSERT INTO support_tickets (
               id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
               channel, status, priority, version, assignee_id, ai_status, ai_confidence, ai_approval_status
             ) VALUES (?, 'kritika@satmi.in', ?, 'QA AI Decline Conflict Test', ?, 'Riya QA', 'email', 'open', 'normal', 3, ?, 'draft_ready', 0.88, 'pending_review')`,
          )
          .bind(aiTicketId, `qa-ai-thread-${suffix}`, `riya.${suffix}@example.com`, agentUser.id)
          .run();

        await db
          .prepare(
            `INSERT INTO support_messages (id, ticket_id, direction, sender, recipients, body, delivery_status, created_by)
             VALUES (?, ?, 'inbound', 'Riya QA', 'kritika@satmi.in', 'Do you offer gift wrapping?', 'received', 'system')`,
          )
          .bind(randomUUID(), aiTicketId)
          .run();

        await db
          .prepare(
            `INSERT INTO support_messages (id, ticket_id, direction, sender, recipients, body, delivery_status, created_by)
             VALUES (?, ?, 'outbound', 'Satmi Support AI', ?, 'No, we do not offer gift wrapping.', 'ai_draft', 'ai_agent')`,
          )
          .bind(randomUUID(), aiTicketId, `riya.${suffix}@example.com`)
          .run();

        await db
          .prepare(
            `INSERT INTO support_ai_escalations (id, ticket_id, escalation_type, action_category, ai_question_for_admin, customer_query_excerpt, status)
             VALUES (?, ?, 'missing_context', 'policy_gap', 'Do we offer gift wrapping?', 'Do you offer gift wrapping?', 'pending')`,
          )
          .bind(randomUUID(), aiTicketId)
          .run();

        await db
          .prepare(
            `INSERT INTO support_ai_token_usage (id, ticket_id, operation_type, provider, model, input_tokens, output_tokens, total_tokens, estimated_cost_usd, actor_id, details)
             VALUES (?, ?, 'triage', 'gemini', 'gemini-2.5-flash', 400, 120, 520, 0.0005, 'ai_agent', '{}'::jsonb)`,
          )
          .bind(randomUUID(), aiTicketId)
          .run();
      });

      // BUG-03 REGRESSION: Stale version on ai_decline_reply MUST return 409 AND leave ai_approval_status untouched!
      const staleDecline = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "ai_decline_reply",
            ticketId: aiTicketId,
            version: 1, // stale (actual is 3)
            declineReason: "Outdated policy",
            correctedReply: "Yes, we offer complimentary gift wrapping on orders over Rs 1999!",
            saveToMemory: true,
            requestKey: randomUUID(),
          },
        }),
      );
      assert.equal(staleDecline.status, 409, "Stale version on ai_decline_reply must return 409");

      await withRequestDatabase(async () => {
        const db = await operationsDb();
        const row = await db
          .prepare("SELECT ai_approval_status, ai_decline_reason FROM support_tickets WHERE id = ?")
          .bind(aiTicketId)
          .first<{ ai_approval_status: string; ai_decline_reason: string }>();
        assert.equal(
          row?.ai_approval_status,
          "pending_review",
          "BUG-03: 409 Conflict must NOT partially mutate ai_approval_status",
        );
        assert.equal(
          row?.ai_decline_reason || "",
          "",
          "BUG-03: 409 Conflict must NOT partially write ai_decline_reason",
        );
      });

      // Manager attempting saveToMemory=true on ai_decline_reply -> 403
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: {
                action: "ai_decline_reply",
                ticketId: aiTicketId,
                version: 3,
                declineReason: "Test",
                correctedReply: "Test reply",
                saveToMemory: true,
              },
            }),
          )
        ).status,
        403,
      );

      // ai_discard_draft -> 200
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "ai_discard_draft", ticketId: aiTicketId, version: 3 },
            }),
          )
        ).status,
        200,
      );

      // Admin-only knowledge upsert / delete RBAC
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "ai_knowledge_upsert", title: "Blocked", category: "faq", content: "No" },
            }),
          )
        ).status,
        403,
      );
      const upsertRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "ai_knowledge_upsert",
            title: `QA Policy ${suffix}`,
            category: "admin_memory",
            content: "QA test memory policy for gift wrapping.",
          },
        }),
      );
      assert.equal(upsertRes.status, 200);
      const upsertJson = (await upsertRes.json()) as { id?: string; documentId?: string };
      const upsertedDocId = upsertJson.id || upsertJson.documentId || "";
      assert.ok(upsertedDocId);
      createdDocIds.push(upsertedDocId);

      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: managerCookie,
              body: { action: "ai_knowledge_delete", documentId: upsertedDocId },
            }),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "ai_knowledge_delete", documentId: upsertedDocId },
            }),
          )
        ).status,
        200,
      );

      // delete_ticket: agent -> 403; admin deletes ticket WITH escalations & token logs cleanly (no FK crash)
      assert.equal(
        (
          await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: agentCookie,
              body: { action: "delete_ticket", ticketId: aiTicketId, version: 4 },
            }),
          )
        ).status,
        403,
      );
      const delRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "delete_ticket", ticketId: aiTicketId, version: 4 },
        }),
      );
      assert.equal(delRes.status, 200, "Deleting ticket with escalations & token logs must succeed cleanly");
      assert.equal(((await delRes.json()) as { deleted?: boolean }).deleted, true);

      // BUG-17 regression: leaving presence beacon for a just-deleted ticket returns 200 cleanly (no 404 console error)
      const postDeleteLeave = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "viewing", ticketId: aiTicketId, leaving: true },
        }),
      );
      assert.equal(postDeleteLeave.status, 200);
    });

    // -----------------------------------------------------------------------
    // 7. Remaining Endpoints: stream, logs, health/sync, cron, gmail/*, meta/webhook
    // -----------------------------------------------------------------------
    await t.test("7. Stream, Logs, Health, Cron, Gmail OAuth/Push & Meta Webhook contracts", async () => {
      // /api/support/stream
      assert.equal((await streamGET(req("/api/support/stream"))).status, 401);
      const sseRes = await streamGET(req("/api/support/stream", { cookie: adminCookie }));
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/);
      const reader = sseRes.body?.getReader();
      if (reader) {
        const chunk = await reader.read();
        const text = new TextDecoder().decode(chunk.value || new Uint8Array());
        assert.match(text, /event: sync/);
        await reader.cancel();
      }

      // /api/logs
      assert.equal((await logsGET(req("/api/logs"))).status, 401);
      assert.equal((await logsGET(req("/api/logs", { cookie: agentCookie }))).status, 403);
      assert.equal((await logsGET(req("/api/logs", { cookie: managerCookie }))).status, 200);

      // /api/health/sync
      assert.equal((await healthSyncGET(req("/api/health/sync"))).status, 401);
      assert.equal((await healthSyncGET(req("/api/health/sync", { cookie: agentCookie }))).status, 200);

      // /api/cron/support: rejects missing or invalid bearer
      assert.equal((await cronGET(req("/api/cron/support"))).status, 401);
      assert.equal(
        (
          await cronGET(
            req("/api/cron/support", {
              headers: { authorization: "Bearer wrong-cron-secret" },
            }),
          )
        ).status,
        401,
      );

      // /api/support/gmail/connect & callback RBAC
      assert.equal((await gmailConnectGET(req("/api/support/gmail/connect"))).status, 401);
      assert.equal(
        (await gmailConnectGET(req("/api/support/gmail/connect", { cookie: managerCookie }))).status,
        403,
      );
      assert.equal((await gmailCallbackGET(req("/api/support/gmail/callback"))).status, 401);
      assert.equal(
        (await gmailCallbackGET(req("/api/support/gmail/callback", { cookie: managerCookie }))).status,
        403,
      );

      // /api/support/gmail/push invalid JWT -> 401
      assert.equal(
        (
          await gmailPushPOST(
            req("/api/support/gmail/push", {
              method: "POST",
              headers: { authorization: "Bearer invalid.jwt.token" },
              body: { message: { data: "" } },
            }),
          )
        ).status,
        401,
      );

      // /api/support/meta/webhook GET verify & POST HMAC
      const goodChallenge = await metaWebhookGET(
        req(
          `/api/support/meta/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(process.env.META_WEBHOOK_VERIFY_TOKEN!)}&hub.challenge=qa_ok_123`,
        ),
      );
      assert.equal(goodChallenge.status, 200);
      assert.equal(await goodChallenge.text(), "qa_ok_123");

      const badChallenge = await metaWebhookGET(
        req("/api/support/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=nope"),
      );
      assert.equal(badChallenge.status, 403);

      const badHmac = await metaWebhookPOST(
        req("/api/support/meta/webhook", {
          method: "POST",
          headers: { "x-hub-signature-256": "sha256=deadbeef" },
          body: { object: "page", entry: [] },
        }),
      );
      assert.equal(badHmac.status, 401);

      const validPayload = JSON.stringify({ object: "page", entry: [] });
      const validSig =
        "sha256=" +
        createHmac("sha256", process.env.META_APP_SECRET!).update(validPayload).digest("hex");
      const okWebhook = await metaWebhookPOST(
        req("/api/support/meta/webhook", {
          method: "POST",
          headers: { "x-hub-signature-256": validSig },
          rawBody: validPayload,
        }),
      );
      assert.equal(okWebhook.status, 200);
    });

    await t.test("8. Delayed Orders 7+ day report, delivery_delays queue & XLSX/CSV aggregator export", async () => {
      const delayedOrderId = 995101;
      const freshOrderId = 995102;
      const deliveredOrderId = 995103;
      const delayTicketId = `t_qa_delay_${suffix}`;
      createdTicketIds.push(delayTicketId);

      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
      const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const twelveDaysAgo = new Date(Date.now() - 12 * 86_400_000).toISOString();
      const nowIso = new Date().toISOString();

      await withRequestDatabase(async () => {
        const db = await operationsDb();
        // 1. 10-day-old undelivered Velocity Shipping order (MUST appear)
        await db
          .prepare(
            `INSERT INTO orders (
               id, channel_order_id, channel_id, channel_name, customer_name,
               customer_email, customer_phone, customer_city, customer_state,
               order_date, created_at, updated_at, shipped_at, delivered_at,
               status, payment_method, payment_status, total, awb, courier,
               ndr_reason, ndr_attempts, products_json, raw_json, synced_at
             ) VALUES (?, ?, 1, 'Shopify', 'Rohan Delay QA', ?, '9876511111', 'Jaipur', 'Rajasthan',
               ?, ?, ?, ?, '', 'ATTEMPTED DELIVERY', 'COD', 'pending', 1299.00, ?, 'xpressbees',
               'Customer not reachable', 2, '[{"name":"Satmi Silk Kurta","quantity":1}]', ?, ?)
             ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, shipped_at = EXCLUDED.shipped_at, delivered_at = ''`,
          )
          .bind(
            delayedOrderId,
            `DELAY-QA-${suffix.toUpperCase()}`,
            `rohan.delay.${suffix}@example.com`,
            tenDaysAgo,
            tenDaysAgo,
            nowIso,
            tenDaysAgo,
            `15379396${suffix.slice(0, 6)}`,
            JSON.stringify({
              shopify_tracking_url: `https://www.velocityshipping.in/track/15379396${suffix.slice(0, 6)}`,
            }),
            nowIso,
          )
          .run();

        // 2. 2-day-old in-transit order (MUST NOT appear under minDays=7)
        await db
          .prepare(
            `INSERT INTO orders (
               id, channel_order_id, channel_id, channel_name, customer_name,
               customer_email, customer_phone, customer_city, customer_state,
               order_date, created_at, updated_at, shipped_at, delivered_at,
               status, payment_method, payment_status, total, awb, courier,
               products_json, raw_json, synced_at
             ) VALUES (?, ?, 1, 'Shopify', 'Fresh Order QA', ?, '9876522222', 'Delhi', 'Delhi',
               ?, ?, ?, ?, '', 'IN TRANSIT', 'Prepaid', 'paid', 899.00, ?, 'delhivery', '[]', '{}', ?)
             ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, shipped_at = EXCLUDED.shipped_at`,
          )
          .bind(
            freshOrderId,
            `FRESH-QA-${suffix.toUpperCase()}`,
            `fresh.${suffix}@example.com`,
            twoDaysAgo,
            twoDaysAgo,
            nowIso,
            twoDaysAgo,
            `53771613${suffix.slice(0, 6)}`,
            nowIso,
          )
          .run();

        // 3. 12-day-old DELIVERED order (MUST NOT appear)
        await db
          .prepare(
            `INSERT INTO orders (
               id, channel_order_id, channel_id, channel_name, customer_name,
               customer_email, customer_phone, customer_city, customer_state,
               order_date, created_at, updated_at, shipped_at, delivered_at,
               status, payment_method, payment_status, total, awb, courier,
               products_json, raw_json, synced_at
             ) VALUES (?, ?, 1, 'Shopify', 'Delivered QA', ?, '9876533333', 'Mumbai', 'Maharashtra',
               ?, ?, ?, ?, ?, 'DELIVERED', 'Prepaid', 'paid', 1499.00, ?, 'xpressbees', '[]', '{}', ?)
             ON CONFLICT (id) DO UPDATE SET status = 'DELIVERED', delivered_at = EXCLUDED.delivered_at`,
          )
          .bind(
            deliveredOrderId,
            `DELIV-QA-${suffix.toUpperCase()}`,
            `deliv.${suffix}@example.com`,
            twelveDaysAgo,
            twelveDaysAgo,
            nowIso,
            twelveDaysAgo,
            twoDaysAgo,
            `15379399${suffix.slice(0, 6)}`,
            nowIso,
          )
          .run();

        // 4. Linked delay-query customer ticket
        await db
          .prepare(
            `INSERT INTO support_tickets (
               id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
               channel, status, priority, version, order_id, assignee_id
             ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Rohan Delay QA', 'email', 'open', 'high', 1, ?, ?)`,
          )
          .bind(
            delayTicketId,
            `qa-delay-${suffix}`,
            `Order not received after 10 days ${suffix}`,
            `rohan.delay.${suffix}@example.com`,
            delayedOrderId,
            agentUser.id,
          )
          .run();

        await db
          .prepare(
            `INSERT INTO support_messages (id, ticket_id, direction, sender, recipients, body, delivery_status, created_by)
             VALUES (?, ?, 'inbound', 'Rohan Delay QA', 'kritika@satmi.in', 'My order has still not been delivered after 10 days!', 'received', 'system')`,
          )
          .bind(randomUUID(), delayTicketId)
          .run();
      });

      try {
        // Unauthenticated export -> 401
        const unauthExport = await delayedExportGET(
          req("/api/support/delayed-orders/export?format=xlsx&minDays=7"),
        );
        assert.equal(unauthExport.status, 401);

        // GET mode=delayed_orders returns 10d delayed order, excludes 2d fresh & 12d delivered
        const reportRes = await supportGET(
          req(`/api/support?mode=delayed_orders&minDays=7&q=${encodeURIComponent(suffix.toUpperCase())}`, {
            cookie: adminCookie,
          }),
        );
        assert.equal(reportRes.status, 200);
        const reportJson = (await reportRes.json()) as {
          ok: boolean;
          orders: Array<{ orderCode: string; aggregator: string; daysSinceShipped: number; latestTicketId: string | null }>;
          delayTickets: Array<{ id: string; orderCode: string }>;
        };
        assert.equal(reportJson.ok, true);
        const orderCodes = reportJson.orders.map((o) => o.orderCode);
        assert.ok(orderCodes.includes(`DELAY-QA-${suffix.toUpperCase()}`), "10d undelivered order must appear");
        assert.equal(orderCodes.includes(`FRESH-QA-${suffix.toUpperCase()}`), false, "2d order must be excluded");
        assert.equal(orderCodes.includes(`DELIV-QA-${suffix.toUpperCase()}`), false, "Delivered order must be excluded");
        const matchedOrd = reportJson.orders.find((o) => o.orderCode === `DELAY-QA-${suffix.toUpperCase()}`)!;
        assert.equal(matchedOrd.aggregator, "Velocity Shipping");
        assert.ok(matchedOrd.daysSinceShipped >= 9);
        assert.equal(matchedOrd.latestTicketId, delayTicketId);
        assert.ok(reportJson.delayTickets.some((tk) => tk.id === delayTicketId), "Delay query ticket must appear");

        // GET queue=delivery_delays includes the delay ticket
        const queueRes = await supportGET(
          req(`/api/support?queue=delivery_delays&q=${encodeURIComponent(suffix)}`, {
            cookie: adminCookie,
          }),
        );
        assert.equal(queueRes.status, 200);
        const queueJson = (await queueRes.json()) as { tickets: Array<{ id: string }> };
        assert.ok(queueJson.tickets.some((tk) => tk.id === delayTicketId));

        // XLSX export returns valid OOXML zip
        const xlsxRes = await delayedExportGET(
          req(
            `/api/support/delayed-orders/export?format=xlsx&minDays=7&q=${encodeURIComponent(suffix.toUpperCase())}`,
            { cookie: adminCookie },
          ),
        );
        assert.equal(xlsxRes.status, 200);
        assert.match(
          xlsxRes.headers.get("content-type") || "",
          /spreadsheetml\.sheet/i,
        );
        assert.match(
          xlsxRes.headers.get("content-disposition") || "",
          /satmi-delayed-orders-.*\.xlsx/i,
        );
        const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
        assert.equal(xlsxBytes[0], 0x50);
        assert.equal(xlsxBytes[1], 0x4b);

        // CSV export contains delayed order & excludes fresh/delivered
        const csvRes = await delayedExportGET(
          req(
            `/api/support/delayed-orders/export?format=csv&minDays=7&q=${encodeURIComponent(suffix.toUpperCase())}`,
            { cookie: adminCookie },
          ),
        );
        assert.equal(csvRes.status, 200);
        const csvText = await csvRes.text();
        assert.match(csvText, new RegExp(`DELAY-QA-${suffix.toUpperCase()}`));
        assert.doesNotMatch(csvText, new RegExp(`FRESH-QA-${suffix.toUpperCase()}`));
        assert.doesNotMatch(csvText, new RegExp(`DELIV-QA-${suffix.toUpperCase()}`));
      } finally {
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          await db.prepare("DELETE FROM support_messages WHERE ticket_id = ?").bind(delayTicketId).run().catch(() => null);
          await db.prepare("DELETE FROM support_tickets WHERE id = ?").bind(delayTicketId).run().catch(() => null);
          for (const oid of [delayedOrderId, freshOrderId, deliveredOrderId]) {
            await db.prepare("DELETE FROM orders WHERE id = ?").bind(oid).run().catch(() => null);
          }
        });
      }
    });

    await t.test("9. Hard order-status repeat phone-match verification across tickets (same phone allowed, different phone escalated & never auto-linked)", async () => {
      const ord1Id = 995201;
      const ord2Id = 995202;
      const ord3Id = 995203;
      const custEmail = `priya.phonecheck.${suffix}@example.com`;
      const custPhone = "9876509988";
      const strangerPhone = "9111122222";
      const numSuffix = String(Date.now()).slice(-4);
      const code1 = `SI0881${numSuffix}`;
      const code2 = `SI0882${numSuffix}`;
      const code3 = `SI0883${numSuffix}`;
      const t1Id = `t_qa_ph1_${suffix}`;
      const t2Id = `t_qa_ph2_${suffix}`;
      const t3Id = `t_qa_ph3_${suffix}`;
      const nowIso = new Date().toISOString();

      try {
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          // Order 1 & 2 belong to customer's phone; Order 3 belongs to a different phone
          for (const row of [
            { id: ord1Id, code: code1, status: "DELIVERED", phone: custPhone, email: custEmail, awb: `AWB1${suffix.slice(0, 5)}` },
            { id: ord2Id, code: code2, status: "OUT FOR DELIVERY", phone: custPhone, email: custEmail, awb: `AWB2${suffix.slice(0, 5)}` },
            { id: ord3Id, code: code3, status: "IN TRANSIT", phone: strangerPhone, email: `other.${suffix}@example.com`, awb: `AWB3${suffix.slice(0, 5)}` },
          ]) {
            await db
              .prepare(
                `INSERT INTO orders (
                   id, channel_order_id, channel_id, channel_name, customer_name,
                   customer_email, customer_phone, customer_city, customer_state,
                   order_date, created_at, updated_at, shipped_at, status,
                   payment_method, payment_status, total, awb, courier, products_json, raw_json, synced_at
                 ) VALUES (?, ?, 1, 'Shopify', 'Priya PhoneCheck', ?, ?, 'Pune', 'Maharashtra', ?, ?, ?, ?, ?, 'Prepaid', 'paid', 1199.00, ?, 'Xpressbees', '[]', '{}', ?)
                 ON CONFLICT (id) DO UPDATE SET
                   channel_order_id = EXCLUDED.channel_order_id,
                   customer_email = EXCLUDED.customer_email,
                   customer_phone = EXCLUDED.customer_phone,
                   status = EXCLUDED.status,
                   awb = EXCLUDED.awb`,
              )
              .bind(row.id, row.code, row.email, row.phone, nowIso, nowIso, nowIso, nowIso, row.status, row.awb, nowIso)
              .run();
          }

          // Ticket 1: customer already fetched Order 1 so phone 9876543210 is attached to Ticket 1 & customer link
          await db
            .prepare(
              `INSERT INTO support_tickets (
                 id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
                 channel, status, priority, version, order_id, associated_phone
               ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Priya PhoneCheck', 'email', 'resolved', 'normal', 1, ?, ?)`,
            )
            .bind(t1Id, `qa-ph1-${suffix}`, `Status of ${code1}`, custEmail, ord1Id, custPhone)
            .run();

          // Ticket 2 (NEW ticket from same customer asking about Order 2 — SAME phone)
          await db
            .prepare(
              `INSERT INTO support_tickets (
                 id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
                 channel, status, priority, version
               ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Priya PhoneCheck', 'email', 'open', 'normal', 1)`,
            )
            .bind(t2Id, `qa-ph2-${suffix}`, `Where is my order #${code2}?`, custEmail)
            .run();

          // Ticket 3 (NEW ticket from same customer asking about Order 3 — DIFFERENT phone!)
          await db
            .prepare(
              `INSERT INTO support_tickets (
                 id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
                 channel, status, priority, version
               ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Priya PhoneCheck', 'email', 'open', 'normal', 1)`,
            )
            .bind(t3Id, `qa-ph3-${suffix}`, `Status for #${code3} please`, custEmail)
            .run();

          // 1. Auto-linker MUST refuse to link Order 3 (different phone) onto Ticket 3
          const linked3 = await findAndLinkOrderForTicket(t3Id);
          assert.equal(linked3, null, "findAndLinkOrderForTicket must NOT auto-link a different-phone order");

          // 2. retrieveStoreContext on Ticket 2 (same phone, even with lookalike typo S10...) MUST verify and return Order 2
          const typoCode2 = code2.replace(/^SI0/, "S10");
          const ctxSame = await retrieveStoreContext({
            query: `What is the status of order #${typoCode2}?`,
            latestMessageText: `What is the status of order #${typoCode2}?`,
            ticketId: t2Id,
            customerEmail: custEmail,
            channel: "email",
          });
          assert.equal(ctxSame.associatedCustomerPhone, custPhone);
          assert.equal(ctxSame.customerVerified, true);
          assert.equal(ctxSame.phoneMismatchDetected, false);
          assert.equal(ctxSame.orders.length, 1);
          assert.equal(ctxSame.orders[0].channelOrderId, code2);
          assert.equal(ctxSame.orders[0].status, "OUT FOR DELIVERY");

          // 3. retrieveStoreContext on Ticket 3 (different phone Order 3) MUST flag phoneMismatchDetected and expose ZERO orders
          const ctxMismatch = await retrieveStoreContext({
            query: `Please give me status of order #${code3}`,
            latestMessageText: `Please give me status of order #${code3}`,
            ticketId: t3Id,
            customerEmail: custEmail,
            channel: "email",
          });
          assert.equal(ctxMismatch.associatedCustomerPhone, custPhone);
          assert.equal(ctxMismatch.customerVerified, false);
          assert.equal(ctxMismatch.phoneMismatchDetected, true);
          assert.equal(ctxMismatch.orders.length, 0);
          assert.match(ctxMismatch.phoneMismatchReason, new RegExp(code3));

          // 4. Running ai_run_ticket on Ticket 3 via API MUST escalate to needs_human_action (phone_mismatch_verification)
          const runRes = await supportPOST(
            req("/api/support", {
              method: "POST",
              cookie: adminCookie,
              body: { action: "ai_run_ticket", ticketId: t3Id },
            }),
          );
          assert.equal(runRes.status, 200);
          const runJson = (await runRes.json()) as {
            aiStatus?: string;
            decision?: { decision: string; humanActionCategory?: string; customerReplyDraft?: string };
          };
          assert.equal(runJson.aiStatus, "needs_human_action");
          assert.equal(runJson.decision?.decision, "human_action_required");
          assert.equal(runJson.decision?.humanActionCategory, "phone_mismatch_verification");
          assert.doesNotMatch(String(runJson.decision?.customerReplyDraft || ""), /IN TRANSIT|AWB3/i);
        });
      } finally {
        // Clean up test rows
        await withRequestDatabase(async () => {
          const db = await operationsDb();
          for (const tid of [t1Id, t2Id, t3Id]) {
            await db.prepare("DELETE FROM support_ai_token_usage WHERE ticket_id = ?").bind(tid).run().catch(() => null);
            await db.prepare("DELETE FROM support_ai_escalations WHERE ticket_id = ?").bind(tid).run().catch(() => null);
            await db.prepare("DELETE FROM support_events WHERE ticket_id = ?").bind(tid).run().catch(() => null);
            await db.prepare("DELETE FROM support_messages WHERE ticket_id = ?").bind(tid).run().catch(() => null);
            await db.prepare("DELETE FROM support_tickets WHERE id = ?").bind(tid).run().catch(() => null);
          }
          await db.prepare("DELETE FROM support_customer_links WHERE LOWER(customer_email) = LOWER(?)").bind(custEmail).run().catch(() => null);
          for (const oid of [ord1Id, ord2Id, ord3Id]) {
            await db.prepare("DELETE FROM orders WHERE id = ?").bind(oid).run().catch(() => null);
          }
        });
      }
    });

    await t.test("10. Scheduled Calls & Callback Timing CRUD, ticket hydration & scheduled_calls queue", async () => {
      const callTicketRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            subject: `Callback timing QA ${suffix}`,
            email: `callback.qa.${suffix}@example.test`,
            query: "Please arrange a callback tomorrow at 4:00 PM.",
            requestKey: randomUUID(),
          },
        }),
      );
      assert.equal(callTicketRes.status, 200);
      const { id: callTid } = (await callTicketRes.json()) as { id: string };
      createdTicketIds.push(callTid);

      const scheduledIso = new Date(Date.now() + 45 * 60_000).toISOString();
      const createCallRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "schedule_call",
            ticketId: callTid,
            customerName: "Callback QA Customer",
            customerPhone: "9876543211",
            orderCode: "SI0799999",
            scheduledAt: scheduledIso,
            durationMinutes: 30,
            reason: "Follow up on delivery issue",
          },
        }),
      );
      assert.equal(createCallRes.status, 200);
      const createdCallJson = (await createCallRes.json()) as {
        ok: boolean;
        call: { id: string; status: string; durationMinutes: number; customerPhone: string };
      };
      assert.equal(createdCallJson.ok, true);
      assert.equal(createdCallJson.call.status, "scheduled");
      assert.equal(createdCallJson.call.durationMinutes, 30);
      assert.equal(createdCallJson.call.customerPhone, "9876543211");
      const callId = createdCallJson.call.id;

      // Verify GET ?mode=scheduled_calls returns the call and summary counts
      const listRes = await supportGET(
        req(`/api/support?mode=scheduled_calls&q=${encodeURIComponent("9876543211")}`, {
          cookie: adminCookie,
        }),
      );
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as {
        ok: boolean;
        summary: { totalScheduled: number };
        calls: Array<{ id: string; ticketId: string; orderCode: string }>;
      };
      assert.equal(listJson.ok, true);
      assert.ok(listJson.summary.totalScheduled >= 1);
      assert.ok(listJson.calls.some((c) => c.id === callId && c.ticketId === callTid));

      // Verify ticket list queue=scheduled_calls & selected ticket scheduledCalls hydration
      const queueRes = await supportGET(
        req(`/api/support?queue=scheduled_calls&ticket=${encodeURIComponent(callTid)}`, {
          cookie: adminCookie,
        }),
      );
      assert.equal(queueRes.status, 200);
      const queueJson = (await queueRes.json()) as {
        tickets: Array<{ id: string; next_call_at?: string }>;
        scheduledCalls?: Array<{ id: string; status: string }>;
        summary: { scheduled_calls?: number };
      };
      assert.ok((queueJson.summary.scheduled_calls || 0) >= 1);
      const listedTicket = queueJson.tickets.find((tk) => tk.id === callTid);
      assert.ok(listedTicket?.next_call_at, "Ticket list row must expose next_call_at");
      assert.ok(queueJson.scheduledCalls?.some((c) => c.id === callId));

      // Update: reschedule + mark completed
      const completeRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "update_scheduled_call",
            callId,
            status: "completed",
            notes: "Spoke with customer, re-delivery confirmed.",
          },
        }),
      );
      assert.equal(completeRes.status, 200);
      const completedJson = (await completeRes.json()) as {
        call: { status: string; notes: string; completedAt: string | null };
      };
      assert.equal(completedJson.call.status, "completed");
      assert.ok(completedJson.call.completedAt);

      // Delete call cleanly
      const delRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "delete_scheduled_call", callId },
        }),
      );
      assert.equal(delRes.status, 200);
    });

    await t.test("11. AI untimed callback scheduling, agent cancellation with mandatory reason & Admin visibility", async () => {
      // Create an inbound ticket requesting a callback WITHOUT specifying any time
      const cbTicketRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            subject: `AI Callback Auto-Schedule ${suffix}`,
            email: `ai.callback.${suffix}@example.test`,
            query: "Please call me back on 9876543299 regarding my order.",
            requestKey: randomUUID(),
          },
        }),
      );
      assert.equal(cbTicketRes.status, 200);
      const { id: cbTid } = (await cbTicketRes.json()) as { id: string };
      createdTicketIds.push(cbTid);

      // Run AI callback scanner -> must auto-schedule a call with scheduledAt = null (no preset time)
      const scanRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "scan_ai_callbacks", limit: 80 },
        }),
      );
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as {
        ok: boolean;
        scheduled: number;
        calls: Array<{
          id: string;
          ticketId: string;
          scheduledAt: string | null;
          source: string;
          customerPhone: string;
        }>;
      };
      assert.equal(scanJson.ok, true);
      const aiCall = scanJson.calls.find((c) => c.ticketId === cbTid);
      assert.ok(aiCall, "AI must automatically schedule a callback for callback-needing query");
      assert.equal(aiCall.source, "ai_detected");
      assert.equal(aiCall.scheduledAt, null, "AI-scheduled callback must not force a preset time");
      assert.equal(aiCall.customerPhone, "9876543299");

      // Verify needs_timing filter exposes the untimed AI-scheduled call
      const needsTimeRes = await supportGET(
        req(`/api/support?mode=scheduled_calls&status=needs_timing&q=${encodeURIComponent("9876543299")}`, {
          cookie: agentCookie,
        }),
      );
      assert.equal(needsTimeRes.status, 200);
      const needsTimeJson = (await needsTimeRes.json()) as {
        summary: { needsTiming: number };
        calls: Array<{ id: string; scheduledAt: string | null }>;
      };
      assert.ok(needsTimeJson.summary.needsTiming >= 1);
      assert.ok(needsTimeJson.calls.some((c) => c.id === aiCall.id && c.scheduledAt === null));

      // Verify agent can set their own timing on the AI-scheduled call
      const agentSetIso = new Date(Date.now() + 90 * 60_000).toISOString();
      const setTimeRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "update_scheduled_call",
            callId: aiCall.id,
            scheduledAt: agentSetIso,
          },
        }),
      );
      assert.equal(setTimeRes.status, 200);
      const setTimeJson = (await setTimeRes.json()) as {
        call: { scheduledAt: string | null; assignedAgentId: string | null };
      };
      assert.ok(setTimeJson.call.scheduledAt, "Support agent must be able to set their own call timing");

      // Cancelling WITHOUT a reason must be rejected with HTTP 400
      const badCancelRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "update_scheduled_call",
            callId: aiCall.id,
            status: "cancelled",
            cancelReason: "",
          },
        }),
      );
      assert.equal(badCancelRes.status, 400, "Cancelling without a reason must fail with 400");

      // Support agent cancels WITH a reason
      const cancelReason = `Customer confirmed issue resolved over email (${suffix})`;
      const cancelRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "update_scheduled_call",
            callId: aiCall.id,
            status: "cancelled",
            cancelReason,
          },
        }),
      );
      assert.equal(cancelRes.status, 200);
      const cancelJson = (await cancelRes.json()) as {
        call: {
          status: string;
          cancelReason: string;
          cancelledByName: string;
          cancelledAt: string | null;
        };
      };
      assert.equal(cancelJson.call.status, "cancelled");
      assert.equal(cancelJson.call.cancelReason, cancelReason);
      assert.ok(cancelJson.call.cancelledByName);
      assert.ok(cancelJson.call.cancelledAt);

      // Admin sees cancelled call & exact agent reason in cancelledForAdmin + summary.unreviewedCancelled
      const adminReportRes = await supportGET(
        req(`/api/support?mode=scheduled_calls&status=cancelled&q=${encodeURIComponent(suffix)}`, {
          cookie: adminCookie,
        }),
      );
      assert.equal(adminReportRes.status, 200);
      const adminReportJson = (await adminReportRes.json()) as {
        summary: { cancelled: number; unreviewedCancelled: number };
        calls: Array<{ id: string; cancelReason: string; cancelledByName: string }>;
        cancelledForAdmin: Array<{ id: string; cancelReason: string; cancelledByName: string }>;
      };
      assert.ok(adminReportJson.summary.cancelled >= 1);
      assert.ok(adminReportJson.summary.unreviewedCancelled >= 1);
      assert.ok(
        adminReportJson.cancelledForAdmin.some(
          (c) => c.id === aiCall.id && c.cancelReason === cancelReason,
        ),
        "Admin report must expose cancelled callback and agent reason in cancelledForAdmin",
      );
      assert.ok(
        adminReportJson.calls.some((c) => c.id === aiCall.id && c.cancelReason === cancelReason),
      );

      // Non-manager support agent cannot mark cancellation as admin-reviewed
      const agentReviewRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "update_scheduled_call",
            callId: aiCall.id,
            markCancelReviewed: true,
          },
        }),
      );
      assert.equal(agentReviewRes.status, 403);

      // Admin marks cancellation reviewed
      const adminReviewRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "update_scheduled_call",
            callId: aiCall.id,
            markCancelReviewed: true,
          },
        }),
      );
      assert.equal(adminReviewRes.status, 200);
      const adminReviewJson = (await adminReviewRes.json()) as {
        call: { cancelReviewedAt: string | null; cancelReviewedBy: string };
      };
      assert.ok(adminReviewJson.call.cancelReviewedAt);
      assert.ok(adminReviewJson.call.cancelReviewedBy);

      // Re-running AI callback scanner must NOT recreate the cancelled callback for the same message
      const rescanRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "scan_ai_callbacks", limit: 80 },
        }),
      );
      assert.equal(rescanRes.status, 200);
      const rescanJson = (await rescanRes.json()) as {
        calls: Array<{ ticketId: string }>;
      };
      assert.ok(
        !rescanJson.calls.some((c) => c.ticketId === cbTid),
        "Cancelled callback for the same message must not be recreated by AI scan",
      );

      // Manual schedule_call without scheduledAt must also succeed (timing optional)
      const untimedManualRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: {
            action: "schedule_call",
            customerName: `Untimed Manual ${suffix}`,
            customerPhone: "9876500011",
            reason: "Agent will pick timing later",
          },
        }),
      );
      assert.equal(untimedManualRes.status, 200);
      const untimedManualJson = (await untimedManualRes.json()) as {
        call: { id: string; scheduledAt: string | null; status: string };
      };
      assert.equal(untimedManualJson.call.scheduledAt, null);
      assert.equal(untimedManualJson.call.status, "scheduled");

      // Delete RBAC: strictly Admin only — neither support_agent (even for their own call) nor support_manager may delete
      const agentDelOwnRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: agentCookie,
          body: { action: "delete_scheduled_call", callId: untimedManualJson.call.id },
        }),
      );
      assert.equal(
        agentDelOwnRes.status,
        403,
        "Support agent must NOT be allowed to delete even a callback they created",
      );
      const managerDelRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: managerCookie,
          body: { action: "delete_scheduled_call", callId: untimedManualJson.call.id },
        }),
      );
      assert.equal(
        managerDelRes.status,
        403,
        "Support manager must NOT be allowed to delete callbacks (Admin only)",
      );

      // Also verify ai_run_ticket directly schedules an untimed callback when AI evaluates a callback query
      const aiRunTicketRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: {
            action: "create",
            channel: "email",
            subject: `AI Run Callback ${suffix}`,
            email: `ai.run.cb.${suffix}@example.test`,
            query: "I need to speak with an executive, please arrange a callback on 9876543288.",
            requestKey: randomUUID(),
          },
        }),
      );
      assert.equal(aiRunTicketRes.status, 200);
      const { id: aiRunTid } = (await aiRunTicketRes.json()) as { id: string };
      createdTicketIds.push(aiRunTid);

      const runAiRes = await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "ai_run_ticket", ticketId: aiRunTid },
        }),
      );
      assert.equal(runAiRes.status, 200);
      const runAiJson = (await runAiRes.json()) as {
        ok: boolean;
        scheduledCall: {
          id: string;
          ticketId: string;
          scheduledAt: string | null;
          source: string;
          status: string;
          customerPhone: string;
        } | null;
      };
      assert.ok(runAiJson.scheduledCall, "ai_run_ticket must automatically schedule a callback");
      assert.equal(runAiJson.scheduledCall.ticketId, aiRunTid);
      assert.equal(runAiJson.scheduledCall.source, "ai_detected");
      assert.equal(runAiJson.scheduledCall.status, "scheduled");
      assert.equal(runAiJson.scheduledCall.scheduledAt, null);
      assert.equal(runAiJson.scheduledCall.customerPhone, "9876543288");

      // Clean up test calls
      await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "delete_scheduled_call", callId: runAiJson.scheduledCall.id },
        }),
      );
      await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "delete_scheduled_call", callId: aiCall.id },
        }),
      );
      await supportPOST(
        req("/api/support", {
          method: "POST",
          cookie: adminCookie,
          body: { action: "delete_scheduled_call", callId: untimedManualJson.call.id },
        }),
      );
    });
  } finally {
    // Thorough cleanup so zero QA artifacts remain in the database
    await withRequestDatabase(async () => {
      const db = await operationsDb();
      for (const tid of createdTicketIds) {
        await db.prepare("DELETE FROM support_ai_token_usage WHERE ticket_id = ?").bind(tid).run().catch(() => null);
        await db.prepare("DELETE FROM support_ai_escalations WHERE ticket_id = ?").bind(tid).run().catch(() => null);
        await db.prepare("DELETE FROM support_events WHERE ticket_id = ?").bind(tid).run().catch(() => null);
        await db.prepare("DELETE FROM support_messages WHERE ticket_id = ?").bind(tid).run().catch(() => null);
        await db.prepare("DELETE FROM support_tickets WHERE id = ?").bind(tid).run().catch(() => null);
      }
      for (const tplId of createdTemplateIds) {
        await db.prepare("DELETE FROM support_reply_templates WHERE id = ?").bind(tplId).run().catch(() => null);
      }
      for (const docId of createdDocIds) {
        await db.prepare("DELETE FROM support_knowledge_documents WHERE id = ?").bind(docId).run().catch(() => null);
      }
      if (seededOrderId) {
        await db.prepare("DELETE FROM orders WHERE id = ?").bind(seededOrderId).run().catch(() => null);
      }
      await db.prepare("DELETE FROM support_email_domain_flags WHERE domain = ?").bind(qaDomain).run().catch(() => null);
      await db.prepare("DELETE FROM auth_login_attempts WHERE key = ? OR key = ?").bind(`email:${qaLockEmail}`, `ip:${qaLockIp}`).run().catch(() => null);

      const allUsers = [adminUser.id, managerUser.id, agentUser.id, viewerUser.id, ...createdUserIds];
      for (const uid of allUsers) {
        await db.prepare("DELETE FROM dashboard_sessions WHERE user_id = ?").bind(uid).run().catch(() => null);
        await db.prepare("DELETE FROM support_agents WHERE user_id = ?").bind(uid).run().catch(() => null);
        await db.prepare("DELETE FROM auth_users WHERE id = ?").bind(uid).run().catch(() => null);
      }
      await db
        .prepare("DELETE FROM activity_logs WHERE message LIKE ? OR details_json LIKE ?")
        .bind(`%${suffix}%`, `%${suffix}%`)
        .run()
        .catch(() => null);

      // Restore original AI settings
      if (originalAiSettings) {
        await db
          .prepare(
            `UPDATE support_ai_settings
             SET operating_mode = ?,
                 approval_mode_enabled = ?,
                 live_outbound_enabled = ?,
                 restricted_email_domains = ?::jsonb,
                 compaction_token_threshold = ?,
                 auto_reply_confidence_threshold = ?,
                 vip_order_value_threshold = ?,
                 debounce_seconds = ?,
                 human_action_policies = ?::jsonb,
                 brand_persona_prompt = ?,
                 ticket_label_singular = ?,
                 ticket_label_plural = ?
             WHERE id = 'default'`,
          )
          .bind(
            originalAiSettings.operating_mode,
            originalAiSettings.approval_mode_enabled,
            originalAiSettings.live_outbound_enabled,
            typeof originalAiSettings.restricted_email_domains === "string"
              ? originalAiSettings.restricted_email_domains
              : JSON.stringify(originalAiSettings.restricted_email_domains || []),
            originalAiSettings.compaction_token_threshold,
            originalAiSettings.auto_reply_confidence_threshold,
            originalAiSettings.vip_order_value_threshold,
            originalAiSettings.debounce_seconds,
            typeof originalAiSettings.human_action_policies === "string"
              ? originalAiSettings.human_action_policies
              : JSON.stringify(originalAiSettings.human_action_policies || []),
            originalAiSettings.brand_persona_prompt,
            originalAiSettings.ticket_label_singular || "Ticket",
            originalAiSettings.ticket_label_plural || "Tickets",
          )
          .run()
          .catch(() => null);
      }
      await db.close();
    });
  }
});
