import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { HttpError } from "../http";
import { decrypt as decryptToken, encrypt as encryptToken } from "./gmail";
import { operationsDb } from "./schema";
import { assignWaitingTickets, mailbox, supportEvent } from "./support";
import { checkAiLiveOutboundGate } from "./ai-gate";
import { computeSlaDueAt } from "./sla";
import { extractEmojisFromText } from "./social-comment-utils";

const GRAPH_BASE = "https://graph.facebook.com/v21.0";
const IG_GRAPH_BASE = "https://graph.instagram.com/v21.0";
const SYNC_LOOKBACK_DAYS = 30;

type GraphIgAccount = {
  id: string;
  name?: string;
  username?: string;
};

type GraphPageInfo = {
  id: string;
  name?: string;
  access_token?: string;
  instagram_business_account?: GraphIgAccount;
  connected_instagram_account?: GraphIgAccount;
};

type GraphMessageItem = {
  id: string;
  created_time?: string;
  from?: { id: string; name?: string; username?: string; email?: string };
  to?: { data?: Array<{ id: string; name?: string; username?: string }> };
  message?: string;
  attachments?: {
    data?: Array<{
      id: string;
      mime_type?: string;
      name?: string;
      file_url?: string;
      image_data?: { url?: string };
    }>;
  };
};

type GraphConversation = {
  id: string;
  updated_time?: string;
  participants?: {
    data?: Array<{ id: string; name?: string; username?: string; email?: string }>;
  };
  messages?: {
    data?: GraphMessageItem[];
    paging?: { next?: string };
  };
};

function stripAccessTokenFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete("access_token");
    return u.toString();
  } catch {
    return rawUrl.replace(/([?&])access_token=[^&]+(&|$)/g, "$1").replace(/[?&]$/, "");
  }
}

function redactMetaError(msg: string): string {
  return String(msg || "").replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]");
}

async function graphGetUrl<T>(fullUrl: string, accessToken: string, timeoutMs = 25000): Promise<T> {
  const cleanUrl = stripAccessTokenFromUrl(fullUrl);
  const res = await fetch(cleanUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string };
  };
  if (!res.ok || data?.error) {
    if (data?.error?.error_subcode === 2534084) {
      throw new HttpError(
        400,
        "Instagram inbox scan timed out in Development Mode (Standard Access) because @satmi.in has many customer threads. Switch Satmi Support to Live Mode with Advanced Access for instagram_manage_messages (or use /api/support/meta/webhook for Tester DMs)."
      );
    }
    throw new HttpError(
      400,
      redactMetaError(data?.error?.message || `Meta Graph API request failed (${res.status})`)
    );
  }
  return data;
}

async function graphGet<T>(
  path: string,
  accessToken: string,
  base = GRAPH_BASE,
  timeoutMs = 25000
): Promise<T> {
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  return graphGetUrl<T>(url.toString(), accessToken, timeoutMs);
}

async function ensureDefaultMailboxRow() {
  const db = await operationsDb();
  await db
    .prepare(
      `INSERT INTO support_mailboxes (email, connected_by)
       VALUES (?, 'system')
       ON CONFLICT (email) DO NOTHING`
    )
    .bind(mailbox())
    .run();
}

export function getConfiguredMetaSystemToken() {
  return (process.env.META_SYSTEM_USER_TOKEN || "").trim();
}

async function resolveAssignedPages(token: string, preferredPageId?: string): Promise<GraphPageInfo[]> {
  const richFields =
    "id,name,access_token,instagram_business_account{id,name,username},connected_instagram_account{id,name,username}";
  const basicFields = "id,name,access_token";
  const pageMap = new Map<string, GraphPageInfo>();

  for (const endpoint of [
    `/me/accounts?fields=${richFields}`,
    `/me/accounts?fields=${basicFields}`,
    `/me/assigned_pages?fields=${richFields}`,
    `/me/assigned_pages?fields=${basicFields}`,
  ]) {
    try {
      const res = await graphGet<{ data?: GraphPageInfo[] }>(endpoint, token);
      for (const page of res.data || []) {
        if (!page.id) continue;
        const existing = pageMap.get(page.id);
        pageMap.set(page.id, existing ? { ...existing, ...page } : page);
      }
    } catch {
      // Endpoint or optional IG fields may not be granted yet
    }
  }

  const targetId = (preferredPageId || process.env.META_PAGE_ID || "").trim();
  if (targetId && (!pageMap.has(targetId) || !pageMap.get(targetId)?.instagram_business_account)) {
    for (const endpoint of [
      `/${encodeURIComponent(targetId)}?fields=${richFields}`,
      `/${encodeURIComponent(targetId)}?fields=${basicFields}`,
    ]) {
      try {
        const directPage = await graphGet<GraphPageInfo>(endpoint, token);
        if (directPage?.id) {
          const existing = pageMap.get(directPage.id);
          pageMap.set(directPage.id, existing ? { ...existing, ...directPage } : directPage);
          break;
        }
      } catch {
        // Direct lookup not permitted for this token
      }
    }
  }

  return Array.from(pageMap.values());
}

async function inspectGrantedPermissions(token: string): Promise<Set<string>> {
  try {
    const res = await graphGet<{ data?: Array<{ permission: string; status: string }> }>(
      "/me/permissions",
      token
    );
    return new Set(
      (res.data || [])
        .filter((p) => p.status === "granted")
        .map((p) => p.permission)
    );
  } catch {
    return new Set();
  }
}

export async function listMetaPages(rawToken?: string) {
  const token = (rawToken || getConfiguredMetaSystemToken()).trim();
  if (!token) throw new HttpError(400, "Meta System User token is not configured");
  const pages = await resolveAssignedPages(token);
  return pages.map((p) => ({
    id: p.id,
    name: p.name || p.id,
    instagram: p.instagram_business_account || p.connected_instagram_account || null,
  }));
}

/**
 * Connects Facebook Page & linked Instagram Business Account using a Meta System User Token
 * (or Page/User Access Token).
 */
export async function connectMetaToken(
  rawToken: string | undefined,
  userId: string,
  preferredPageId?: string
) {
  const token = (rawToken || getConfiguredMetaSystemToken()).trim();
  if (!token) {
    throw new HttpError(400, "Meta System User token is required (configure META_SYSTEM_USER_TOKEN or paste a token)");
  }

  if (token.startsWith("IG")) {
    const igMe = await graphGet<{ id?: string; user_id?: string; username?: string; name?: string }>(
      "/me?fields=id,user_id,username,name",
      token,
      IG_GRAPH_BASE
    );
    const igAccountId = String(igMe.user_id || igMe.id || "");
    if (!igAccountId) {
      throw new HttpError(400, "Could not resolve Instagram account from Instagram Login token");
    }
    const handle = igMe.username ? `@${igMe.username.replace(/^@/, "")}` : igMe.name || "Instagram";
    const db = await operationsDb();
    await ensureDefaultMailboxRow();
    await db
      .prepare(
        `INSERT INTO support_social_accounts (
           channel, account_id, account_name, username, page_id, encrypted_access_token, last_error, connected_by, updated_at
         ) VALUES ('instagram', ?, ?, ?, 'ig_login', ?, '', ?, NOW())
         ON CONFLICT (channel) DO UPDATE SET
           account_id = EXCLUDED.account_id,
           account_name = EXCLUDED.account_name,
           username = EXCLUDED.username,
           page_id = EXCLUDED.page_id,
           encrypted_access_token = EXCLUDED.encrypted_access_token,
           last_error = '',
           connected_by = EXCLUDED.connected_by,
           updated_at = NOW()`
      )
      .bind(igAccountId, igMe.name || handle, handle, encryptToken(token), userId)
      .run();

    return {
      facebookPage: { id: "", name: "" },
      instagramAccount: { id: igAccountId, username: handle },
      availablePages: [],
      missingPermissions: [],
    };
  }

  const targetPageId = (preferredPageId || process.env.META_PAGE_ID || "").trim();
  const pages = await resolveAssignedPages(token, targetPageId);
  let pageInfo: GraphPageInfo | null = null;

  if (pages.length > 0) {
    pageInfo =
      (targetPageId ? pages.find((p) => p.id === targetPageId) : undefined) ||
      pages.find((p) => p.instagram_business_account || p.connected_instagram_account) ||
      pages.find((p) => p.name?.toLowerCase().includes("satmi")) ||
      pages[0] ||
      null;
  }

  if (!pageInfo) {
    let me: (GraphPageInfo & { category?: string }) | null = null;
    try {
      me = await graphGet<GraphPageInfo & { category?: string }>(
        "/me?fields=id,name,category,instagram_business_account{id,name,username},connected_instagram_account{id,name,username}",
        token
      );
    } catch {
      try {
        me = await graphGet<GraphPageInfo & { category?: string }>("/me?fields=id,name,category", token);
      } catch {
        try {
          me = await graphGet<GraphPageInfo & { category?: string }>("/me?fields=id,name", token);
        } catch {
          const convProbe = await graphGet<{
            data?: GraphConversation[];
            paging?: { next?: string };
          }>("/me/conversations?platform=messenger&limit=1&fields=id,participants", token).catch(
            () => null
          );
          if (convProbe?.data) {
            const nextUrl = convProbe.paging?.next || "";
            const nextMatch = nextUrl.match(/\/v[\d.]+\/(\d+)\/conversations/);
            const targetId = nextMatch?.[1] || targetPageId || "";
            const allParticipants = convProbe.data[0]?.participants?.data || [];
            const pageParticipant =
              (targetId ? allParticipants.find((p) => p.id === targetId) : undefined) ||
              allParticipants.find((p) => p.email?.endsWith("@facebook.com") && p.id === targetId) ||
              allParticipants.find((p) => p.name?.toLowerCase().includes("satmi"));
            const resolvedId = pageParticipant?.id || targetId;
            if (resolvedId) {
              me = {
                id: resolvedId,
                name: pageParticipant?.name || "Satmi",
                category: "Facebook Page",
              };
            }
          }
        }
      }
    }
    if (!me?.id) throw new HttpError(400, "Could not resolve Facebook Page from Meta token");
    if (!me.category) {
      throw new HttpError(
        400,
        "This User token has no Facebook Pages selected (/me/accounts is empty). Choose your 'Satmi' Page & Instagram account, then retry."
      );
    }
    pageInfo = { ...me, access_token: token };
  }

  const pageAccessToken = pageInfo.access_token || token;
  const encrypted = encryptToken(pageAccessToken);
  const granted = await inspectGrantedPermissions(token);

  const missingFbPerms = ["pages_messaging", "pages_manage_metadata"].filter(
    (p) => granted.size > 0 && !granted.has(p)
  );
  const missingIgPerms = ["instagram_basic", "instagram_manage_messages"].filter(
    (p) => granted.size > 0 && !granted.has(p)
  );

  let ig =
    pageInfo.instagram_business_account ||
    pageInfo.connected_instagram_account ||
    null;

  if (!ig) {
    try {
      const assignedIg = await graphGet<{ data?: GraphIgAccount[] }>(
        "/me/assigned_instagram_accounts?fields=id,username,name",
        token
      );
      if (assignedIg.data && assignedIg.data.length > 0) {
        ig = assignedIg.data[0];
      }
    } catch {
      // Requires instagram_basic permission on System User token
    }
  }

  const fbWarning = missingFbPerms.length
    ? `Connected to ${pageInfo.name || "Facebook Page"}, but System User token is missing permissions: ${missingFbPerms.join(", ")}`
    : "";
  const igWarning = missingIgPerms.length
    ? `System User token needs ${missingIgPerms.join(", ")} (and assigned Instagram asset in Business Manager) to pull/reply to Instagram DMs.`
    : "";

  const db = await operationsDb();
  await ensureDefaultMailboxRow();

  await db
    .prepare(
      `INSERT INTO support_social_accounts (
         channel, account_id, account_name, username, page_id, encrypted_access_token, last_error, connected_by, updated_at
       ) VALUES ('facebook', ?, ?, ?, ?, ?, ?, ?, NOW())
       ON CONFLICT (channel) DO UPDATE SET
         account_id = EXCLUDED.account_id,
         account_name = EXCLUDED.account_name,
         username = EXCLUDED.username,
         page_id = EXCLUDED.page_id,
         encrypted_access_token = EXCLUDED.encrypted_access_token,
         last_error = EXCLUDED.last_error,
         connected_by = EXCLUDED.connected_by,
         updated_at = NOW()`
    )
    .bind(
      pageInfo.id,
      pageInfo.name || "Facebook Page",
      pageInfo.name || "Facebook Page",
      pageInfo.id,
      encrypted,
      fbWarning,
      userId
    )
    .run();

  const existingIg = await db
    .prepare("SELECT page_id FROM support_social_accounts WHERE channel='instagram'")
    .first<{ page_id?: string }>();

  if (ig?.id || (granted.size > 0 && existingIg?.page_id !== "ig_login")) {
    await db
      .prepare(
        `INSERT INTO support_social_accounts (
           channel, account_id, account_name, username, page_id, encrypted_access_token, last_error, connected_by, updated_at
         ) VALUES ('instagram', ?, ?, ?, ?, ?, ?, ?, NOW())
         ON CONFLICT (channel) DO UPDATE SET
           account_id = EXCLUDED.account_id,
           account_name = EXCLUDED.account_name,
           username = EXCLUDED.username,
           page_id = EXCLUDED.page_id,
           encrypted_access_token = EXCLUDED.encrypted_access_token,
           last_error = EXCLUDED.last_error,
           connected_by = EXCLUDED.connected_by,
           updated_at = NOW()`
      )
      .bind(
        ig?.id || "",
        ig?.name || ig?.username || (pageInfo.name ? `${pageInfo.name} Instagram` : "Instagram"),
        ig?.username
          ? `@${ig.username.replace(/^@/, "")}`
          : ig?.name || (ig ? "Instagram" : "Pending instagram_basic"),
        pageInfo.id,
        encrypted,
        igWarning,
        userId
      )
      .run();
  }

  try {
    const subRes = await fetch(
      `${GRAPH_BASE}/${encodeURIComponent(pageInfo.id)}/subscribed_apps?subscribed_fields=messages,feed`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${pageAccessToken}` },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!subRes.ok) {
      await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(pageInfo.id)}/subscribed_apps?subscribed_fields=messages`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${pageAccessToken}` },
          signal: AbortSignal.timeout(10000),
        }
      );
    }
  } catch {
    // Non-fatal if pages_manage_metadata is absent
  }

  return {
    facebookPage: { id: pageInfo.id, name: pageInfo.name || "Facebook Page" },
    instagramAccount: ig
      ? { id: ig.id, username: ig.username || ig.name || "Instagram" }
      : null,
    availablePages: pages.map((p) => ({ id: p.id, name: p.name || p.id })),
    missingPermissions: [...new Set([...missingFbPerms, ...missingIgPerms])],
  };
}

export async function ensureMetaSystemConnection(userId = "system") {
  const sysToken = getConfiguredMetaSystemToken();
  if (!sysToken) return null;
  return connectMetaToken(sysToken, userId, process.env.META_PAGE_ID);
}

function isMetaSystemNotice(text: string) {
  const clean = text.trim();
  return (
    /^Facebook created this chat because /i.test(clean) ||
    /^Facebook ने यह चैट इसलिए बनाई है क्योंकि /i.test(clean) ||
    /^Auto-label added:/i.test(clean) ||
    /replied to a post\.\s*See post\(/i.test(clean) ||
    /^You are responding to a user comment to a post on your Page/i.test(clean) ||
    /^Lead stage set to /i.test(clean)
  );
}

function shouldFallbackToSingleInstagramThread(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "AbortError" ||
    err.name === "TimeoutError" ||
    err.message.includes("Standard Access") ||
    err.message.includes("timed out") ||
    err.message.includes("aborted due to timeout") ||
    err.message.includes("reduce the amount of data")
  );
}

async function fetchConversationMessages(
  convId: string,
  accessToken: string,
  base: string,
  cutoffMs: number
): Promise<GraphMessageItem[]> {
  const collected: GraphMessageItem[] = [];
  let nextUrl: string | undefined =
    `${base}/${encodeURIComponent(convId)}/messages?limit=50&fields=id,created_time,from,to,message,attachments`;

  for (let page = 0; page < 5 && nextUrl; page++) {
    const res: {
      data?: GraphMessageItem[];
      paging?: { next?: string };
    } = await graphGetUrl(nextUrl, accessToken, 25000);
    const items = res.data || [];
    if (!items.length) break;

    let hitOlderThanCutoff = false;
    for (const item of items) {
      const ts = item.created_time ? Date.parse(item.created_time) : 0;
      if (ts && ts < cutoffMs) {
        hitOlderThanCutoff = true;
        continue;
      }
      collected.push(item);
    }

    if (hitOlderThanCutoff) break;
    nextUrl = res.paging?.next;
  }

  return collected;
}

async function fetchConversationsWindow(
  channel: "facebook" | "instagram",
  pageId: string,
  accessToken: string,
  isIgLogin: boolean,
  cutoffMs: number
): Promise<{ conversations: GraphConversation[]; partialNotice: string }> {
  const platform = channel === "instagram" ? "instagram" : "messenger";
  const base = isIgLogin ? IG_GRAPH_BASE : GRAPH_BASE;
  const listBasePath = isIgLogin
    ? `/me/conversations?platform=instagram`
    : `/${encodeURIComponent(pageId)}/conversations?platform=${platform}`;

  const collected: GraphConversation[] = [];
  const seenIds = new Set<string>();
  let partialNotice = "";

  // First try standard batch pagination (25 for FB, 15 for IG) across the 30-day window
  const batchLimit = channel === "instagram" ? 15 : 25;
  let nextUrl: string | undefined =
    `${base}${listBasePath}&limit=${batchLimit}&fields=id,updated_time,participants`;

  try {
    for (let page = 0; page < 25 && nextUrl; page++) {
      const res: {
        data?: GraphConversation[];
        paging?: { next?: string };
      } = await graphGetUrl(nextUrl, accessToken, 25000);
      const rows = res.data || [];
      if (!rows.length) break;

      let reachedOlder = false;
      for (const conv of rows) {
        if (!conv.id || seenIds.has(conv.id)) continue;
        const ts = conv.updated_time ? Date.parse(conv.updated_time) : 0;
        if (ts && ts < cutoffMs) {
          reachedOlder = true;
          continue;
        }
        seenIds.add(conv.id);
        collected.push(conv);
      }

      if (reachedOlder) break;
      nextUrl = res.paging?.next;
    }
  } catch (err) {
    // Instagram Development Mode / Standard Access times out on batch queries (>1 thread) when
    // scanning non-tester customer threads. Fall back to limit=1 pagination so accessible threads
    // (such as App Testers / recent threads) are still synced cleanly.
    if (channel === "instagram" && shouldFallbackToSingleInstagramThread(err)) {
      let singleUrl: string | undefined =
        `${base}${listBasePath}&limit=1&fields=id,updated_time`;
      for (let i = 0; i < 15 && singleUrl; i++) {
        try {
          const singleRes: {
            data?: GraphConversation[];
            paging?: { next?: string };
          } = await graphGetUrl(singleUrl, accessToken, 20000);
          const rows = singleRes.data || [];
          if (!rows.length) break;

          let reachedOlder = false;
          for (const conv of rows) {
            if (!conv.id || seenIds.has(conv.id)) continue;
            const ts = conv.updated_time ? Date.parse(conv.updated_time) : 0;
            if (ts && ts < cutoffMs) {
              reachedOlder = true;
              continue;
            }
            try {
              const detail = await graphGet<GraphConversation>(
                `/${encodeURIComponent(conv.id)}?fields=id,updated_time,participants`,
                accessToken,
                base,
                20000
              );
              seenIds.add(conv.id);
              collected.push({ ...conv, ...detail });
            } catch {
              seenIds.add(conv.id);
              collected.push(conv);
            }
          }
          if (reachedOlder) break;
          singleUrl = singleRes.paging?.next;
        } catch (stepErr) {
          if (shouldFallbackToSingleInstagramThread(stepErr)) {
            partialNotice =
              collected.length > 0
                ? `Synced ${collected.length} accessible IG thread(s); Meta Standard Access timed out scanning non-tester threads (enable Live Mode + Advanced Access for instagram_manage_messages to sync all historical IG DMs).`
                : "Instagram inbox scan timed out in Meta Development Mode (Standard Access). Switch Satmi Support to Live Mode with Advanced Access for instagram_manage_messages.";
            break;
          }
          throw stepErr;
        }
      }
    } else {
      throw err;
    }
  }

  // Fetch 30-day messages for each conversation in small parallel batches
  const batchSize = 5;
  for (let i = 0; i < collected.length; i += batchSize) {
    const chunk = collected.slice(i, i + batchSize);
    await Promise.all(
      chunk.map(async (conv) => {
        try {
          const msgs = await fetchConversationMessages(conv.id, accessToken, base, cutoffMs);
          conv.messages = { data: msgs };
        } catch {
          conv.messages = { data: [] };
        }
      })
    );
  }

  return { conversations: collected, partialNotice };
}

/**
 * Pulls conversations & messages from the last 30 days on Facebook Messenger and Instagram Direct.
 */
export async function syncMetaInboxes(lookbackDays = SYNC_LOOKBACK_DAYS) {
  const db = await operationsDb();
  await ensureDefaultMailboxRow();

  let accounts = await db
    .prepare("SELECT * FROM support_social_accounts WHERE encrypted_access_token <> ''")
    .all<Record<string, unknown>>();

  if (!accounts.results.length && getConfiguredMetaSystemToken()) {
    await ensureMetaSystemConnection("system").catch(() => null);
    accounts = await db
      .prepare("SELECT * FROM support_social_accounts WHERE encrypted_access_token <> ''")
      .all<Record<string, unknown>>();
  }

  const cutoffMs = Date.now() - Math.max(1, lookbackDays) * 86400_000;
  let imported = 0;
  let threadsSynced = 0;
  const channelResults: Record<string, { threads: number; imported: number; error: string }> = {};

  for (const account of accounts.results) {
    const channel = String(account.channel) as "facebook" | "instagram";
    const pageId = String(account.page_id || account.account_id || "");
    const selfAccountId = String(account.account_id || pageId);
    if (!pageId) continue;

    let channelImported = 0;
    let channelThreads = 0;

    try {
      const accessToken = decryptToken(String(account.encrypted_access_token));
      const isIgLogin = channel === "instagram" && pageId === "ig_login";

      const { conversations, partialNotice } = await fetchConversationsWindow(
        channel,
        pageId,
        accessToken,
        isIgLogin,
        cutoffMs
      );

      for (const conv of conversations) {
        const messages = [...(conv.messages?.data || [])].reverse();
        if (!messages.length) continue;

        const nonEmptyMsgs = messages.filter(
          (m) => Boolean(m.message?.trim()) || Boolean(m.attachments?.data?.length)
        );
        if (
          nonEmptyMsgs.length === 1 &&
          !nonEmptyMsgs[0].attachments?.data?.length &&
          String(nonEmptyMsgs[0].message || "").trim() === "."
        ) {
          continue;
        }

        const participants = conv.participants?.data || [];
        const customerParticipant =
          participants.find((p) => p.id !== pageId && p.id !== selfAccountId) ||
          messages.find((m) => m.from?.id && m.from.id !== pageId && m.from.id !== selfAccountId)
            ?.from;

        const externalUserId = String(customerParticipant?.id || conv.id);
        const customerUsername = customerParticipant?.username
          ? `@${customerParticipant.username.replace(/^@/, "")}`
          : "";
        const customerName =
          customerParticipant?.name ||
          customerUsername ||
          `${channel === "instagram" ? "Instagram" : "Facebook"} User`;
        const customerIdentifier =
          customerUsername ||
          customerParticipant?.email ||
          `${channel}:${externalUserId}`;

        const isCustomerMsg = (m: GraphMessageItem) =>
          m.from?.id !== pageId && m.from?.id !== selfAccountId && Boolean(m.message?.trim());
        const realCustomerMsg = messages.find(
          (m) => isCustomerMsg(m) && !isMetaSystemNotice(String(m.message || ""))
        );
        const rawFirst = String(realCustomerMsg?.message || "").replace(/\s+/g, " ").trim();
        const firstSnippet = rawFirst ? rawFirst.slice(0, 72) : "";
        const subject =
          firstSnippet ||
          `${channel === "instagram" ? "Instagram DM" : "Facebook Message"} from ${customerName}`;

        const threadKey = `${channel === "instagram" ? "ig" : "fb"}:${conv.id}`;
        const latestConvTs = conv.updated_time
          ? new Date(conv.updated_time).toISOString()
          : new Date().toISOString();

        await db.transaction(async (sql) => {
          await sql`SELECT pg_advisory_xact_lock(hashtext(${threadKey}))`;
          const [existing] = await sql`
            SELECT id, status FROM support_tickets
            WHERE mailbox = ${mailbox()} AND gmail_thread_id = ${threadKey}
            FOR UPDATE
          `;

          const ticketId = existing ? String(existing.id) : randomUUID();

          if (!existing) {
            const slaDue = computeSlaDueAt(latestConvTs, "normal");
            await sql`
              INSERT INTO support_tickets (
                id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
                channel, external_user_id, external_username, status, updated_at, last_inbound_at, sla_due_at
              ) VALUES (
                ${ticketId}, ${mailbox()}, ${threadKey}, ${subject}, ${customerIdentifier}, ${customerName},
                ${channel}, ${externalUserId}, ${customerUsername || customerName}, 'open', ${latestConvTs}::timestamptz, ${latestConvTs}::timestamptz, ${slaDue}::timestamptz
              )
            `;
          }

          let hasNewInbound = false;
          let latestInboundIso = "";
          let earliestOutboundIso = "";
          for (const msg of messages) {
            const msgKey = `${channel}:${msg.id}`;
            const [already] = await sql`
              SELECT id FROM support_messages WHERE gmail_message_id = ${msgKey}
            `;
            if (already) continue;

            const isOutbound =
              msg.from?.id === pageId || msg.from?.id === selfAccountId;
            const direction = isOutbound ? "outbound" : "inbound";
            const createdAt = msg.created_time
              ? new Date(msg.created_time).toISOString()
              : new Date().toISOString();
            if (!isOutbound) {
              hasNewInbound = true;
              if (!latestInboundIso || createdAt > latestInboundIso) latestInboundIso = createdAt;
            } else if (!earliestOutboundIso || createdAt < earliestOutboundIso) {
              earliestOutboundIso = createdAt;
            }

            const msgAttachments = (msg.attachments?.data || [])
              .map((a, idx) => {
                const url = a.file_url || a.image_data?.url || "";
                const mimeType =
                  a.mime_type ||
                  (a.image_data?.url ? "image/jpeg" : "");
                const name =
                  a.name ||
                  (mimeType.startsWith("image/") ? `image-${idx + 1}.jpg` : `attachment-${idx + 1}`);
                return {
                  attachmentId: a.id || `${msg.id}-${idx}`,
                  name,
                  mimeType,
                  ...(url ? { url } : {}),
                };
              })
              .filter((a) => Boolean(a.url || a.attachmentId));

            const bodyText =
              msg.message?.trim() ||
              (msgAttachments.length
                ? ""
                : "(Media message)");

            await sql`
              INSERT INTO support_messages (
                id, ticket_id, gmail_message_id, message_id, direction, sender, recipients,
                body, attachments, delivery_status, created_at
              ) VALUES (
                ${randomUUID()}, ${ticketId}, ${msgKey}, ${msg.id}, ${direction},
                ${isOutbound ? String(account.account_name || channel) : customerName},
                ${isOutbound ? customerIdentifier : String(account.account_name || channel)},
                ${bodyText},
                ${sql.json(msgAttachments)},
                ${isOutbound ? "sent" : "received"},
                ${createdAt}
              )
            `;
            channelImported++;
            imported++;
          }

          if (earliestOutboundIso) {
            await sql`
              UPDATE support_tickets
              SET first_response_at = COALESCE(first_response_at, ${earliestOutboundIso}::timestamptz)
              WHERE id = ${ticketId}
            `;
          }

          if (existing && hasNewInbound) {
            const inboundTs = latestInboundIso || latestConvTs;
            await sql`
              UPDATE support_tickets
              SET status = CASE WHEN status IN ('waiting', 'resolved') THEN 'open' ELSE status END,
                  resolved_at = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_at END,
                  external_user_id = ${externalUserId},
                  external_username = ${customerUsername || customerName},
                  last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${inboundTs}::timestamptz), ${inboundTs}::timestamptz),
                  updated_at = GREATEST(updated_at, ${latestConvTs}::timestamptz),
                  version = version + 1
              WHERE id = ${ticketId}
            `;
          }

          await assignWaitingTickets(sql);
        });
        channelThreads++;
        threadsSynced++;
      }

      await db
        .prepare(
          "UPDATE support_social_accounts SET last_sync_at = NOW(), last_error = ? WHERE channel = ?"
        )
        .bind(partialNotice, channel)
        .run();

      channelResults[channel] = {
        threads: channelThreads,
        imported: channelImported,
        error: partialNotice,
      };
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : "Sync failed";
      await db
        .prepare("UPDATE support_social_accounts SET last_error = ? WHERE channel = ?")
        .bind(errMsg, channel)
        .run();
      channelResults[channel] = {
        threads: channelThreads,
        imported: channelImported,
        error: errMsg,
      };
    }
  }

  return { ok: true, imported, threadsSynced, channels: channelResults };
}

async function postMetaMessage(
  endpoint: string,
  accessToken: string,
  payload: Record<string, unknown>
): Promise<{ message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } }> {
  const res = await fetch(stripAccessTokenFromUrl(endpoint), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const data = (await res.json().catch(() => ({}))) as {
    message_id?: string;
    error?: { message?: string; code?: number; error_subcode?: number };
  };
  if (!res.ok || data.error) {
    const err = new Error(
      redactMetaError(data.error?.message || `Meta Send API failed (${res.status})`)
    ) as Error & {
      code?: number;
      subcode?: number;
      isNetworkUncertain?: boolean;
    };
    err.code = data.error?.code;
    err.subcode = data.error?.error_subcode;
    err.isNetworkUncertain = false;
    throw err;
  }
  return data;
}

type OutboundMetaAttachment = {
  attachmentId?: string;
  name: string;
  mimeType?: string;
  dataBase64?: string;
};

async function postMetaAttachment(
  endpoint: string,
  accessToken: string,
  recipientId: string,
  att: OutboundMetaAttachment,
  extraFields: Record<string, string> = {}
): Promise<{ message_id?: string }> {
  const mime = String(att.mimeType || "application/octet-stream");
  const metaType = mime.startsWith("image/")
    ? "image"
    : mime.startsWith("video/")
      ? "video"
      : mime.startsWith("audio/")
        ? "audio"
        : "file";

  const form = new FormData();
  form.set("recipient", JSON.stringify({ id: recipientId }));
  form.set(
    "message",
    JSON.stringify({
      attachment: { type: metaType, payload: { is_reusable: false } },
    })
  );
  for (const [k, v] of Object.entries(extraFields)) {
    form.set(k, v);
  }
  const bytes = Buffer.from(String(att.dataBase64 || ""), "base64");
  form.set("filedata", new Blob([bytes], { type: mime }), att.name || "attachment");

  const res = await fetch(stripAccessTokenFromUrl(endpoint), {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  const data = (await res.json().catch(() => ({}))) as {
    message_id?: string;
    error?: { message?: string; code?: number; error_subcode?: number };
  };
  if (!res.ok || data.error) {
    const err = new Error(
      redactMetaError(data.error?.message || `Meta attachment send failed (${res.status})`)
    ) as Error & {
      code?: number;
      subcode?: number;
      isNetworkUncertain?: boolean;
    };
    err.code = data.error?.code;
    err.subcode = data.error?.error_subcode;
    err.isNetworkUncertain = false;
    throw err;
  }
  return data;
}

type MetaDeliveryState = {
  textSent?: boolean;
  sentAttachmentIds?: string[];
  lastMessageId?: string;
};

function parseMetaDeliveryState(raw: unknown): MetaDeliveryState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    textSent: Boolean(obj.textSent),
    sentAttachmentIds: Array.isArray(obj.sentAttachmentIds)
      ? obj.sentAttachmentIds.map(String)
      : [],
    lastMessageId: typeof obj.lastMessageId === "string" ? obj.lastMessageId : undefined,
  };
}

/**
 * Flushes outbound Instagram and Facebook replies from support_messages to the actual Meta inbox.
 * Uses atomic row claiming (`FOR UPDATE OF m SKIP LOCKED`) and tracks partial text/attachment delivery
 * so retries never duplicate already-sent text or attachments.
 */
export async function flushMetaOutbox() {
  const db = await operationsDb();

  // Reclaim stale 'sending' rows (> 5 min) as 'uncertain' so operators verify before retrying
  await db
    .prepare(
      `UPDATE support_messages
       SET delivery_status = 'uncertain',
           last_error = 'Send interrupted or timed out; verify in Meta Business Suite before retrying'
       WHERE direction = 'outbound'
         AND delivery_status = 'sending'
         AND COALESCE(send_started_at, created_at) < now() - interval '5 minutes'
         AND ticket_id IN (SELECT id FROM support_tickets WHERE channel IN ('instagram', 'facebook'))`
    )
    .run();

  const socialRows = await db
    .prepare("SELECT * FROM support_social_accounts")
    .all<Record<string, unknown>>();
  const accountByChannel = new Map(
    socialRows.results.map((r) => [String(r.channel), r])
  );

  let sentCount = 0;

  for (let i = 0; i < 20; i++) {
    const m = await db.transaction(async (sql) => {
      const [r] = await sql`
        SELECT m.*, t.channel, t.external_user_id, t.external_username, t.customer_email
        FROM support_messages m
        JOIN support_tickets t ON t.id = m.ticket_id
        WHERE m.direction = 'outbound'
          AND t.channel IN ('instagram', 'facebook')
          AND m.delivery_status = 'queued'
          AND m.attempts < 5
        ORDER BY m.created_at
        FOR UPDATE OF m SKIP LOCKED
        LIMIT 1
      `;
      if (!r) return null;
      await sql`
        UPDATE support_messages
        SET delivery_status = 'sending',
            send_started_at = now(),
            attempts = attempts + 1
        WHERE id = ${r.id}
      `;
      return r;
    });
    if (!m) break;

    if (String(m.created_by || "") === "ai_agent") {
      const gate = await checkAiLiveOutboundGate({
        channel: String(m.channel || ""),
        customerEmail: String(m.customer_email || ""),
        externalUsername: String(m.external_username || ""),
        externalUserId: String(m.external_user_id || ""),
      });
      if (!gate.allowed) {
        await db
          .prepare(
            "UPDATE support_messages SET delivery_status = 'ai_draft', send_started_at = NULL, last_error = ? WHERE id = ?"
          )
          .bind(gate.reason, m.id)
          .run();
        continue;
      }
    }

    const channel = String(m.channel) as "instagram" | "facebook";
    const account = accountByChannel.get(channel);
    const recipientId = String(m.external_user_id || "");
    const recipientHandle = String(m.external_username || m.customer_email || "").toLowerCase();
    const isTestFixtureMeta =
      process.env.SUPPORT_TEST_DRY_RUN === "true" ||
      /^(?:e2e_|test_|l3_)/i.test(recipientId) ||
      /^@?(?:e2e_|test_|l3_)/i.test(recipientHandle);

    if (isTestFixtureMeta) {
      const messageRowId = String(m.id);
      const ticketRowId = String(m.ticket_id);
      await db.transaction(async (sql) => {
        await sql`
          UPDATE support_messages
          SET delivery_status = 'sent',
              gmail_message_id = ${`${channel}:test_sent_${messageRowId}`},
              message_id = ${`test_sent_${messageRowId}`},
              last_error = '',
              send_started_at = NULL
          WHERE id = ${messageRowId}
        `;
        await sql`
          UPDATE support_tickets
          SET status = ${m.resolve_after_send ? "resolved" : "waiting"},
              first_response_at = COALESCE(first_response_at, NOW()),
              resolved_at = CASE WHEN ${Boolean(m.resolve_after_send)} THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
              updated_at = NOW(),
              version = version + 1
          WHERE id = ${ticketRowId}
        `;
        await supportEvent(
          sql,
          String(m.created_by || "system"),
          ticketRowId,
          "outbound_sent",
          { id: messageRowId, channel, dryRunFixture: true }
        );
      });
      sentCount++;
      continue;
    }

    const deliveryState = parseMetaDeliveryState(m.meta_delivery_state);
    const sentAttSet = new Set(deliveryState.sentAttachmentIds || []);

    const persistPartialState = async () => {
      await db
        .prepare("UPDATE support_messages SET meta_delivery_state = ?::jsonb WHERE id = ?")
        .bind(
          JSON.stringify({
            textSent: Boolean(deliveryState.textSent),
            sentAttachmentIds: [...sentAttSet],
            ...(deliveryState.lastMessageId ? { lastMessageId: deliveryState.lastMessageId } : {}),
          }),
          m.id
        )
        .run()
        .catch(() => null);
    };

    try {
      if (!account || !String(account.encrypted_access_token || "")) {
        throw Object.assign(
          new Error(
            `${channel === "instagram" ? "Instagram" : "Facebook"} inbox is not connected in Mailbox & team settings`
          ),
          { isNetworkUncertain: false }
        );
      }
      if (!recipientId) {
        throw Object.assign(new Error(`Missing recipient ID for ${channel} conversation`), {
          isNetworkUncertain: false,
        });
      }

      const accessToken = decryptToken(String(account.encrypted_access_token));
      const pageId = String(account.page_id || account.account_id || "me");
      const accountId = String(account.account_id || "");
      const isIgLogin = channel === "instagram" && pageId === "ig_login";
      const messageText = String(m.body || "").trim();
      const attachments = (Array.isArray(m.attachments) ? m.attachments : []).filter(
        (a): a is OutboundMetaAttachment =>
          Boolean(a && typeof a === "object" && "dataBase64" in a && a.dataBase64)
      );

      let payloadResult: { message_id?: string } = {
        ...(deliveryState.lastMessageId ? { message_id: deliveryState.lastMessageId } : {}),
      };

      if (channel === "instagram") {
        const primaryEndpoint = isIgLogin
          ? `${IG_GRAPH_BASE}/me/messages`
          : `${GRAPH_BASE}/${encodeURIComponent(pageId)}/messages`;
        const fallbackEndpoint =
          !isIgLogin && accountId && accountId !== pageId
            ? `${GRAPH_BASE}/${encodeURIComponent(accountId)}/messages`
            : "";

        let activeEndpoint = primaryEndpoint;
        if (messageText && !deliveryState.textSent) {
          try {
            payloadResult = await postMetaMessage(activeEndpoint, accessToken, {
              recipient: { id: recipientId },
              message: { text: messageText },
            });
          } catch (igErr) {
            if (fallbackEndpoint) {
              activeEndpoint = fallbackEndpoint;
              payloadResult = await postMetaMessage(activeEndpoint, accessToken, {
                recipient: { id: recipientId },
                message: { text: messageText },
              });
            } else {
              throw igErr;
            }
          }
          deliveryState.textSent = true;
          if (payloadResult.message_id) deliveryState.lastMessageId = payloadResult.message_id;
          await persistPartialState();
        }
        for (let idx = 0; idx < attachments.length; idx++) {
          const att = attachments[idx];
          const attKey = String(att.attachmentId || `${att.name}:${idx}`);
          if (sentAttSet.has(attKey)) continue;
          try {
            payloadResult = await postMetaAttachment(activeEndpoint, accessToken, recipientId, att);
          } catch (attErr) {
            if (fallbackEndpoint && activeEndpoint !== fallbackEndpoint) {
              activeEndpoint = fallbackEndpoint;
              payloadResult = await postMetaAttachment(activeEndpoint, accessToken, recipientId, att);
            } else {
              throw attErr;
            }
          }
          sentAttSet.add(attKey);
          if (payloadResult.message_id) deliveryState.lastMessageId = payloadResult.message_id;
          await persistPartialState();
        }
      } else {
        const fbEndpoint = `${GRAPH_BASE}/${encodeURIComponent(pageId)}/messages`;
        let useHumanTag = false;
        if (messageText && !deliveryState.textSent) {
          try {
            payloadResult = await postMetaMessage(fbEndpoint, accessToken, {
              recipient: { id: recipientId },
              messaging_type: "RESPONSE",
              message: { text: messageText },
            });
          } catch (fbErr) {
            const metaErr = fbErr as Error & { code?: number; subcode?: number };
            const isOutside24h =
              metaErr.code === 10 ||
              metaErr.subcode === 2018278 ||
              /outside.*window|24.?hour/i.test(metaErr.message || "");
            if (isOutside24h) {
              useHumanTag = true;
              try {
                payloadResult = await postMetaMessage(fbEndpoint, accessToken, {
                  recipient: { id: recipientId },
                  messaging_type: "MESSAGE_TAG",
                  tag: "HUMAN_AGENT",
                  message: { text: messageText },
                });
              } catch (tagErr) {
                const tagMsg = tagErr instanceof Error ? tagErr.message : String(tagErr);
                if (/HUMAN_AGENT|prior approval/i.test(tagMsg)) {
                  throw Object.assign(
                    new Error(
                      "Meta 24-hour reply window expired for this conversation, and this Meta app does not have HUMAN_AGENT tag approval yet. Reply from Meta Business Suite or request Human Agent permission in Meta App Review."
                    ),
                    { isNetworkUncertain: false }
                  );
                }
                throw tagErr;
              }
            } else {
              throw fbErr;
            }
          }
          deliveryState.textSent = true;
          if (payloadResult.message_id) deliveryState.lastMessageId = payloadResult.message_id;
          await persistPartialState();
        }
        for (let idx = 0; idx < attachments.length; idx++) {
          const att = attachments[idx];
          const attKey = String(att.attachmentId || `${att.name}:${idx}`);
          if (sentAttSet.has(attKey)) continue;
          try {
            payloadResult = await postMetaAttachment(
              fbEndpoint,
              accessToken,
              recipientId,
              att,
              useHumanTag
                ? { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" }
                : { messaging_type: "RESPONSE" }
            );
          } catch (attErr) {
            const metaErr = attErr as Error & { code?: number; subcode?: number };
            const isOutside24h =
              !useHumanTag &&
              (metaErr.code === 10 ||
                metaErr.subcode === 2018278 ||
                /outside.*window|24.?hour/i.test(metaErr.message || ""));
            if (isOutside24h) {
              useHumanTag = true;
              try {
                payloadResult = await postMetaAttachment(
                  fbEndpoint,
                  accessToken,
                  recipientId,
                  att,
                  { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" }
                );
              } catch (tagErr) {
                const tagMsg = tagErr instanceof Error ? tagErr.message : String(tagErr);
                if (/HUMAN_AGENT|prior approval/i.test(tagMsg)) {
                  throw Object.assign(
                    new Error(
                      "Meta 24-hour reply window expired for this conversation, and this Meta app does not have HUMAN_AGENT tag approval yet. Reply from Meta Business Suite or request Human Agent permission in Meta App Review."
                    ),
                    { isNetworkUncertain: false }
                  );
                }
                throw tagErr;
              }
            } else {
              throw attErr;
            }
          }
          sentAttSet.add(attKey);
          if (payloadResult.message_id) deliveryState.lastMessageId = payloadResult.message_id;
          await persistPartialState();
        }
      }

      const externalMsgId = payloadResult.message_id || deliveryState.lastMessageId || `meta_${randomUUID()}`;
      const messageRowId = String(m.id);
      const ticketRowId = String(m.ticket_id);

      await db.transaction(async (sql) => {
        await sql`
          UPDATE support_messages
          SET delivery_status = 'sent',
              gmail_message_id = ${`${channel}:${externalMsgId}`},
              message_id = ${externalMsgId},
              last_error = '',
              send_started_at = NULL
          WHERE id = ${messageRowId}
        `;
        await sql`
          UPDATE support_tickets
          SET status = ${m.resolve_after_send ? "resolved" : "waiting"},
              first_response_at = COALESCE(first_response_at, NOW()),
              resolved_at = CASE WHEN ${Boolean(m.resolve_after_send)} THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
              updated_at = NOW(),
              version = version + 1
          WHERE id = ${ticketRowId}
        `;
        await supportEvent(
          sql,
          String(m.created_by || "system"),
          ticketRowId,
          "outbound_sent",
          { id: messageRowId, channel }
        );
      });
      sentCount++;
    } catch (e) {
      const errObj = e as Error & { isNetworkUncertain?: boolean };
      const isUncertain =
        errObj.isNetworkUncertain !== false &&
        (errObj.name === "TimeoutError" || errObj.name === "AbortError" || !("code" in errObj));
      const errText = redactMetaError(e instanceof Error ? e.message : "Send failed");
      await db
        .prepare(
          "UPDATE support_messages SET delivery_status = ?, send_started_at = NULL, last_error = ? WHERE id = ?"
        )
        .bind(
          isUncertain ? "uncertain" : "failed",
          isUncertain
            ? `Delivery uncertain (${errText}). Check Meta Business Suite before retrying.`
            : errText,
          m.id
        )
        .run();
    }
  }

  return { sent: sentCount };
}

export function verifyMetaSignature(rawBody: string, signatureHeader: string | null) {
  const secret = (process.env.META_APP_SECRET || "").trim();
  if (!secret) return false;
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected =
    "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Structured social comment event parsed from a Meta webhook payload
 * (Instagram `comments` field or Facebook Page `feed` comment field).
 */
export type ParsedMetaWebhookCommentEvent = {
  platform: "instagram" | "facebook";
  verb: "add" | "edited" | "hide" | "unhide" | "remove";
  externalCommentId: string;
  externalPostId: string;
  parentCommentId: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  text: string;
  commentedAt: string;
  pageOrIgId: string;
  mediaProductType?: string;
};

export type MetaWebhookPayload = {
  object?: string;
  entry?: Array<{
    id?: string;
    time?: number;
    messaging?: Array<{
      sender?: { id?: string };
      recipient?: { id?: string };
      timestamp?: number;
      message?: {
        mid?: string;
        text?: string;
        is_echo?: boolean;
        attachments?: Array<{ type?: string; payload?: { url?: string } }>;
      };
    }>;
    changes?: Array<{
      field?: string;
      value?: Record<string, unknown>;
    }>;
  }>;
};

/**
 * Pure parser for Instagram and Facebook comment webhooks (`entry[].changes[]`).
 * Kept completely separate from DM `messaging` events so comments never mix into DM tickets.
 */
export function parseMetaWebhookComments(
  payload: MetaWebhookPayload
): ParsedMetaWebhookCommentEvent[] {
  const events: ParsedMetaWebhookCommentEvent[] = [];
  const obj = String(payload?.object || "").toLowerCase();
  if (obj !== "instagram" && obj !== "page") return events;

  for (const entry of payload.entry || []) {
    const pageOrIgId = String(entry.id || "");
    for (const change of entry.changes || []) {
      const field = String(change.field || "").toLowerCase();
      const val = (change.value || {}) as Record<string, unknown>;

      // Instagram comment webhook: object === "instagram", field === "comments"
      if (obj === "instagram" && field === "comments") {
        const commentId = String(val.id || "").trim();
        if (!commentId) continue;
        const from = (val.from || {}) as { id?: string; username?: string; name?: string };
        const media = (val.media || {}) as { id?: string; media_product_type?: string };
        const authorUsername = from.username
          ? `@${String(from.username).replace(/^@/, "")}`
          : "";
        const tsNum = Number(val.timestamp || entry.time || 0);
        const commentedAt =
          tsNum > 0
            ? new Date(tsNum < 1e12 ? tsNum * 1000 : tsNum).toISOString()
            : new Date().toISOString();

        events.push({
          platform: "instagram",
          verb: "add",
          externalCommentId: commentId,
          externalPostId: String(media.id || val.media_id || "").trim(),
          parentCommentId: String(val.parent_id || "").trim(),
          authorId: String(from.id || "").trim(),
          authorName: String(from.name || from.username || authorUsername || "Instagram User"),
          authorUsername: authorUsername || String(from.name || ""),
          text: String(val.text || "").trim(),
          commentedAt,
          pageOrIgId,
          mediaProductType: media.media_product_type ? String(media.media_product_type) : undefined,
        });
      }

      // Facebook Page feed comment webhook: object === "page", field === "feed", item === "comment"
      if (obj === "page" && field === "feed" && String(val.item || "").toLowerCase() === "comment") {
        const commentId = String(val.comment_id || val.id || "").trim();
        if (!commentId) continue;
        const verbRaw = String(val.verb || "add").toLowerCase();
        const verb: ParsedMetaWebhookCommentEvent["verb"] =
          verbRaw === "edited"
            ? "edited"
            : verbRaw === "hide"
              ? "hide"
              : verbRaw === "unhide"
                ? "unhide"
                : verbRaw === "remove" || verbRaw === "delete"
                  ? "remove"
                  : "add";
        const from = (val.from || {}) as { id?: string; name?: string };
        const tsNum = Number(val.created_time || entry.time || 0);
        const commentedAt =
          tsNum > 0
            ? new Date(tsNum < 1e12 ? tsNum * 1000 : tsNum).toISOString()
            : new Date().toISOString();
        const postId = String(val.post_id || "").trim();
        const rawParentId = String(val.parent_id || "").trim();
        // On FB webhooks, parent_id equals post_id for top-level comments; only treat as parent comment if different
        const parentCommentId = rawParentId && rawParentId !== postId ? rawParentId : "";

        events.push({
          platform: "facebook",
          verb,
          externalCommentId: commentId,
          externalPostId: postId,
          parentCommentId,
          authorId: String(from.id || "").trim(),
          authorName: String(from.name || "Facebook User"),
          authorUsername: String(from.name || ""),
          text: String(val.message || "").trim(),
          commentedAt,
          pageOrIgId,
        });
      }
    }
  }

  return events;
}

export function isDryRunSocialCommentId(externalCommentId: string): boolean {
  return (
    process.env.SUPPORT_TEST_DRY_RUN === "true" ||
    /^(?:sim_|test_|e2e_|demo_|fixture_)/i.test(String(externalCommentId || "").trim())
  );
}

async function getSocialAccountCredentials(platform: "instagram" | "facebook") {
  const db = await operationsDb();
  const row = await db
    .prepare("SELECT * FROM support_social_accounts WHERE channel = ? AND encrypted_access_token <> ''")
    .bind(platform)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const accessToken = decryptToken(String(row.encrypted_access_token));
  const pageId = String(row.page_id || row.account_id || "");
  const accountId = String(row.account_id || pageId);
  const isIgLogin = platform === "instagram" && pageId === "ig_login";
  return {
    platform,
    accountId,
    pageId,
    accountName: String(row.account_name || platform),
    username: String(row.username || ""),
    accessToken,
    isIgLogin,
    baseUrl: isIgLogin ? IG_GRAPH_BASE : GRAPH_BASE,
  };
}

export async function fetchMetaPostContext(
  platform: "instagram" | "facebook",
  externalPostId: string
): Promise<{
  caption: string;
  mediaType: string;
  mediaUrl: string;
  permalink: string;
  postedAt: string | null;
} | null> {
  if (!externalPostId || isDryRunSocialCommentId(externalPostId)) return null;
  const creds = await getSocialAccountCredentials(platform).catch(() => null);
  if (!creds) return null;

  try {
    if (platform === "instagram") {
      const data = await graphGet<{
        caption?: string;
        media_type?: string;
        media_url?: string;
        thumbnail_url?: string;
        permalink?: string;
        timestamp?: string;
      }>(
        `/${encodeURIComponent(externalPostId)}?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp`,
        creds.accessToken,
        creds.baseUrl,
        15000
      );
      return {
        caption: String(data.caption || "").trim(),
        mediaType: String(data.media_type || ""),
        mediaUrl: String(data.thumbnail_url || data.media_url || ""),
        permalink: String(data.permalink || ""),
        postedAt: data.timestamp ? new Date(data.timestamp).toISOString() : null,
      };
    }

    const data = await graphGet<{
      message?: string;
      story?: string;
      permalink_url?: string;
      full_picture?: string;
      created_time?: string;
      attachments?: { data?: Array<{ media_type?: string; description?: string; title?: string }> };
    }>(
      `/${encodeURIComponent(externalPostId)}?fields=id,message,story,permalink_url,full_picture,created_time,attachments{media_type,title,description}`,
      creds.accessToken,
      GRAPH_BASE,
      15000
    );
    const att = data.attachments?.data?.[0];
    const caption = [data.message, data.story, att?.title, att?.description]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" — ");
    return {
      caption,
      mediaType: String(att?.media_type || "POST").toUpperCase(),
      mediaUrl: String(data.full_picture || ""),
      permalink: String(data.permalink_url || ""),
      postedAt: data.created_time ? new Date(data.created_time).toISOString() : null,
    };
  } catch {
    return null;
  }
}

/**
 * Hides or unhides a public comment on Instagram or Facebook via Meta Graph API.
 */
export async function hideMetaComment(
  platform: "instagram" | "facebook",
  externalCommentId: string,
  hide = true
): Promise<{ ok: boolean; dryRun?: boolean; notFoundOnPlatform?: boolean; error?: string }> {
  if (!externalCommentId) {
    return { ok: false, error: "Missing external comment ID" };
  }
  if (isDryRunSocialCommentId(externalCommentId)) {
    return { ok: true, dryRun: true };
  }

  const creds = await getSocialAccountCredentials(platform);
  if (!creds) {
    return {
      ok: false,
      error: `${platform === "instagram" ? "Instagram" : "Facebook"} account is not connected in Settings.`,
    };
  }

  try {
    const endpoint = `${creds.baseUrl}/${encodeURIComponent(externalCommentId)}`;
    const formBody = new URLSearchParams(
      platform === "instagram"
        ? { hide: hide ? "true" : "false" }
        : { is_hidden: hide ? "true" : "false" }
    );
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Bearer ${creds.accessToken}`,
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { message?: string; code?: number; error_subcode?: number };
    };
    if (!res.ok || data.error || data.success === false) {
      const rawErrMsg =
        data.error?.message ||
        (data.success === false
          ? `Meta refused to ${hide ? "hide" : "unhide"} this ${platform} comment (success: false). Check instagram_manage_comments / pages_manage_engagement permissions.`
          : `Meta comment ${hide ? "hide" : "unhide"} failed (${res.status})`);
      const notFoundOnPlatform =
        (data.error?.code === 100 && data.error?.error_subcode === 33) ||
        /does not exist|cannot be loaded|deleted/i.test(rawErrMsg);
      return {
        ok: false,
        notFoundOnPlatform,
        error: redactMetaError(rawErrMsg),
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: redactMetaError(err instanceof Error ? err.message : "Meta hide request failed"),
    };
  }
}

/**
 * Posts a public reply to an Instagram or Facebook comment via Meta Graph API.
 */
export async function replyToMetaComment(
  platform: "instagram" | "facebook",
  externalCommentId: string,
  message: string
): Promise<{ ok: boolean; replyExternalId?: string; dryRun?: boolean; error?: string }> {
  const cleanMsg = String(message || "").trim();
  if (!externalCommentId || !cleanMsg) {
    return { ok: false, error: "Comment ID and reply text are required" };
  }
  if (isDryRunSocialCommentId(externalCommentId)) {
    return { ok: true, dryRun: true, replyExternalId: `sim_reply_${randomUUID().slice(0, 8)}` };
  }

  const creds = await getSocialAccountCredentials(platform);
  if (!creds) {
    return {
      ok: false,
      error: `${platform === "instagram" ? "Instagram" : "Facebook"} account is not connected in Settings.`,
    };
  }

  try {
    const edge = platform === "instagram" ? "replies" : "comments";
    const endpoint = `${creds.baseUrl}/${encodeURIComponent(externalCommentId)}/${edge}`;
    const formBody = new URLSearchParams({ message: cleanMsg });
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Bearer ${creds.accessToken}`,
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    if (!res.ok || data.error) {
      return {
        ok: false,
        error: redactMetaError(data.error?.message || `Meta comment reply failed (${res.status})`),
      };
    }
    return { ok: true, replyExternalId: String(data.id || "") };
  } catch (err) {
    return {
      ok: false,
      error: redactMetaError(err instanceof Error ? err.message : "Meta reply request failed"),
    };
  }
}

/**
 * Likes a Facebook comment via Graph API (`POST /{comment_id}/likes`).
 * Note: Meta's Instagram Graph API does not currently expose a public comment-like endpoint;
 * on live Instagram comments this returns `{ ok: true, status: "not_supported_by_ig_api" }` cleanly.
 */
export async function likeMetaComment(
  platform: "instagram" | "facebook",
  externalCommentId: string
): Promise<{
  ok: boolean;
  status: "liked" | "not_supported_by_ig_api" | "failed";
  dryRun?: boolean;
  error?: string;
}> {
  if (!externalCommentId) {
    return { ok: false, status: "failed", error: "Missing comment ID" };
  }
  if (isDryRunSocialCommentId(externalCommentId)) {
    return { ok: true, status: "liked", dryRun: true };
  }

  if (platform === "instagram") {
    return {
      ok: true,
      status: "not_supported_by_ig_api",
      error:
        "Meta's Instagram Graph API does not allow liking IG comments programmatically; marked acknowledged in dashboard.",
    };
  }

  const creds = await getSocialAccountCredentials("facebook");
  if (!creds) {
    return {
      ok: false,
      status: "failed",
      error: "Facebook account is not connected in Settings.",
    };
  }

  try {
    const endpoint = `${GRAPH_BASE}/${encodeURIComponent(externalCommentId)}/likes`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.accessToken}` },
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { message?: string };
    };
    if (!res.ok || data.error) {
      return {
        ok: false,
        status: "failed",
        error: redactMetaError(data.error?.message || `Facebook comment like failed (${res.status})`),
      };
    }
    return { ok: true, status: "liked" };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      error: redactMetaError(err instanceof Error ? err.message : "Facebook like request failed"),
    };
  }
}

type GraphIgComment = {
  id: string;
  text?: string;
  username?: string;
  from?: { id?: string; username?: string };
  timestamp?: string;
  hidden?: boolean;
  replies?: {
    data?: Array<{
      id: string;
      text?: string;
      username?: string;
      from?: { id?: string; username?: string };
      timestamp?: string;
      hidden?: boolean;
    }>;
    paging?: { next?: string };
  };
};

type GraphFbComment = {
  id: string;
  message?: string;
  from?: { id?: string; name?: string };
  created_time?: string;
  is_hidden?: boolean;
  user_likes?: boolean;
  comments?: {
    data?: Array<{
      id: string;
      message?: string;
      from?: { id?: string; name?: string };
      created_time?: string;
      is_hidden?: boolean;
      user_likes?: boolean;
    }>;
    paging?: { next?: string };
  };
};

async function collectAllGraphPages<T>(
  initialItems: T[],
  nextUrl: string | undefined,
  accessToken: string,
  maxExtraPages = 20
): Promise<T[]> {
  const all = [...initialItems];
  let cursor = nextUrl;
  for (let p = 0; p < maxExtraPages && cursor; p++) {
    try {
      const page = await graphGetUrl<{ data?: T[]; paging?: { next?: string } }>(
        cursor,
        accessToken,
        25000
      );
      if (page.data?.length) all.push(...page.data);
      cursor = page.paging?.next;
    } catch {
      break;
    }
  }
  return all;
}

/**
 * Syncs ALL-TIME Instagram media comments and Facebook Page post comments across all paginated posts/reels
 * (optionally constrained by `lookbackDays` when > 0; 0 imports all-time comments across all posts)
 * directly into the separated `support_social_posts` and `support_social_comments` tables
 * (never touching `support_tickets`).
 */
export async function syncMetaSocialComments(lookbackDays = 0): Promise<{
  ok: boolean;
  postsSynced: number;
  imported: number;
  updatedExisting: number;
  newCommentIds: string[];
  channels: Record<string, { posts: number; imported: number; updated: number; error: string }>;
}> {
  const db = await operationsDb();
  let accounts = await db
    .prepare("SELECT * FROM support_social_accounts WHERE encrypted_access_token <> ''")
    .all<Record<string, unknown>>();

  if (!accounts.results.length && getConfiguredMetaSystemToken()) {
    await ensureMetaSystemConnection("system").catch(() => null);
    accounts = await db
      .prepare("SELECT * FROM support_social_accounts WHERE encrypted_access_token <> ''")
      .all<Record<string, unknown>>();
  }

  const cutoffMs = lookbackDays > 0 ? Date.now() - lookbackDays * 86400_000 : 0;
  let postsSynced = 0;
  let imported = 0;
  let updatedExisting = 0;
  const newCommentIds: string[] = [];
  const channels: Record<string, { posts: number; imported: number; updated: number; error: string }> = {};

  for (const account of accounts.results) {
    const platform = String(account.channel) as "facebook" | "instagram";
    const pageId = String(account.page_id || account.account_id || "");
    const selfAccountId = String(account.account_id || pageId);
    const selfUsername = String(account.username || "").replace(/^@/, "").trim().toLowerCase();
    const selfAccountName = String(account.account_name || "").replace(/^@/, "").trim().toLowerCase();
    if (!pageId) continue;

    let channelPosts = 0;
    let channelImported = 0;
    let channelUpdated = 0;

    try {
      const accessToken = decryptToken(String(account.encrypted_access_token));
      const isIgLogin = platform === "instagram" && pageId === "ig_login";
      const base = isIgLogin ? IG_GRAPH_BASE : GRAPH_BASE;

      if (platform === "instagram") {
        const mediaOwner = isIgLogin ? "me" : encodeURIComponent(selfAccountId);
        if (!isIgLogin && !selfAccountId) {
          channels[platform] = {
            posts: 0,
            imported: 0,
            updated: 0,
            error: "Instagram Business Account ID is not linked yet.",
          };
          continue;
        }
        type GraphIgMedia = {
          id: string;
          caption?: string;
          media_type?: string;
          media_url?: string;
          thumbnail_url?: string;
          permalink?: string;
          timestamp?: string;
          comments?: { data?: GraphIgComment[]; paging?: { next?: string } };
        };
        const firstMediaPage = await graphGet<{
          data?: GraphIgMedia[];
          paging?: { next?: string };
        }>(
          `/${mediaOwner}/media?limit=50&fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,comments.limit(100){id,text,username,from,timestamp,hidden,replies.limit(50){id,text,username,from,timestamp,hidden}}`,
          accessToken,
          base,
          25000
        );
        const allIgMedia = await collectAllGraphPages<GraphIgMedia>(
          firstMediaPage.data || [],
          firstMediaPage.paging?.next,
          accessToken,
          30
        );

        for (const media of allIgMedia) {
          if (!media.id) continue;
          const postDbId = `ig_post:${media.id}`;
          const postedAt = media.timestamp ? new Date(media.timestamp).toISOString() : null;

          const upsertedPost = await db
            .prepare(
              `INSERT INTO support_social_posts (
                 id, platform, external_post_id, caption, media_type, media_url, permalink, posted_at, updated_at
               ) VALUES (?, 'instagram', ?, ?, ?, ?, ?, ?::timestamptz, NOW())
               ON CONFLICT (platform, external_post_id) DO UPDATE SET
                 caption = COALESCE(NULLIF(EXCLUDED.caption, ''), support_social_posts.caption),
                 media_type = COALESCE(NULLIF(EXCLUDED.media_type, ''), support_social_posts.media_type),
                 media_url = COALESCE(NULLIF(EXCLUDED.media_url, ''), support_social_posts.media_url),
                 permalink = COALESCE(NULLIF(EXCLUDED.permalink, ''), support_social_posts.permalink),
                 posted_at = COALESCE(EXCLUDED.posted_at, support_social_posts.posted_at),
                 updated_at = NOW()
               RETURNING id`
            )
            .bind(
              postDbId,
              media.id,
              String(media.caption || "").trim(),
              String(media.media_type || ""),
              String(media.thumbnail_url || media.media_url || ""),
              String(media.permalink || ""),
              postedAt
            )
            .first<{ id: string }>();
          const resolvedPostDbId = upsertedPost?.id || postDbId;
          channelPosts++;
          postsSynced++;

          const isIgSelf = (item: { username?: string; from?: { id?: string; username?: string } }) => {
            const u = String(item.username || item.from?.username || "").replace(/^@/, "").trim().toLowerCase();
            const aid = String(item.from?.id || "").trim();
            return (
              (Boolean(aid) && (aid === selfAccountId || aid === pageId)) ||
              (Boolean(u) && Boolean(selfUsername) && u === selfUsername) ||
              (Boolean(u) && Boolean(selfAccountName) && u === selfAccountName)
            );
          };

          const allPostComments = await collectAllGraphPages<GraphIgComment>(
            media.comments?.data || [],
            media.comments?.paging?.next,
            accessToken,
            20
          );

          const flatComments: Array<{
            item: GraphIgComment;
            parentId: string;
            pageReply?: { id: string; text: string; timestamp?: string };
          }> = [];
          for (const c of allPostComments) {
            const allReplies = await collectAllGraphPages<
              NonNullable<NonNullable<GraphIgComment["replies"]>["data"]>[number]
            >(c.replies?.data || [], c.replies?.paging?.next, accessToken, 10);
            const selfReplies = allReplies.filter((rep) => isIgSelf(rep));
            const latestSelfRep = selfReplies.length > 0 ? selfReplies[selfReplies.length - 1] : undefined;
            flatComments.push({
              item: c,
              parentId: "",
              ...(latestSelfRep
                ? {
                    pageReply: {
                      id: latestSelfRep.id,
                      text: String(latestSelfRep.text || "").trim(),
                      timestamp: latestSelfRep.timestamp,
                    },
                  }
                : {}),
            });
            for (const rep of allReplies) {
              flatComments.push({ item: rep, parentId: c.id });
            }
          }

          for (const { item: c, parentId, pageReply } of flatComments) {
            if (!c.id) continue;
            const ts = c.timestamp ? Date.parse(c.timestamp) : Date.now();
            if (cutoffMs > 0 && ts && ts < cutoffMs) continue;
            const rawUser = String(c.username || c.from?.username || "").replace(/^@/, "");
            const authorId = String(c.from?.id || "");
            const isFromPage = isIgSelf(c);
            const commentDbId = `ig_cmt:${c.id}`;
            const commentedAt = c.timestamp ? new Date(c.timestamp).toISOString() : new Date().toISOString();

            const existing = await db
              .prepare(
                `SELECT id, is_hidden, moderation_status, reply_status, reply_external_id, reply_text, hidden_by, replied_by
                 FROM support_social_comments
                 WHERE platform='instagram' AND external_comment_id=?`
              )
              .bind(c.id)
              .first<{
                id: string;
                is_hidden: boolean;
                moderation_status: string;
                reply_status: string;
                reply_external_id: string;
                reply_text: string;
                hidden_by: string;
                replied_by: string;
              }>();

            if (!existing) {
              const commentText = String(c.text || "").trim();
              const emojiMeta = extractEmojisFromText(commentText);
              const initialStatus = isFromPage
                ? "ignored"
                : c.hidden
                  ? "hidden_manual"
                  : pageReply
                    ? "replied"
                    : "pending";
              await db
                .prepare(
                  `INSERT INTO support_social_comments (
                     id, platform, external_comment_id, post_id, external_post_id, parent_comment_id,
                     author_id, author_name, author_username, is_from_page, comment_text,
                     has_emojis, emoji_only, emojis_extracted,
                     is_hidden, hidden_at, hidden_by, hidden_reason,
                     reply_text, reply_external_id, replied_at, replied_by, reply_status,
                     moderation_status, commented_at, updated_at
                   ) VALUES (?, 'instagram', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::timestamptz, ?, ?, ?, ?, ?::timestamptz, ?, ?, ?, ?::timestamptz, NOW())
                   ON CONFLICT (platform, external_comment_id) DO NOTHING`
                )
                .bind(
                  commentDbId,
                  c.id,
                  resolvedPostDbId,
                  media.id,
                  parentId,
                  authorId,
                  rawUser ? `@${rawUser}` : "Instagram User",
                  rawUser ? `@${rawUser}` : "",
                  isFromPage,
                  commentText,
                  emojiMeta.hasEmojis,
                  emojiMeta.emojiOnly,
                  JSON.stringify(emojiMeta.emojis),
                  Boolean(c.hidden),
                  c.hidden ? commentedAt : null,
                  c.hidden ? "native_meta" : "",
                  c.hidden ? "Hidden manually on Instagram" : "",
                  pageReply?.text || "",
                  pageReply?.id || "",
                  pageReply?.timestamp ? new Date(pageReply.timestamp).toISOString() : null,
                  pageReply ? "native_meta" : "",
                  pageReply ? "sent" : "none",
                  initialStatus,
                  commentedAt
                )
                .run();
              channelImported++;
              imported++;
              if (!isFromPage && !pageReply && !c.hidden) newCommentIds.push(commentDbId);
            } else if (!isFromPage) {
              // Live state sync for EXISTING Instagram comments:
              // 1) Sync manual replies posted natively on Instagram
              let touched = false;
              const hasNewNativeReply =
                Boolean(pageReply && pageReply.text) &&
                (existing.reply_status !== "sent" ||
                  existing.reply_external_id !== pageReply!.id ||
                  existing.reply_text !== pageReply!.text);
              if (hasNewNativeReply && pageReply) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET reply_text = ?,
                         reply_external_id = ?,
                         replied_at = COALESCE(?::timestamptz, replied_at, NOW()),
                         replied_by = CASE WHEN replied_by IN ('', 'page_existing') THEN 'native_meta' ELSE replied_by END,
                         reply_status = 'sent',
                         ai_reply_draft = '',
                         moderation_status = CASE WHEN is_hidden = TRUE THEN moderation_status ELSE 'replied' END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ?`
                  )
                  .bind(
                    pageReply.text,
                    pageReply.id,
                    pageReply.timestamp ? new Date(pageReply.timestamp).toISOString() : null,
                    existing.id
                  )
                  .run()
                  .catch(() => null);
                touched = true;
              }

              // 2) Sync manual hide / unhide status performed natively on Instagram
              if (c.hidden === true && (!existing.is_hidden || !["auto_hidden", "hidden_manual"].includes(existing.moderation_status))) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET is_hidden = TRUE,
                         hidden_at = COALESCE(hidden_at, NOW()),
                         hidden_by = CASE WHEN hidden_by = '' THEN 'native_meta' ELSE hidden_by END,
                         hidden_reason = CASE WHEN hidden_reason = '' THEN 'Hidden manually on Instagram' ELSE hidden_reason END,
                         moderation_status = CASE WHEN moderation_status = 'auto_hidden' THEN 'auto_hidden' ELSE 'hidden_manual' END,
                         reply_status = CASE WHEN reply_status = 'draft' THEN 'none' ELSE reply_status END,
                         ai_reply_draft = CASE WHEN reply_status = 'draft' THEN '' ELSE ai_reply_draft END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ?`
                  )
                  .bind(existing.id)
                  .run()
                  .catch(() => null);
                touched = true;
              } else if (c.hidden === false && existing.is_hidden) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET is_hidden = FALSE,
                         hidden_at = NULL,
                         hidden_by = '',
                         hidden_reason = '',
                         moderation_status = CASE
                           WHEN reply_status = 'sent' THEN 'replied'
                           WHEN moderation_status IN ('auto_hidden', 'hidden_manual') THEN 'unhidden'
                           ELSE moderation_status
                         END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ? AND is_hidden = TRUE`
                  )
                  .bind(existing.id)
                  .run()
                  .catch(() => null);
                touched = true;
              }

              if (touched) {
                channelUpdated++;
                updatedExisting++;
              }
            }
          }
        }
      } else {
        type GraphFbPost = {
          id: string;
          message?: string;
          story?: string;
          permalink_url?: string;
          full_picture?: string;
          created_time?: string;
          comments?: { data?: GraphFbComment[]; paging?: { next?: string } };
        };
        const firstPostsPage = await graphGet<{
          data?: GraphFbPost[];
          paging?: { next?: string };
        }>(
          `/${encodeURIComponent(pageId)}/posts?limit=50&fields=id,message,story,permalink_url,full_picture,created_time,comments.limit(100){id,message,from,created_time,is_hidden,user_likes,comments.limit(50){id,message,from,created_time,is_hidden,user_likes}}`,
          accessToken,
          GRAPH_BASE,
          25000
        );
        const allFbPosts = await collectAllGraphPages<GraphFbPost>(
          firstPostsPage.data || [],
          firstPostsPage.paging?.next,
          accessToken,
          30
        );

        for (const post of allFbPosts) {
          if (!post.id) continue;
          const postDbId = `fb_post:${post.id}`;
          const postedAt = post.created_time ? new Date(post.created_time).toISOString() : null;
          const caption = [post.message, post.story]
            .map((s) => String(s || "").trim())
            .filter(Boolean)
            .join(" — ");

          const upsertedFbPost = await db
            .prepare(
              `INSERT INTO support_social_posts (
                 id, platform, external_post_id, caption, media_type, media_url, permalink, posted_at, updated_at
               ) VALUES (?, 'facebook', ?, ?, 'POST', ?, ?, ?::timestamptz, NOW())
               ON CONFLICT (platform, external_post_id) DO UPDATE SET
                 caption = COALESCE(NULLIF(EXCLUDED.caption, ''), support_social_posts.caption),
                 media_url = COALESCE(NULLIF(EXCLUDED.media_url, ''), support_social_posts.media_url),
                 permalink = COALESCE(NULLIF(EXCLUDED.permalink, ''), support_social_posts.permalink),
                 posted_at = COALESCE(EXCLUDED.posted_at, support_social_posts.posted_at),
                 updated_at = NOW()
               RETURNING id`
            )
            .bind(
              postDbId,
              post.id,
              caption,
              String(post.full_picture || ""),
              String(post.permalink_url || ""),
              postedAt
            )
            .first<{ id: string }>();
          const resolvedFbPostDbId = upsertedFbPost?.id || postDbId;
          channelPosts++;
          postsSynced++;

          const isFbSelf = (item: { from?: { id?: string; name?: string } }) => {
            const aid = String(item.from?.id || "").trim();
            const nm = String(item.from?.name || "").trim().toLowerCase();
            return (
              (Boolean(aid) && (aid === pageId || aid === selfAccountId)) ||
              (Boolean(nm) && Boolean(selfAccountName) && nm === selfAccountName)
            );
          };

          const allPostComments = await collectAllGraphPages<GraphFbComment>(
            post.comments?.data || [],
            post.comments?.paging?.next,
            accessToken,
            20
          );

          const flatComments: Array<{
            item: GraphFbComment;
            parentId: string;
            pageReply?: { id: string; text: string; createdTime?: string };
          }> = [];
          for (const c of allPostComments) {
            const allReplies = await collectAllGraphPages<
              NonNullable<NonNullable<GraphFbComment["comments"]>["data"]>[number]
            >(c.comments?.data || [], c.comments?.paging?.next, accessToken, 10);
            const selfReplies = allReplies.filter((rep) => isFbSelf(rep));
            const latestSelfRep = selfReplies.length > 0 ? selfReplies[selfReplies.length - 1] : undefined;
            flatComments.push({
              item: c,
              parentId: "",
              ...(latestSelfRep
                ? {
                    pageReply: {
                      id: latestSelfRep.id,
                      text: String(latestSelfRep.message || "").trim(),
                      createdTime: latestSelfRep.created_time,
                    },
                  }
                : {}),
            });
            for (const rep of allReplies) {
              flatComments.push({ item: rep, parentId: c.id });
            }
          }

          for (const { item: c, parentId, pageReply } of flatComments) {
            if (!c.id) continue;
            const ts = c.created_time ? Date.parse(c.created_time) : Date.now();
            if (cutoffMs > 0 && ts && ts < cutoffMs) continue;
            const authorId = String(c.from?.id || "");
            const authorName = String(c.from?.name || "Facebook User");
            const isFromPage = isFbSelf(c);
            const commentDbId = `fb_cmt:${c.id}`;
            const commentedAt = c.created_time
              ? new Date(c.created_time).toISOString()
              : new Date().toISOString();

            const existing = await db
              .prepare(
                `SELECT id, is_hidden, is_liked, moderation_status, reply_status, reply_external_id, reply_text, hidden_by, replied_by
                 FROM support_social_comments
                 WHERE platform='facebook' AND external_comment_id=?`
              )
              .bind(c.id)
              .first<{
                id: string;
                is_hidden: boolean;
                is_liked: boolean;
                moderation_status: string;
                reply_status: string;
                reply_external_id: string;
                reply_text: string;
                hidden_by: string;
                replied_by: string;
              }>();

            if (!existing) {
              const commentText = String(c.message || "").trim();
              const emojiMeta = extractEmojisFromText(commentText);
              const initialStatus = isFromPage
                ? "ignored"
                : c.is_hidden
                  ? "hidden_manual"
                  : pageReply
                    ? "replied"
                    : "pending";
              await db
                .prepare(
                  `INSERT INTO support_social_comments (
                     id, platform, external_comment_id, post_id, external_post_id, parent_comment_id,
                     author_id, author_name, author_username, is_from_page, comment_text,
                     has_emojis, emoji_only, emojis_extracted,
                     is_hidden, hidden_at, hidden_by, hidden_reason,
                     is_liked, like_status,
                     reply_text, reply_external_id, replied_at, replied_by, reply_status,
                     moderation_status, commented_at, updated_at
                   ) VALUES (?, 'facebook', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::timestamptz, ?, ?, ?, ?, ?, ?, ?::timestamptz, ?, ?, ?, ?::timestamptz, NOW())
                   ON CONFLICT (platform, external_comment_id) DO NOTHING`
                )
                .bind(
                  commentDbId,
                  c.id,
                  resolvedFbPostDbId,
                  post.id,
                  parentId,
                  authorId,
                  authorName,
                  authorName,
                  isFromPage,
                  commentText,
                  emojiMeta.hasEmojis,
                  emojiMeta.emojiOnly,
                  JSON.stringify(emojiMeta.emojis),
                  Boolean(c.is_hidden),
                  c.is_hidden ? commentedAt : null,
                  c.is_hidden ? "native_meta" : "",
                  c.is_hidden ? "Hidden manually on Facebook" : "",
                  Boolean(c.user_likes),
                  c.user_likes ? "liked" : "none",
                  pageReply?.text || "",
                  pageReply?.id || "",
                  pageReply?.createdTime ? new Date(pageReply.createdTime).toISOString() : null,
                  pageReply ? "native_meta" : "",
                  pageReply ? "sent" : "none",
                  initialStatus,
                  commentedAt
                )
                .run();
              channelImported++;
              imported++;
              if (!isFromPage && !pageReply && !c.is_hidden) newCommentIds.push(commentDbId);
            } else if (!isFromPage) {
              let touched = false;
              // 1) Sync manual replies posted natively on Facebook
              const hasNewNativeReply =
                Boolean(pageReply && pageReply.text) &&
                (existing.reply_status !== "sent" ||
                  existing.reply_external_id !== pageReply!.id ||
                  existing.reply_text !== pageReply!.text);
              if (hasNewNativeReply && pageReply) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET reply_text = ?,
                         reply_external_id = ?,
                         replied_at = COALESCE(?::timestamptz, replied_at, NOW()),
                         replied_by = CASE WHEN replied_by IN ('', 'page_existing') THEN 'native_meta' ELSE replied_by END,
                         reply_status = 'sent',
                         ai_reply_draft = '',
                         moderation_status = CASE WHEN is_hidden = TRUE THEN moderation_status ELSE 'replied' END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ?`
                  )
                  .bind(
                    pageReply.text,
                    pageReply.id,
                    pageReply.createdTime ? new Date(pageReply.createdTime).toISOString() : null,
                    existing.id
                  )
                  .run()
                  .catch(() => null);
                touched = true;
              }

              // 2) Sync manual Facebook page likes
              if (c.user_likes === true && !existing.is_liked) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET is_liked = TRUE,
                         like_status = 'liked',
                         liked_at = COALESCE(liked_at, NOW()),
                         updated_at = NOW()
                     WHERE id = ?`
                  )
                  .bind(existing.id)
                  .run()
                  .catch(() => null);
                touched = true;
              }

              // 3) Sync manual hide / unhide status performed natively on Facebook
              if (c.is_hidden === true && (!existing.is_hidden || !["auto_hidden", "hidden_manual"].includes(existing.moderation_status))) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET is_hidden = TRUE,
                         hidden_at = COALESCE(hidden_at, NOW()),
                         hidden_by = CASE WHEN hidden_by = '' THEN 'native_meta' ELSE hidden_by END,
                         hidden_reason = CASE WHEN hidden_reason = '' THEN 'Hidden manually on Facebook' ELSE hidden_reason END,
                         moderation_status = CASE WHEN moderation_status = 'auto_hidden' THEN 'auto_hidden' ELSE 'hidden_manual' END,
                         reply_status = CASE WHEN reply_status = 'draft' THEN 'none' ELSE reply_status END,
                         ai_reply_draft = CASE WHEN reply_status = 'draft' THEN '' ELSE ai_reply_draft END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ?`
                  )
                  .bind(existing.id)
                  .run()
                  .catch(() => null);
                touched = true;
              } else if (c.is_hidden === false && existing.is_hidden) {
                await db
                  .prepare(
                    `UPDATE support_social_comments
                     SET is_hidden = FALSE,
                         hidden_at = NULL,
                         hidden_by = '',
                         hidden_reason = '',
                         moderation_status = CASE
                           WHEN reply_status = 'sent' THEN 'replied'
                           WHEN moderation_status IN ('auto_hidden', 'hidden_manual') THEN 'unhidden'
                           ELSE moderation_status
                         END,
                         last_error = '',
                         updated_at = NOW()
                     WHERE id = ? AND is_hidden = TRUE`
                  )
                  .bind(existing.id)
                  .run()
                  .catch(() => null);
                touched = true;
              }

              if (touched) {
                channelUpdated++;
                updatedExisting++;
              }
            }
          }
        }
      }

      channels[platform] = {
        posts: channelPosts,
        imported: channelImported,
        updated: channelUpdated,
        error: "",
      };
    } catch (e) {
      channels[platform] = {
        posts: channelPosts,
        imported: channelImported,
        updated: channelUpdated,
        error: redactMetaError(e instanceof Error ? e.message : "Comment sync failed"),
      };
    }
  }

  return { ok: true, postsSynced, imported, updatedExisting, newCommentIds, channels };
}

/**
 * Ingests real-time webhook events from Meta Messenger & Instagram Direct DMs
 * AND separately routes Instagram/Facebook post comments into `support_social_comments`.
 */
export async function ingestMetaWebhook(payload: MetaWebhookPayload) {
  const channel: "instagram" | "facebook" | null =
    payload.object === "instagram"
      ? "instagram"
      : payload.object === "page"
        ? "facebook"
        : null;
  if (!channel) {
    return {
      processed: 0,
      ticketIds: [] as string[],
      commentsProcessed: 0,
      commentIds: [] as string[],
    };
  }

  const db = await operationsDb();
  await ensureDefaultMailboxRow();
  let processed = 0;
  const ticketIds: string[] = [];
  let commentsProcessed = 0;
  const commentIds: string[] = [];

  const socialRow = await db
    .prepare("SELECT account_id, page_id, username, encrypted_access_token FROM support_social_accounts WHERE channel = ?")
    .bind(channel)
    .first<{ account_id?: string; page_id?: string; username?: string; encrypted_access_token?: string }>();
  const channelToken = socialRow?.encrypted_access_token
    ? (() => {
        try {
          return decryptToken(String(socialRow.encrypted_access_token));
        } catch {
          return "";
        }
      })()
    : "";

  // 1. Route Instagram/Facebook Comments into the dedicated social comments tables (NEVER into support_tickets)
  const parsedCommentEvents = parseMetaWebhookComments(payload);
  const selfAccountId = String(socialRow?.account_id || "");
  const selfPageId = String(socialRow?.page_id || "");
  const selfUsername = String(socialRow?.username || "").replace(/^@/, "").toLowerCase();

  for (const ev of parsedCommentEvents) {
    const commentDbId = `${ev.platform === "instagram" ? "ig_cmt" : "fb_cmt"}:${ev.externalCommentId}`;
    const postDbId = ev.externalPostId
      ? `${ev.platform === "instagram" ? "ig_post" : "fb_post"}:${ev.externalPostId}`
      : null;

    if (ev.verb === "hide" || ev.verb === "unhide") {
      await db
        .prepare(
          `UPDATE support_social_comments
           SET is_hidden = ?,
               moderation_status = CASE WHEN ? THEN 'hidden_manual' ELSE 'unhidden' END,
               updated_at = NOW()
           WHERE platform = ? AND external_comment_id = ?`
        )
        .bind(ev.verb === "hide", ev.verb === "hide", ev.platform, ev.externalCommentId)
        .run()
        .catch(() => null);
      commentsProcessed++;
      continue;
    }

    if (ev.verb === "remove") {
      await db
        .prepare(
          `UPDATE support_social_comments
           SET is_hidden = TRUE,
               moderation_status = 'ignored',
               hidden_reason = 'Removed on platform',
               updated_at = NOW()
           WHERE platform = ? AND external_comment_id = ?`
        )
        .bind(ev.platform, ev.externalCommentId)
        .run()
        .catch(() => null);
      commentsProcessed++;
      continue;
    }

    if (postDbId && ev.externalPostId) {
      const existingPost = await db
        .prepare("SELECT id, caption FROM support_social_posts WHERE id = ?")
        .bind(postDbId)
        .first<{ id: string; caption: string }>();

      if (!existingPost || !existingPost.caption) {
        const fetched = await fetchMetaPostContext(ev.platform, ev.externalPostId).catch(() => null);
        await db
          .prepare(
            `INSERT INTO support_social_posts (
               id, platform, external_post_id, caption, media_type, media_url, permalink, posted_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?::timestamptz, NOW())
             ON CONFLICT (platform, external_post_id) DO UPDATE SET
               caption = COALESCE(NULLIF(EXCLUDED.caption, ''), support_social_posts.caption),
               media_type = COALESCE(NULLIF(EXCLUDED.media_type, ''), support_social_posts.media_type),
               media_url = COALESCE(NULLIF(EXCLUDED.media_url, ''), support_social_posts.media_url),
               permalink = COALESCE(NULLIF(EXCLUDED.permalink, ''), support_social_posts.permalink),
               posted_at = COALESCE(EXCLUDED.posted_at, support_social_posts.posted_at),
               updated_at = NOW()`
          )
          .bind(
            postDbId,
            ev.platform,
            ev.externalPostId,
            fetched?.caption || "",
            fetched?.mediaType || ev.mediaProductType || "",
            fetched?.mediaUrl || "",
            fetched?.permalink || "",
            fetched?.postedAt || null
          )
          .run();
      }
    }

    const cleanAuthorUser = ev.authorUsername.replace(/^@/, "").toLowerCase();
    const isFromPage =
      (Boolean(ev.authorId) &&
        (ev.authorId === ev.pageOrIgId || ev.authorId === selfAccountId || ev.authorId === selfPageId)) ||
      (Boolean(cleanAuthorUser) && Boolean(selfUsername) && cleanAuthorUser === selfUsername);

    const existingComment = await db
      .prepare("SELECT id, moderation_status FROM support_social_comments WHERE platform = ? AND external_comment_id = ?")
      .bind(ev.platform, ev.externalCommentId)
      .first<{ id: string; moderation_status: string }>();

    const emojiMeta = extractEmojisFromText(ev.text);

    await db
      .prepare(
        `INSERT INTO support_social_comments (
           id, platform, external_comment_id, post_id, external_post_id, parent_comment_id,
           author_id, author_name, author_username, is_from_page, comment_text,
           has_emojis, emoji_only, emojis_extracted,
           moderation_status, commented_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::timestamptz, NOW())
         ON CONFLICT (platform, external_comment_id) DO UPDATE SET
           comment_text = EXCLUDED.comment_text,
           has_emojis = EXCLUDED.has_emojis,
           emoji_only = EXCLUDED.emoji_only,
           emojis_extracted = EXCLUDED.emojis_extracted,
           moderation_status = CASE WHEN ? = 'edited' AND NOT support_social_comments.is_from_page THEN 'pending' ELSE support_social_comments.moderation_status END,
           updated_at = NOW()`
      )
      .bind(
        commentDbId,
        ev.platform,
        ev.externalCommentId,
        postDbId,
        ev.externalPostId,
        ev.parentCommentId,
        ev.authorId,
        ev.authorName,
        ev.authorUsername,
        isFromPage,
        ev.text,
        emojiMeta.hasEmojis,
        emojiMeta.emojiOnly,
        JSON.stringify(emojiMeta.emojis),
        isFromPage ? "ignored" : "pending",
        ev.commentedAt,
        ev.verb
      )
      .run();

    commentsProcessed++;
    const shouldAnalyze =
      !isFromPage &&
      (!existingComment || ev.verb === "edited" || existingComment.moderation_status === "pending");
    if (shouldAnalyze) {
      commentIds.push(commentDbId);
    }
  }

  for (const entry of payload.entry || []) {
    const pageOrIgId = String(entry.id || "");
    for (const ev of entry.messaging || []) {
      const msg = ev.message;
      if (!msg?.mid || msg.is_echo) continue;
      const senderId = String(ev.sender?.id || "");
      if (!senderId || senderId === pageOrIgId) continue;

      const webhookAttachments = (msg.attachments || [])
        .map((a, idx) => {
          const url = a.payload?.url || "";
          const kind = String(a.type || "").toLowerCase();
          const mimeType =
            kind === "image"
              ? "image/jpeg"
              : kind === "video"
                ? "video/mp4"
                : kind === "audio"
                  ? "audio/mpeg"
                  : "";
          const name =
            kind === "image"
              ? `image-${idx + 1}.jpg`
              : kind === "video"
                ? `video-${idx + 1}.mp4`
                : kind === "audio"
                  ? `audio-${idx + 1}.mp3`
                  : `attachment-${idx + 1}`;
          return {
            attachmentId: `${String(msg.mid)}-${idx}`,
            name,
            mimeType,
            ...(url ? { url } : {}),
          };
        })
        .filter((a) => Boolean(a.url));

      const text =
        msg.text?.trim() ||
        (webhookAttachments.length
          ? ""
          : "(Media message)");

      let customerName = `${channel === "instagram" ? "@ig_" : "fb_"}${senderId.slice(-6)}`;
      let customerHandle = customerName;
      if (channelToken) {
        try {
          const profile = await graphGet<{
            name?: string;
            username?: string;
            first_name?: string;
            last_name?: string;
          }>(
            channel === "instagram"
              ? `/${encodeURIComponent(senderId)}?fields=name,username`
              : `/${encodeURIComponent(senderId)}?fields=first_name,last_name,name`,
            channelToken
          );
          const resolvedName =
            profile.name ||
            [profile.first_name, profile.last_name].filter(Boolean).join(" ").trim();
          const resolvedUser = profile.username
            ? `@${profile.username.replace(/^@/, "")}`
            : "";
          if (resolvedName) customerName = resolvedName;
          if (resolvedUser) customerHandle = resolvedUser;
          else if (resolvedName) customerHandle = resolvedName;
        } catch {
          // Keep fallback label if profile lookup isn't permitted
        }
      }

      const mid = String(msg.mid);
      const createdAt = ev.timestamp ? new Date(ev.timestamp).toISOString() : new Date().toISOString();
      const threadKey = `${channel === "instagram" ? "ig_dm" : "fb_dm"}:${senderId}`;
      const msgKey = `${channel}:${mid}`;
      const cleanSubject =
        (!isMetaSystemNotice(text) ? text.replace(/\s+/g, " ").trim().slice(0, 72) : "") ||
        `${channel === "instagram" ? "Instagram DM" : "Facebook Message"} from ${customerName}`;

      await db.transaction(async (sql) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${threadKey}))`;
        const [dup] = await sql`
          SELECT id FROM support_messages WHERE gmail_message_id = ${msgKey}
        `;
        if (dup) return;

        const [existing] = await sql`
          SELECT id FROM support_tickets
          WHERE (mailbox = ${mailbox()} AND gmail_thread_id = ${threadKey})
             OR (channel = ${channel} AND external_user_id = ${senderId} AND status <> 'resolved')
          ORDER BY updated_at DESC
          LIMIT 1
          FOR UPDATE
        `;

        const ticketId = existing ? String(existing.id) : randomUUID();

        if (!existing) {
          const slaDue = computeSlaDueAt(createdAt, "normal");
          await sql`
            INSERT INTO support_tickets (
              id, mailbox, gmail_thread_id, subject, customer_email, customer_name,
              channel, external_user_id, external_username, status, updated_at, last_inbound_at, sla_due_at
            ) VALUES (
              ${ticketId}, ${mailbox()}, ${threadKey}, ${cleanSubject},
              ${customerHandle}, ${customerName}, ${channel}, ${senderId}, ${customerHandle},
              'open', NOW(), ${createdAt}::timestamptz, ${slaDue}::timestamptz
            )
          `;
        } else {
          await sql`
            UPDATE support_tickets
            SET status = CASE WHEN status IN ('waiting', 'resolved') THEN 'open' ELSE status END,
                resolved_at = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_at END,
                customer_name = ${customerName},
                customer_email = ${customerHandle},
                external_username = ${customerHandle},
                last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${createdAt}::timestamptz), ${createdAt}::timestamptz),
                updated_at = GREATEST(updated_at, ${createdAt}::timestamptz),
                version = version + 1
            WHERE id = ${ticketId}
          `;
        }

        await sql`
          INSERT INTO support_messages (
            id, ticket_id, gmail_message_id, message_id, direction, sender, recipients,
            body, attachments, delivery_status, created_at
          ) VALUES (
            ${randomUUID()}, ${ticketId}, ${msgKey}, ${mid}, 'inbound',
            ${customerName}, ${channel}, ${text}, ${sql.json(webhookAttachments)}, 'received',
            ${createdAt}
          )
        `;

        await assignWaitingTickets(sql);
        ticketIds.push(ticketId);
        processed++;
      });
    }
  }

  return { processed, ticketIds, commentsProcessed, commentIds };
}
