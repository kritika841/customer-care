import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureAuthSchema, withRequestDatabase } from "../lib/database";
import { operationsDb } from "../lib/operations/schema";

if (!process.env.SUPABASE_DB_URL) {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

process.env.AI_LIVE_OUTBOUND_ENABLED = "false";
process.env.SUPPORT_TEST_DRY_RUN = "true";

const TEST_PASSWORD = "QaE2ePassword!2026";
const SUFFIX = randomUUID().slice(0, 8);

const ADMIN_USER = {
  id: `usr_qae2e_admin_${SUFFIX}`,
  email: `qae2e.admin.${SUFFIX}@satmi.in`,
  name: "QA E2E Admin",
  role: "admin",
};
const MANAGER_USER = {
  id: `usr_qae2e_mgr_${SUFFIX}`,
  email: `qae2e.mgr.${SUFFIX}@satmi.in`,
  name: "QA E2E Manager",
  role: "support_manager",
};
const AGENT_USER = {
  id: `usr_qae2e_agent_${SUFFIX}`,
  email: `qae2e.agent.${SUFFIX}@satmi.in`,
  name: "QA E2E Agent",
  role: "support_agent",
};

const CSAT_TICKET_ID = `t_qae2e_csat_${SUFFIX}`;
const CSAT_TOKEN = `qacsat${SUFFIX}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
const BULK_TICKET_ID = `t_qae2e_bulk_${SUFFIX}`;
const DELAY_TICKET_ID = `t_qae2e_delay_${SUFFIX}`;
const QA_ORDER_CODE = `SATMI-E2E-${SUFFIX.toUpperCase()}`;
const QA_AWB = `AWBE2E${SUFFIX.toUpperCase()}`;
const DELAY_ORDER_CODE = `DELAY-E2E-${SUFFIX.toUpperCase()}`;
const DELAY_AWB = `15379396${SUFFIX.slice(0, 6).toUpperCase()}`;

let seededOrderId: number | null = null;
let seededDelayOrderId: number | null = null;
let originalSettings: Record<string, unknown> | null = null;
const cleanupEmails: string[] = [];

function attachStrictPageGuards(page: Page, options: { allow401?: boolean } = {}) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xxResponses: string[] = [];
  const client4xxResponses: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (options.allow401 && /status of 401/i.test(text)) return;
      consoleErrors.push(text);
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      server5xxResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    } else if (res.status() >= 400) {
      client4xxResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });

  return {
    assertZeroErrors() {
      expect(
        consoleErrors,
        `Unexpected console.error: ${consoleErrors.join(" | ")} (4xx seen: ${client4xxResponses.join(", ")})`,
      ).toEqual([]);
      expect(pageErrors, `Unexpected pageerror: ${pageErrors.join(" | ")}`).toEqual([]);
      expect(
        server5xxResponses,
        `Unexpected 5xx responses: ${server5xxResponses.join(" | ")}`,
      ).toEqual([]);
    },
  };
}

async function signIn(page: Page, email: string, password = TEST_PASSWORD) {
  await page.goto("/auth/sign-in");
  await expect(page.locator('input[name="email"]')).toBeVisible();
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await Promise.all([
    page.waitForURL((u) => u.pathname === "/"),
    page.click('button[type="submit"]'),
  ]);
}

test.beforeAll(async () => {
  await withRequestDatabase(async () => {
    const db = await operationsDb();
    await ensureAuthSchema(db);

    originalSettings =
      (await db
        .prepare("SELECT * FROM support_ai_settings WHERE id = 'default'")
        .first<Record<string, unknown>>()) || null;

    await db
      .prepare(
        "UPDATE support_ai_settings SET approval_mode_enabled = TRUE, operating_mode = 'draft_only', live_outbound_enabled = FALSE, ticket_label_singular = 'Ticket', ticket_label_plural = 'Tickets' WHERE id = 'default'",
      )
      .run();

    for (const u of [ADMIN_USER, MANAGER_USER, AGENT_USER]) {
      await db
        .prepare(
          `INSERT INTO auth_users (id, email, encrypted_password, name, role, session_version)
           VALUES (?, ?, crypt(?, gen_salt('bf')), ?, ?, 1)
           ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, banned_until = NULL`,
        )
        .bind(u.id, u.email, TEST_PASSWORD, u.name, u.role)
        .run();

      await db
        .prepare(
          `INSERT INTO support_agents (user_id, email, name, role, available, max_open_tickets)
           VALUES (?, ?, ?, ?, TRUE, 25)
           ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, available = TRUE`,
        )
        .bind(u.id, u.email, u.name, u.role)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO support_mailboxes (email, connected_by)
         VALUES ('kritika@satmi.in', ?)
         ON CONFLICT (email) DO NOTHING`,
      )
      .bind(ADMIN_USER.id)
      .run();

    const syntheticOrderId = 992001;
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO orders (
           id, channel_order_id, channel_id, channel_name, customer_name,
           customer_email, customer_phone, customer_city, customer_state,
           order_date, created_at, updated_at, status, payment_method,
           payment_status, total, awb, courier, products_json, raw_json, synced_at
         ) VALUES (?, ?, 1, 'Shopify', 'Meera E2E', ?, '9876501234', 'Pune', 'Maharashtra', ?, ?, ?, 'IN TRANSIT', 'Prepaid', 'paid', 3200.00, ?, 'Delhivery', '[]', '{}', ?)
         ON CONFLICT (id) DO UPDATE SET channel_order_id = EXCLUDED.channel_order_id, awb = EXCLUDED.awb`,
      )
      .bind(syntheticOrderId, QA_ORDER_CODE, `meera.e2e.${SUFFIX}@example.com`, nowIso, nowIso, nowIso, QA_AWB, nowIso)
      .run();
    seededOrderId = syntheticOrderId;

    // Seed CSAT ticket with valid public token
    await db
      .prepare(
        `INSERT INTO support_tickets (
           id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
           channel, status, priority, version, assignee_id, csat_token, csat_expires_at
         ) VALUES (?, 'kritika@satmi.in', ?, 'CSAT QA Ticket', ?, 'Meera Kapoor', 'email', 'resolved', 'normal', 1, ?, ?, now() + interval '15 days')`,
      )
      .bind(CSAT_TICKET_ID, `qae2e-csat-${SUFFIX}`, `meera.csat.${SUFFIX}@example.com`, AGENT_USER.id, CSAT_TOKEN)
      .run();

    // Seed bulk-assign ticket
    await db
      .prepare(
        `INSERT INTO support_tickets (
           id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
           channel, status, priority, version, assignee_id
         ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Vikram Bulk QA', 'email', 'open', 'normal', 1, NULL)`,
      )
      .bind(BULK_TICKET_ID, `qae2e-bulk-${SUFFIX}`, `Bulk QA Ticket ${SUFFIX}`, `vikram.bulk.${SUFFIX}@example.com`)
      .run();

    await db
      .prepare(
        `INSERT INTO support_messages (id, ticket_id, direction, sender, recipients, body, delivery_status, created_by)
         VALUES (?, ?, 'inbound', 'Vikram Bulk QA', 'kritika@satmi.in', 'Checking bulk assignment flow.', 'received', 'system')`,
      )
      .bind(randomUUID(), BULK_TICKET_ID)
      .run();

    // Seed a 10-day-old undelivered Velocity Shipping order + linked delay customer query
    const syntheticDelayOrderId = 992002;
    const tenDaysAgoIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await db
      .prepare(
        `INSERT INTO orders (
           id, channel_order_id, channel_id, channel_name, customer_name,
           customer_email, customer_phone, customer_city, customer_state,
           order_date, created_at, updated_at, shipped_at, delivered_at,
           status, payment_method, payment_status, total, awb, courier,
           ndr_reason, ndr_attempts, products_json, raw_json, synced_at
         ) VALUES (?, ?, 1, 'Shopify', 'Kavya Delay E2E', ?, '9876540000', 'Jaipur', 'Rajasthan',
           ?, ?, ?, ?, '', 'ATTEMPTED DELIVERY', 'COD', 'pending', 1599.00, ?, 'xpressbees',
           'Address not found', 2, '[{"name":"Satmi Anarkali Set","quantity":1}]', ?, ?)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, shipped_at = EXCLUDED.shipped_at, delivered_at = ''`,
      )
      .bind(
        syntheticDelayOrderId,
        DELAY_ORDER_CODE,
        `kavya.delay.${SUFFIX}@example.com`,
        tenDaysAgoIso,
        tenDaysAgoIso,
        nowIso,
        tenDaysAgoIso,
        DELAY_AWB,
        JSON.stringify({
          shopify_tracking_url: `https://www.velocityshipping.in/track/${DELAY_AWB}`,
        }),
        nowIso,
      )
      .run();
    seededDelayOrderId = syntheticDelayOrderId;

    await db
      .prepare(
        `INSERT INTO support_tickets (
           id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
           channel, status, priority, version, order_id, assignee_id
         ) VALUES (?, 'kritika@satmi.in', ?, ?, ?, 'Kavya Delay E2E', 'email', 'open', 'high', 1, ?, ?)`,
      )
      .bind(
        DELAY_TICKET_ID,
        `qae2e-delay-${SUFFIX}`,
        `Order not received after 10 days ${SUFFIX}`,
        `kavya.delay.${SUFFIX}@example.com`,
        syntheticDelayOrderId,
        AGENT_USER.id,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO support_messages (id, ticket_id, direction, sender, recipients, body, delivery_status, created_by)
         VALUES (?, ?, 'inbound', 'Kavya Delay E2E', 'kritika@satmi.in', 'It has been 10 days since my order shipped and I still have not received it.', 'received', 'system')`,
      )
      .bind(randomUUID(), DELAY_TICKET_ID)
      .run();
  });
});

test.afterAll(async () => {
  await withRequestDatabase(async () => {
    const db = await operationsDb();
    for (const tid of [CSAT_TICKET_ID, BULK_TICKET_ID, DELAY_TICKET_ID]) {
      await db.prepare("DELETE FROM support_scheduled_calls WHERE ticket_id = ?").bind(tid).run().catch(() => null);
      await db.prepare("DELETE FROM support_events WHERE ticket_id = ?").bind(tid).run().catch(() => null);
      await db.prepare("DELETE FROM support_messages WHERE ticket_id = ?").bind(tid).run().catch(() => null);
      await db.prepare("DELETE FROM support_tickets WHERE id = ?").bind(tid).run().catch(() => null);
    }
    await db
      .prepare(
        "DELETE FROM support_scheduled_calls WHERE customer_name LIKE 'E2E Call Customer %' OR customer_name LIKE 'E2E Cancel Customer %'",
      )
      .run()
      .catch(() => null);
    // Remove any manually created tickets/templates from this E2E suffix
    await db.prepare("DELETE FROM support_events WHERE ticket_id IN (SELECT id FROM support_tickets WHERE subject LIKE ?)").bind(`%${SUFFIX}%`).run().catch(() => null);
    await db.prepare("DELETE FROM support_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE subject LIKE ?)").bind(`%${SUFFIX}%`).run().catch(() => null);
    await db.prepare("DELETE FROM support_tickets WHERE subject LIKE ?").bind(`%${SUFFIX}%`).run().catch(() => null);
    await db.prepare("DELETE FROM support_reply_templates WHERE name LIKE ?").bind(`%${SUFFIX}%`).run().catch(() => null);
    if (seededOrderId) {
      await db.prepare("DELETE FROM orders WHERE id = ?").bind(seededOrderId).run().catch(() => null);
    }
    if (seededDelayOrderId) {
      await db.prepare("DELETE FROM orders WHERE id = ?").bind(seededDelayOrderId).run().catch(() => null);
    }
    for (const em of cleanupEmails) {
      await db.prepare("DELETE FROM support_agents WHERE LOWER(email) = LOWER(?)").bind(em).run().catch(() => null);
      await db.prepare("DELETE FROM auth_users WHERE LOWER(email) = LOWER(?)").bind(em).run().catch(() => null);
    }
    for (const u of [ADMIN_USER, MANAGER_USER, AGENT_USER]) {
      await db.prepare("DELETE FROM dashboard_sessions WHERE user_id = ?").bind(u.id).run().catch(() => null);
      await db.prepare("DELETE FROM support_agents WHERE user_id = ?").bind(u.id).run().catch(() => null);
      await db.prepare("DELETE FROM auth_users WHERE id = ?").bind(u.id).run().catch(() => null);
    }
    await db.prepare("DELETE FROM activity_logs WHERE message LIKE ? OR details::text LIKE ?").bind(`%${SUFFIX}%`, `%${SUFFIX}%`).run().catch(() => null);

    if (originalSettings) {
      await db
        .prepare(
          `UPDATE support_ai_settings
           SET operating_mode = ?,
               approval_mode_enabled = ?,
               live_outbound_enabled = ?,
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
          originalSettings.operating_mode,
          originalSettings.approval_mode_enabled,
          originalSettings.live_outbound_enabled,
          originalSettings.compaction_token_threshold,
          originalSettings.auto_reply_confidence_threshold,
          originalSettings.vip_order_value_threshold,
          originalSettings.debounce_seconds,
          typeof originalSettings.human_action_policies === "string"
            ? originalSettings.human_action_policies
            : JSON.stringify(originalSettings.human_action_policies || []),
          originalSettings.brand_persona_prompt,
          originalSettings.ticket_label_singular || "Ticket",
          originalSettings.ticket_label_plural || "Tickets",
        )
        .run()
        .catch(() => null);
    }
  });
});

test.describe("Full-Dashboard QA E2E Verification Suite", () => {
  test("1. Auth redirects, invalid sign-in, /preview redirect & sign-out flow", async ({ page }) => {
    const guards = attachStrictPageGuards(page, { allow401: true });

    // Unauthenticated redirects
    await page.goto("/");
    await expect(page).toHaveURL(/\/auth\/sign-in/);
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/\/auth\/sign-in/);

    // Invalid sign-in shows alert without 500
    await page.fill('input[name="email"]', ADMIN_USER.email);
    await page.fill('input[name="password"]', "WrongPass999!");
    await page.click('button[type="submit"]');
    await expect(page.locator('p[role="alert"]')).toContainText(/incorrect/i);

    // Valid sign-in -> / -> /preview redirects back to /
    await signIn(page, ADMIN_USER.email);
    await page.goto("/preview");
    await expect(page).toHaveURL((u) => u.pathname === "/");

    // Sign out via AccountMenu
    await page.getByRole("button", { name: "Open account menu" }).click();
    await Promise.all([
      page.waitForURL(/\/auth\/sign-in/),
      page.getByRole("button", { name: /Sign out/i }).click(),
    ]);

    // After sign-out, protected page redirects again
    await page.goto("/");
    await expect(page).toHaveURL(/\/auth\/sign-in/);

    guards.assertZeroErrors();
  });

  test("2. Complete ticket workspace lifecycle: create, status=escalated, priority, notes, link/track/unlink order, macro CRUD, resolve & delete", async ({
    page,
  }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    const subj = `QA Live Ticket ${SUFFIX}`;
    const custEmail = `meera.e2e.${SUFFIX}@example.com`;

    // Open New Ticket modal & create
    await page.getByRole("button", { name: /New Ticket/i }).click();
    const createDialog = page.getByRole("dialog", { name: /New ticket/i });
    await expect(createDialog).toBeVisible();
    await createDialog.getByPlaceholder("customer@example.com").fill(custEmail);
    await createDialog.getByPlaceholder(/Order inquiry/i).fill(subj);
    await createDialog.getByPlaceholder(/Write the customer query/i).fill("Please check my order status.");
    await createDialog.getByRole("button", { name: "Create ticket" }).click();
    await expect(createDialog).toBeHidden({ timeout: 15_000 });

    // Open created ticket from inbox
    const ticketRow = page.getByText(subj).first();
    await expect(ticketRow).toBeVisible({ timeout: 15_000 });
    await ticketRow.click();

    // Workspace header visible
    const statusSelect = page.getByLabel("Status", { exact: true });
    await expect(statusSelect).toBeVisible({ timeout: 15_000 });

    // BUG-01 verification: switch Status to in_progress -> escalated -> open
    await statusSelect.selectOption("in_progress");
    await expect(statusSelect).toHaveValue("in_progress");
    await statusSelect.selectOption("escalated");
    await expect(statusSelect).toHaveValue("escalated");
    await expect(page.locator('div[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0);
    await statusSelect.selectOption("open");
    await expect(statusSelect).toHaveValue("open");

    // Priority & Assignee
    await page.getByLabel("Priority").selectOption("urgent");
    await expect(page.getByLabel("Priority")).toHaveValue("urgent");
    await page.getByLabel("Assignee").selectOption(AGENT_USER.id);
    await expect(page.getByLabel("Assignee")).toHaveValue(AGENT_USER.id);

    // Add internal note
    await page.getByLabel("Add internal note").fill(`Private QA note ${SUFFIX}`);
    await page.getByRole("button", { name: /Add note/i }).click();
    await expect(page.getByText(`Private QA note ${SUFFIX}`)).toBeVisible();

    // Customer Link Order search: BUG-09 check (2 chars must NOT show "No matching Shopify orders found.")
    await page.getByRole("button", { name: /Link order/i }).click();
    const searchInput = page.getByPlaceholder(/Search order #, phone/i);
    await searchInput.fill("SA");
    await expect(page.getByText(/No matching Shopify orders found/i)).toHaveCount(0);

    // Full search -> Attach -> Track modal -> Unlink
    await searchInput.fill(QA_ORDER_CODE);
    await expect(page.getByText(QA_ORDER_CODE).first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Attach" }).first().click();
    await expect(page.getByText("Linked", { exact: true })).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: /Track/i }).first().click();
    const trackDialog = page.getByRole("dialog");
    await expect(trackDialog).toContainText(QA_AWB, { timeout: 10_000 });
    await trackDialog.getByRole("button", { name: "Close", exact: true }).click();

    await page.getByRole("button", { name: "Unlink" }).click();
    await expect(page.getByText("Linked", { exact: true })).toHaveCount(0);

    // Quick Replies & Template CRUD
    await page.getByRole("button", { name: "Quick replies and macros" }).click();
    await page.getByRole("button", { name: "Manage" }).click();
    const tplDialog = page.getByRole("dialog", { name: /Quick response templates/i });
    await expect(tplDialog).toBeVisible();
    await tplDialog.getByRole("button", { name: /New template/i }).click();
    const tplName = `QA Macro ${SUFFIX}`;
    await tplDialog.getByPlaceholder("e.g. NDR Update", { exact: true }).fill(tplName);
    await tplDialog.getByPlaceholder("e.g. ndr", { exact: true }).fill(`qa${SUFFIX.slice(0, 4)}`);
    await tplDialog
      .getByPlaceholder("Write a reusable response…")
      .fill("Hi {{customer_name}}, your order is on track!");
    await tplDialog.getByRole("button", { name: "Save template" }).click();
    await expect(tplDialog.getByText(tplName)).toBeVisible({ timeout: 10_000 });

    // Close template modal, insert via /shortcut, verify AI-only crafting flow (no direct human send!), then approve & resolve
    await tplDialog.getByRole("button", { name: "Close dialog" }).click();
    const replyBox = page.getByLabel("Tell AI what to answer");
    await replyBox.fill(`/qa${SUFFIX.slice(0, 4)}`);
    await expect(page.getByRole("listbox", { name: "Quick reply commands" })).toBeVisible();
    await replyBox.press("Enter");
    await expect(replyBox).toHaveValue(/your order is on track/i);

    // Direct human Send / Resolve must NOT be available before AI crafts the reply
    await expect(page.getByTestId("workspace-approve-send-btn")).toHaveCount(0);
    await expect(page.getByTestId("workspace-approve-resolve-btn")).toHaveCount(0);

    // Tell AI to craft the response -> verify read-only AI preview appears
    await page.getByTestId("workspace-craft-ai-btn").click();
    const aiVerifyCard = page.getByTestId("workspace-ai-verify-card");
    await expect(aiVerifyCard).toBeVisible({ timeout: 25_000 });
    await expect(aiVerifyCard).toContainText(/AI Crafted Reply/i);

    // Editing the instruction must invalidate prior AI approval until re-crafted
    await replyBox.fill("Tell the customer their order is on track and arriving shortly.");
    await expect(aiVerifyCard).toHaveCount(0);
    await page.getByTestId("workspace-craft-ai-btn").click();
    await expect(aiVerifyCard).toBeVisible({ timeout: 25_000 });

    // Human verifies and clicks Approve, AI Send & Resolve
    await page.getByTestId("workspace-approve-resolve-btn").click();
    await expect(statusSelect).toHaveValue("resolved", { timeout: 15_000 });

    // Clean up template
    await page.getByRole("button", { name: "Quick replies and macros" }).click();
    await page.getByRole("button", { name: "Manage" }).click();
    const tplDialog2 = page.getByRole("dialog", { name: /Quick response templates/i });
    await tplDialog2.getByText(tplName).click();
    page.once("dialog", (d) => d.accept());
    await tplDialog2.getByRole("button", { name: "Delete" }).click();
    await expect(tplDialog2.getByText(tplName)).toHaveCount(0);
    await tplDialog2.getByRole("button", { name: "Close dialog" }).click();

    // Delete the test ticket
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /Remove ticket/i }).click();
    await expect(statusSelect).toHaveCount(0, { timeout: 15_000 });

    guards.assertZeroErrors();
  });

  test("3. Bulk ticket selection & bulk assign (BUG-08) + filters, sort & layout switch", async ({ page }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    // Search for seeded bulk ticket
    const searchInput = page.getByPlaceholder(/Search customer, order/i);
    await searchInput.fill(`Bulk QA Ticket ${SUFFIX}`);
    await expect(page.getByText(`Bulk QA Ticket ${SUFFIX}`)).toBeVisible({ timeout: 15_000 });

    // BUG-08 verification: select checkbox in review table -> bulk assign bar appears -> assign to QA Agent
    const rowCheckbox = page.getByRole("checkbox", { name: /Select ticket/i }).first();
    await expect(rowCheckbox).toBeVisible();
    await rowCheckbox.check();
    await expect(page.getByText("1 selected")).toBeVisible();
    await page.getByLabel("Bulk assign agent").selectOption(AGENT_USER.id);
    await page.getByRole("button", { name: /^Assign$/ }).click();
    await expect(page.getByText("1 selected")).toHaveCount(0, { timeout: 10_000 });

    // Clear search and test channel + sort + layout switch
    await page.getByRole("button", { name: "Clear search" }).click();
    await page.getByLabel("Filter by channel").selectOption("email");
    await page.getByLabel("Sort queries").selectOption("ticket_desc");
    await page.getByRole("button", { name: /Switch to card view/i }).click();
    await page.getByRole("button", { name: /Switch to table view/i }).click();

    guards.assertZeroErrors();
  });

  test("4. AI & Memory all 5 sub-tabs + Guardrails humanActionPolicies persistence (BUG-02)", async ({
    page,
  }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    await page.getByRole("button", { name: /AI & Memory/i }).click();
    await expect(page.getByRole("button", { name: /Guardrails/i })).toBeVisible({ timeout: 15_000 });

    // Switch through all 5 sub-tabs
    for (const tabName of [
      "Needs Input",
      "Store Brain & AI Memory",
      "Test Simulator",
      "Token Spend",
      "AI Timeline",
    ]) {
      await page.getByRole("button", { name: new RegExp(tabName, "i") }).first().click();
    }

    // Open Guardrails drawer, add custom human escalation policy, save, reload, verify persisted (BUG-02)
    const customPolicy = `qa_e2e_policy_${SUFFIX}`;
    await page.getByRole("button", { name: /Guardrails/i }).click();
    const policyInput = page.locator('input[value*="arrange_callback"], input[value*="damaged_or_wrong_item"]').first();
    await expect(policyInput).toBeVisible();
    const existingVal = await policyInput.inputValue();
    await policyInput.fill(`${existingVal}, ${customPolicy}`);
    await page.getByRole("button", { name: /Save Guardrails/i }).click();
    await expect(page.getByText(/Updated AI settings/i)).toBeVisible({ timeout: 10_000 });

    // Reload and verify persistence
    await page.reload();
    await page.getByRole("button", { name: /Guardrails/i }).click();
    await expect(page.locator(`input[value*="${customPolicy}"]`)).toBeVisible({ timeout: 10_000 });

    guards.assertZeroErrors();
  });

  test("5. Insights, Settings (Nomenclature + Agents + Domains) & Activity Logs views", async ({ page }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    // Insights
    await page.getByRole("button", { name: /^Insights$/i }).click();
    await expect(page.getByRole("heading", { name: "Support Insights" })).toBeVisible({ timeout: 15_000 });
    await page.getByLabel("Insights window").selectOption("7");
    await page.getByLabel("Insights window").selectOption("30");
    await page.getByRole("button", { name: "Refresh" }).click();

    // Settings: Nomenclature roundtrip + Restricted Email Domains card visible
    await page.getByRole("button", { name: /^Settings$/i }).click();
    await expect(page.getByRole("heading", { name: /Settings & Channels/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("email-domain-settings-card")).toBeVisible();

    const singularInput = page.getByPlaceholder("Ticket", { exact: true });
    const pluralInput = page.getByPlaceholder("Tickets", { exact: true });
    await singularInput.fill("Case");
    await pluralInput.fill("Cases");
    await page.getByRole("button", { name: "Save Nomenclature" }).click();
    await expect(page.getByText(/Updated nomenclature to "Case" \/ "Cases"/i)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: /New Case/i })).toBeVisible();

    // Restore Ticket / Tickets
    await singularInput.fill("Ticket");
    await pluralInput.fill("Tickets");
    await page.getByRole("button", { name: "Save Nomenclature" }).click();
    await expect(page.getByText(/Updated nomenclature to "Ticket" \/ "Tickets"/i)).toBeVisible({ timeout: 10_000 });

    // Activity Logs
    await page.getByRole("button", { name: /^Activity$/i }).click();
    await expect(page.getByRole("heading", { name: "Activity Log" })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Refresh" }).click();

    guards.assertZeroErrors();
  });

  test("6. Admin Users CRUD (/admin/users) + Manager & Agent RBAC UI boundaries", async ({ page }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: /Support Team & Users/i })).toBeVisible({ timeout: 15_000 });

    // Add new user via modal
    const tempEmail = `qae2e.temp.${SUFFIX}@satmi.in`;
    cleanupEmails.push(tempEmail);
    await page.getByRole("button", { name: "Add user" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add user" });
    await expect(addDialog).toBeVisible();
    await addDialog.locator('input[name="name"]').fill("QA E2E Temp");
    await addDialog.locator('input[name="email"]').fill(tempEmail);
    await addDialog.locator('input[name="password"]').fill("QaTempPass2026!");
    await addDialog.locator('select[name="role"]').selectOption("support_agent");
    await addDialog.getByRole("button", { name: "Add user" }).click();
    await expect(addDialog).toBeHidden({ timeout: 15_000 });

    const userRow = page.locator("article", { hasText: tempEmail });
    await expect(userRow).toBeVisible({ timeout: 10_000 });

    // Disable -> Enable -> Revoke sessions -> Delete
    await userRow.getByRole("button", { name: "Disable" }).click();
    await expect(userRow.getByText("Disabled", { exact: true })).toBeVisible({ timeout: 10_000 });
    await userRow.getByRole("button", { name: "Enable" }).click();
    await expect(userRow.getByText("Active", { exact: true })).toBeVisible({ timeout: 10_000 });
    await userRow.getByRole("button", { name: "Revoke sessions" }).click();
    await expect(page.getByText(/revoked/i)).toBeVisible({ timeout: 10_000 });

    page.once("dialog", (d) => d.accept());
    await userRow.getByRole("button", { name: "Delete" }).click();
    await expect(userRow).toHaveCount(0, { timeout: 10_000 });

    // Sign out & verify Manager is redirected away from /admin/users
    await page.getByRole("button", { name: "Open account menu" }).click();
    await Promise.all([
      page.waitForURL(/\/auth\/sign-in/),
      page.getByRole("button", { name: /Sign out/i }).click(),
    ]);

    await signIn(page, MANAGER_USER.email);
    await expect(page.getByRole("link", { name: /^Users$/i })).toHaveCount(0);
    await page.goto("/admin/users");
    await expect(page).toHaveURL((u) => u.pathname === "/");

    // Sign out & verify Support Agent lands in Agent Queue and cannot see manager sections
    await page.getByRole("button", { name: "Open account menu" }).click();
    await Promise.all([
      page.waitForURL(/\/auth\/sign-in/),
      page.getByRole("button", { name: /Sign out/i }).click(),
    ]);

    await signIn(page, AGENT_USER.email);
    await expect(page.getByRole("button", { name: /^Settings$/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Insights$/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /AI & Memory/i })).toHaveCount(0);

    guards.assertZeroErrors();
  });

  test("7. Public CSAT page (/csat/[token]) end-to-end + Mobile viewport navigation", async ({ page }) => {
    const guards = attachStrictPageGuards(page);

    // Invalid token shows clean expired/invalid state
    await page.goto("/csat/not_a_real_token_123456");
    await expect(page.getByText(/Feedback link expired or invalid/i)).toBeVisible();

    // Valid token renders customer greeting, submits 5-star rating & locks on reload
    await page.goto(`/csat/${CSAT_TOKEN}`);
    await expect(page.getByText(/How was your support experience, Meera\?/i)).toBeVisible();
    await page.getByRole("button", { name: "Rate 5 out of 5 stars" }).click();
    await page.getByPlaceholder(/Tell us what went well/i).fill("Fast and courteous help!");
    await page.getByRole("button", { name: "Submit Feedback" }).click();
    await expect(page.getByText(/Thank you for your feedback!/i)).toBeVisible({ timeout: 10_000 });

    // Reloading shows saved thank-you state (no duplicate submission allowed)
    await page.reload();
    await expect(page.getByText(/Thank you for your feedback!/i)).toBeVisible();
    await expect(page.getByText(/Fast and courteous help!/i)).toBeVisible();

    // Mobile viewport check as Admin
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, ADMIN_USER.email);
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    await page.getByRole("button", { name: /^Insights$/i }).click();
    await expect(page.getByRole("heading", { name: "Support Insights" })).toBeVisible({ timeout: 15_000 });

    guards.assertZeroErrors();
  });

  test("8. Delivery Delays view (?view=delays): 7+ day undelivered shipments, XLSX/CSV aggregator export & delay queries", async ({ page }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    // Navigate via sidebar to Delivery Delays
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: /Delivery Delays/i }).click();
    const view = page.getByTestId("delayed-orders-view");
    await expect(view).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/view=delays/);

    // Filter search to our 10-day-old seeded order
    await view.getByLabel("Search delayed orders and queries").fill(DELAY_ORDER_CODE);
    await expect(view.getByText(DELAY_ORDER_CODE)).toBeVisible({ timeout: 15_000 });
    await expect(view.getByText(DELAY_AWB)).toBeVisible();
    await expect(view.getByText("Velocity Shipping").first()).toBeVisible();

    // Select checkbox and download real .xlsx and .csv aggregator escalation sheets
    await view.getByRole("checkbox", { name: `Select order ${DELAY_ORDER_CODE}` }).check();
    await expect(view.getByText(/1 delayed order\(s\) selected/i)).toBeVisible();

    const [xlsxDownload] = await Promise.all([
      page.waitForEvent("download"),
      view.getByTestId("export-delayed-xlsx-btn").click(),
    ]);
    expect(xlsxDownload.suggestedFilename()).toMatch(/^satmi-delayed-orders-.*\.xlsx$/);

    const [csvDownload] = await Promise.all([
      page.waitForEvent("download"),
      view.getByTestId("export-delayed-csv-btn").click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/^satmi-delayed-orders-.*\.csv$/);

    // Switch to Order Delay Queries (Tickets) tab and open linked ticket
    await view.getByRole("tab", { name: /Order Delay Queries/i }).click();
    await expect(view.getByText(`Order not received after 10 days ${SUFFIX}`)).toBeVisible({ timeout: 10_000 });
    await view.getByRole("button", { name: /Open Ticket/i }).first().click();
    await expect(page.getByText("Customer Information")).toBeVisible({ timeout: 15_000 });

    guards.assertZeroErrors();
  });

  test("9. Call Schedule view (?view=calls): schedule a customer callback, display exact timing, mark done & clean up", async ({ page }) => {
    const guards = attachStrictPageGuards(page);
    await signIn(page, ADMIN_USER.email);

    // Navigate via sidebar to Call Schedule
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: /Call Schedule/i }).click();
    await expect(page).toHaveURL(/view=calls/);
    await expect(page.getByRole("heading", { name: /Call Schedule & Arranged Callbacks/i })).toBeVisible({ timeout: 15_000 });

    // Open Schedule Call form and create a call
    await page.getByTestId("open-schedule-call-btn").click();
    const form = page.getByTestId("schedule-call-form");
    await expect(form).toBeVisible();
    await form.getByPlaceholder("e.g. 9955729365").fill("9876501122");
    await form.getByPlaceholder("Customer name").fill(`E2E Call Customer ${SUFFIX}`);
    await form.getByPlaceholder("e.g. SI0727027").fill("SI0799111");
    await form.getByPlaceholder(/Confirm re-delivery/i).fill(`Callback check ${SUFFIX}`);
    await form.getByTestId("submit-schedule-call-btn").click();

    // Mark the scheduled call done and delete the E2E fixture cleanly
    const row = page.locator("[data-testid^='scheduled-call-row-']").filter({ hasText: `E2E Call Customer ${SUFFIX}` }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByText("9876501122")).toBeVisible();
    await row.getByRole("button", { name: /Mark Done/i }).click();
    await expect(row.getByText("COMPLETED", { exact: true })).toBeVisible({ timeout: 10_000 });

    page.once("dialog", (d) => void d.accept());
    await row.getByTitle("Delete call entry").click();
    await expect(page.getByText(`E2E Call Customer ${SUFFIX}`)).toBeHidden({ timeout: 10_000 });

    // Schedule an untimed callback (no date/time), then cancel with a mandatory reason & verify Admin view
    await page.getByTestId("open-schedule-call-btn").click();
    await expect(form).toBeVisible();
    await form.getByPlaceholder("e.g. 9955729365").fill("9876501133");
    await form.getByPlaceholder("Customer name").fill(`E2E Cancel Customer ${SUFFIX}`);
    await form.getByPlaceholder(/Confirm re-delivery/i).fill(`Untimed callback ${SUFFIX}`);
    await form.getByTestId("submit-schedule-call-btn").click();

    const cancelRow = page
      .locator("[data-testid^='scheduled-call-row-']")
      .filter({ hasText: `E2E Cancel Customer ${SUFFIX}` })
      .first();
    await expect(cancelRow).toBeVisible({ timeout: 15_000 });
    await expect(cancelRow.getByText("Time Not Set")).toHaveCount(0);

    // Open Cancel modal and confirm reason is mandatory before cancelling
    await cancelRow.locator("[data-testid^='cancel-call-btn-']").click();
    const cancelModal = page.getByTestId("cancel-call-modal");
    await expect(cancelModal).toBeVisible();
    await expect(cancelModal.getByTestId("confirm-cancel-call-btn")).toBeDisabled();
    const e2eCancelReason = `Resolved via chat before call ${SUFFIX}`;
    await cancelModal.getByTestId("cancel-call-reason-input").fill(e2eCancelReason);
    await expect(cancelModal.getByTestId("confirm-cancel-call-btn")).toBeEnabled();
    await cancelModal.getByTestId("confirm-cancel-call-btn").click();
    await expect(cancelModal).toBeHidden({ timeout: 10_000 });

    // Admin sees cancelled callback & exact agent reason prominently in Admin Cancelled Review panel
    const adminCancelPanel = page.getByTestId("admin-cancelled-calls-panel");
    await expect(adminCancelPanel).toBeVisible({ timeout: 10_000 });
    await expect(adminCancelPanel.getByText(e2eCancelReason)).toBeVisible();

    // Clean up cancelled E2E fixture cleanly
    await page.getByTestId("call-filter-cancelled").click();
    const cancelledRow = page
      .locator("[data-testid^='scheduled-call-row-']")
      .filter({ hasText: `E2E Cancel Customer ${SUFFIX}` })
      .first();
    await expect(cancelledRow).toBeVisible({ timeout: 10_000 });
    await expect(cancelledRow.getByText(e2eCancelReason)).toBeVisible();
    page.once("dialog", (d) => void d.accept());
    await cancelledRow.getByTitle("Delete call entry").click();
    await expect(page.getByText(`E2E Cancel Customer ${SUFFIX}`)).toBeHidden({ timeout: 10_000 });

    guards.assertZeroErrors();
  });
});
