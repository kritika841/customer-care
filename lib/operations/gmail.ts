import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createPublicKey,
  verify,
} from "node:crypto";
import { operationsDb } from "./schema";
import { assignWaitingTickets, mailbox, supportEvent, refreshAgents } from "./support";
import { checkAiLiveOutboundGate } from "./ai-gate";
import { computeSlaDueAt } from "./sla";
import { HttpError } from "../http";
import { randomUUID } from "node:crypto";
import { decodeHtmlEntities, normalizeEmailForStorage } from "../email-body";
import { getRestrictedEmailDomains, matchesRestrictedDomain } from "./email-domains";
function key() {
  const k = Buffer.from(process.env.SUPPORT_TOKEN_KEY || "", "base64");
  if (k.length !== 32)
    throw new HttpError(503, "Mailbox encryption key is not configured");
  return k;
}
export function encrypt(value: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  return Buffer.concat([
    iv,
    c.update(value),
    c.final(),
    c.getAuthTag(),
  ]).toString("base64");
}
export function decrypt(value: string) {
  const b = Buffer.from(value, "base64"),
    c = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  c.setAuthTag(b.subarray(-16));
  return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString();
}
export async function tokenRequest(params: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      ...params,
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
    }),
    signal: AbortSignal.timeout(20000),
  });
  const d = await r.json();
  if (!r.ok)
    throw new HttpError(
      503,
      "Google authorization failed. Reconnect the mailbox.",
    );
  return d as { access_token: string; refresh_token?: string };
}
async function bearer() {
  const db = await operationsDb();
  const row = await db
    .prepare(
      "SELECT encrypted_refresh_token FROM support_mailboxes WHERE email=?",
    )
    .bind(mailbox())
    .first<{ encrypted_refresh_token: string }>();
  if (!row?.encrypted_refresh_token)
    throw new HttpError(409, "Connect the Gmail mailbox first");
  return (
    await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: decrypt(row.encrypted_refresh_token),
    })
  ).access_token;
}
export class GmailError extends Error {
  constructor(public status: number) {
    super(`Google mailbox request failed (${status})`);
  }
}
export async function gmail(path: string, token: string, body?: unknown) {
  const r = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/" + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    },
  );
  if (!r.ok) throw new GmailError(r.status);
  if (r.status === 204) return {};
  return r.json();
}
export async function renewWatch(token?: string) {
  if (!process.env.GMAIL_PUBSUB_TOPIC) return;
  const t = token || (await bearer());
  const d = await gmail("watch", t, {
    topicName: process.env.GMAIL_PUBSUB_TOPIC,
  });
  const db = await operationsDb();
  await db
    .prepare("UPDATE support_mailboxes SET watch_expiration=? WHERE email=?")
    .bind(Number(d.expiration), mailbox())
    .run();
}
type Part = {
  mimeType?: string;
  filename?: string;
  partId?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: Part[];
  headers?: Array<{ name: string; value: string }>;
};
function partHeader(part: Part, name: string): string {
  const lower = name.toLowerCase();
  return (
    part.headers?.find((h) => h.name.toLowerCase() === lower)?.value || ""
  ).trim();
}

function isFileAttachmentPart(part: Part): boolean {
  const disposition = partHeader(part, "content-disposition").toLowerCase();
  if (disposition.startsWith("attachment")) return true;
  if (part.filename && part.body?.attachmentId) return true;
  return false;
}

function htmlToReadableText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<head[\s\S]*?<\/head>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<hr\b[^>]*>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|table|section|article|header|footer)>/gi, "\n")
      .replace(/<(?:p|div|blockquote|tr|h[1-6]|li)\b[^>]*>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00a0\u202f\u2007]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractMimeText(part: Part, plainOnly: boolean): string {
  if (!part || isFileAttachmentPart(part)) return "";
  const mime = (part.mimeType || "").toLowerCase();

  if (mime === "text/plain" && part.body?.data) {
    return Buffer.from(part.body.data, "base64url").toString("utf8");
  }
  if (!plainOnly && mime === "text/html" && part.body?.data) {
    return htmlToReadableText(
      Buffer.from(part.body.data, "base64url").toString("utf8"),
    );
  }
  if (!part.parts?.length) return "";

  // RFC 2046 multipart/alternative: pick ONLY text/plain when present; never concatenate plain + html.
  if (mime === "multipart/alternative") {
    for (const child of part.parts) {
      const plain = extractMimeText(child, true);
      if (plain.trim()) return plain;
    }
    if (plainOnly) return "";
    for (const child of part.parts) {
      const alt = extractMimeText(child, false);
      if (alt.trim()) return alt;
    }
    return "";
  }

  // multipart/mixed, multipart/related, multipart/signed, etc.: collect non-empty child bodies
  const chunks: string[] = [];
  for (const child of part.parts) {
    const childMime = (child.mimeType || "").toLowerCase();
    // Do not merge attached RFC822 message files inline into the top-level reply
    if (childMime === "message/rfc822") continue;
    const text = extractMimeText(child, plainOnly);
    if (text.trim()) chunks.push(text);
  }
  return chunks.join("\n\n");
}

export function messageText(part: Part): string {
  const plainPreferred = extractMimeText(part, true);
  if (plainPreferred.trim()) return plainPreferred;
  return extractMimeText(part, false);
}

export type ExtractedGmailAttachment = {
  name: string;
  attachmentId: string;
  size: number;
  mimeType: string;
  inline?: boolean;
};

const GENERIC_INLINE_IMAGE_RE = /^(?:image\d+|outlook-[^.\s]+)\.(?:png|jpe?g|gif|webp|bmp)$/i;

function isInlinePart(part: Part, name: string): boolean {
  const disposition = partHeader(part, "content-disposition").toLowerCase();
  if (disposition.startsWith("attachment")) return false;
  if (disposition.startsWith("inline")) return true;
  if (partHeader(part, "content-id")) return true;
  return GENERIC_INLINE_IMAGE_RE.test(name.trim());
}

function collectAttachmentsRaw(part: Part): ExtractedGmailAttachment[] {
  return [
    ...(part.filename && part.body?.attachmentId
      ? [
          {
            name: part.filename,
            attachmentId: part.body.attachmentId,
            size: part.body.size || 0,
            mimeType: part.mimeType || "",
            inline: isInlinePart(part, part.filename),
          },
        ]
      : []),
    ...(part.parts || []).flatMap(collectAttachmentsRaw),
  ];
}

export function extractMessageAttachments(part: Part): ExtractedGmailAttachment[] {
  const raw = collectAttachmentsRaw(part);
  const seenIds = new Set<string>();
  const seenNameSizes = new Set<string>();
  const deduped: ExtractedGmailAttachment[] = [];
  for (const att of raw) {
    if (seenIds.has(att.attachmentId)) continue;
    const nameSizeKey =
      att.size > 0 ? `${att.name.trim().toLowerCase()}:${att.size}` : "";
    if (nameSizeKey && seenNameSizes.has(nameSizeKey)) continue;
    seenIds.add(att.attachmentId);
    if (nameSizeKey) seenNameSizes.add(nameSizeKey);
    deduped.push(att);
  }
  return deduped;
}

function attachments(
  part: Part,
  seenThreadInlineKeys?: Set<string>,
): Array<{ name: string; attachmentId: string; size: number; mimeType: string }> {
  const deduped = extractMessageAttachments(part);
  const kept: Array<{ name: string; attachmentId: string; size: number; mimeType: string }> = [];
  for (const att of deduped) {
    const key =
      att.size > 0 ? `${att.name.trim().toLowerCase()}:${att.size}` : "";
    if (att.inline && key && seenThreadInlineKeys?.has(key)) {
      continue;
    }
    if (key && seenThreadInlineKeys) {
      seenThreadInlineKeys.add(key);
    }
    kept.push({
      name: att.name,
      attachmentId: att.attachmentId,
      size: att.size,
      mimeType: att.mimeType,
    });
  }
  return kept;
}
export function emailAddress(s: string) {
  return (
    s.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ||
    s.match(/[^\s<>]+@[^\s<>]+/)?.[0] ||
    ""
  ).toLowerCase();
}

const AUTOMATED_SENDER_RE =
  /^(no-?reply|noreply|.*-noreply|mailer-daemon|postmaster|notifications?|alerts?|marketing|newsletter|updates?|welcome|billing|team|groupupdates|pageupdates|reminders?|advertise-[^@]+|forward|support@uvdesk|.*-notification|calendar-notification|drive-shares-dm-noreply|maccount|clarity|attendance|hrms|payroll)@/i;

const AUTOMATED_DOMAIN_RE =
  /@(splash\.metamail\.com|global\.metamail\.com|t\.shopifyemail\.com|email\.shopify\.com|gokwikmail\.com|facebookmail\.com|business-updates\.facebook\.com|vercel\.com|github\.com|supabase\.com|email\.neon\.tech|razorpay\.com|engage\.canva\.com|learn\.deepgram\.com|m\.ngrok\.com|messages\.mongodb\.com|updates\.resend\.com|notifications\.resend\.com|em1\.cloudflare\.com|news\.fly\.io|uvdesk\.com|satmi\.uvdesk\.com|notify\.abhibus\.com|calendar\.google\.com|microsoft\.com|clarity\.ms|keka\.com|greythr\.com|darwinbox\.io|zohopeople\.com)$/i;

const AUTOMATED_SUBJECT_RE =
  /^(?:satmi task manager.*verification test|reminder (?:scheduled|due):\s*test|test domain verification|(?:updated\s+)?invitation:\s*.+@\s*(?:mon|tue|wed|thu|fri|sat|sun|\d)|(?:canceled|cancelled)\s+event:\s*|accepted:\s*.+@\s*(?:mon|tue|wed|thu|fri|sat|sun|\d)|declined:\s*.+@\s*(?:mon|tue|wed|thu|fri|sat|sun|\d)|finish setting up your clarity project|microsoft clarity\b|export of your orders\b|settings have been changed for\s+\S+\.myshopify\.com|request for store access from\b|collaborator request\b|(?:re:\s*)?request to create copy mid\b)/i;

const ATTENDANCE_OR_ANALYTICS_NOISE_RE =
  /\b(?:attendance\s+(?:reminder|alert|check-?in|check-?out|regularization|log|summary)|check-?in\s*(?:\/|&|and|or)\s*check-?out\s+reminder|don't\s+forget\s+to\s+(?:check|clock|punch)\s*(?:in|out)|missed\s+(?:check-?in|check-?out|punch)|clock-?in\s+reminder|clock-?out\s+reminder|punch-?in\s+reminder|punch-?out\s+reminder|clarity\s+project:\s*satmi|google\s+analytics\s+(?:alert|report|weekly)|google\s+search\s+console)\b/i;

export function isAutomatedSupportNoise(
  headers: Map<string, string>,
  fromEmail: string,
  subject: string,
  labelIds?: string[],
  restrictedDomains?: string[],
): boolean {
  if (
    labelIds?.some((l) =>
      ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"].includes(l),
    )
  ) {
    return true;
  }

  const autoSubmitted = (headers.get("auto-submitted") || "").trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;

  const precedence = (headers.get("precedence") || "").trim().toLowerCase();
  if (["bulk", "list", "junk"].includes(precedence)) return true;

  if (headers.has("list-unsubscribe") || headers.has("list-id")) return true;

  const contentType = (headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/calendar") || headers.has("x-google-calendar-event-id")) {
    return true;
  }

  const cleanFrom = String(fromEmail || "").trim().toLowerCase();
  const cleanSubject = String(subject || "").trim();

  if (restrictedDomains?.length && matchesRestrictedDomain(cleanFrom, restrictedDomains)) {
    return true;
  }

  if (AUTOMATED_SENDER_RE.test(cleanFrom) || AUTOMATED_DOMAIN_RE.test(cleanFrom)) {
    return true;
  }

  if (
    AUTOMATED_SUBJECT_RE.test(cleanSubject) ||
    ATTENDANCE_OR_ANALYTICS_NOISE_RE.test(cleanSubject)
  ) {
    return true;
  }

  // Shopify mailer@shopify.com without an external customer Reply-To is a system notification
  // (whereas Shopify Contact Us form submissions include a customer Reply-To header).
  if (cleanFrom === "mailer@shopify.com" || cleanFrom.endsWith("@shopify.com")) {
    const rawReplyTo = emailAddress(headers.get("reply-to") || "");
    const hasExternalCustomerReplyTo =
      Boolean(rawReplyTo) &&
      rawReplyTo !== cleanFrom &&
      !rawReplyTo.endsWith("@shopify.com") &&
      !AUTOMATED_SENDER_RE.test(rawReplyTo) &&
      !AUTOMATED_DOMAIN_RE.test(rawReplyTo) &&
      !(restrictedDomains?.length && matchesRestrictedDomain(rawReplyTo, restrictedDomains));
    if (!hasExternalCustomerReplyTo) {
      return true;
    }
  }

  return false;
}

const TRUSTED_CONTACT_RELAY_SENDERS = new Set([
  "mailer@shopify.com",
  "notifications@shopify.com",
  "noreply@satmi.in",
  "no-reply@satmi.in",
  "contact@satmi.in",
  "store@satmi.in",
]);

export function extractReplyToEmail(
  headers: Map<string, string>,
  fromEmail: string,
  subject = "",
): string {
  const cleanFrom = String(fromEmail || "").trim().toLowerCase();
  // Only honor Reply-To as the customer's address when From is a trusted store contact-form relay.
  // Arbitrary external senders must NOT be able to impersonate a customer via Reply-To.
  if (!TRUSTED_CONTACT_RELAY_SENDERS.has(cleanFrom)) {
    return "";
  }
  const rawReplyTo = headers.get("reply-to") || "";
  const replyTo = emailAddress(rawReplyTo);
  if (
    replyTo &&
    replyTo !== cleanFrom &&
    replyTo !== mailbox().toLowerCase() &&
    !isAutomatedSupportNoise(new Map(), replyTo, subject)
  ) {
    return replyTo;
  }
  return "";
}

export function isInboundEmailAuthVerified(headers: Map<string, string>): boolean {
  const authResults = (headers.get("authentication-results") || "").toLowerCase();
  // Fail closed when Authentication-Results header is absent
  if (!authResults) return false;
  if (/\b(?:dkim|spf|dmarc)=(?:fail|softfail|permerror|temperror)\b/.test(authResults)) {
    return false;
  }
  if (/\b(?:dkim|spf|dmarc)=pass\b/.test(authResults)) {
    return true;
  }
  return false;
}

export const DEFAULT_GMAIL_IMPORT_DAYS = 180;

export function computeGmailImportSince(
  days = DEFAULT_GMAIL_IMPORT_DAYS,
  nowMs = Date.now(),
): string {
  const safeDays = Number.isFinite(days)
    ? Math.max(1, Math.min(730, Math.floor(days)))
    : DEFAULT_GMAIL_IMPORT_DAYS;
  return new Date(nowMs - safeDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "/");
}

export function splitEmailAddressList(raw: string): string[] {
  const input = String(raw || "").trim();
  if (!input) return [];
  const entries: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === "<") angleDepth++;
      else if (ch === ">" && angleDepth > 0) angleDepth--;
      else if (ch === "," && angleDepth === 0) {
        if (current.trim()) entries.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) entries.push(current.trim());
  return entries;
}

export function extractOutboundCustomer(
  headers: Map<string, string>,
  subject: string,
  mailboxEmail: string,
  labelIds?: string[],
  restrictedDomains: string[] = [],
): { email: string; displayName: string } | null {
  const cleanMailbox = String(mailboxEmail || "").trim().toLowerCase();
  const candidates = [
    ...splitEmailAddressList(headers.get("to") || ""),
    ...splitEmailAddressList(headers.get("cc") || ""),
  ];
  for (const rawEntry of candidates) {
    const addr = emailAddress(rawEntry);
    if (!addr || addr === cleanMailbox) continue;
    if (restrictedDomains.length && matchesRestrictedDomain(addr, restrictedDomains)) {
      continue;
    }
    if (isAutomatedSupportNoise(headers, addr, subject, labelIds, restrictedDomains)) {
      continue;
    }
    return {
      email: addr,
      displayName: rawEntry.trim() || addr,
    };
  }
  return null;
}

type RawGmailMessage = {
  id: string;
  internalDate?: string;
  labelIds?: string[];
  snippet?: string;
  payload?: Part;
};

type ParsedThreadMessage = {
  raw: RawGmailMessage;
  headers: Map<string, string>;
  from: string;
  subject: string;
  replyTo: string;
  effectiveCustomerEmail: string;
  authVerified: boolean;
  outbound: boolean;
  msgMs: number;
  msgIso: string;
  mid: string;
};

const OUTBOUND_HISTORICAL_RESOLVE_MS = 14 * 86_400_000;
const INBOUND_HISTORICAL_RESOLVE_MS = 30 * 86_400_000;

export function determineInitialImportedTicketState(params: {
  latestIsOutbound: boolean;
  latestMsgMs: number;
  nowMs?: number;
}): { status: "open" | "waiting" | "resolved"; resolvedAtIso: string | null } {
  const nowMs = params.nowMs ?? Date.now();
  const ageMs = Math.max(0, nowMs - params.latestMsgMs);
  const latestIso = new Date(params.latestMsgMs).toISOString();
  if (params.latestIsOutbound) {
    if (ageMs > OUTBOUND_HISTORICAL_RESOLVE_MS) {
      return { status: "resolved", resolvedAtIso: latestIso };
    }
    return { status: "waiting", resolvedAtIso: null };
  }
  if (ageMs > INBOUND_HISTORICAL_RESOLVE_MS) {
    return { status: "resolved", resolvedAtIso: latestIso };
  }
  return { status: "open", resolvedAtIso: null };
}

async function importThread(
  threadId: string,
  token: string,
  restrictedDomains: string[] = [],
) {
  const thread = await gmail(
    "threads/" + encodeURIComponent(threadId) + "?format=full",
    token,
  );
  const ms = ((thread.messages || []) as RawGmailMessage[]).sort(
    (a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0),
  );
  const mbLower = mailbox().toLowerCase();
  const parsed: ParsedThreadMessage[] = [];
  for (const m of ms) {
    if (
      m.labelIds?.includes("DRAFT") ||
      m.labelIds?.includes("SPAM") ||
      m.labelIds?.includes("TRASH")
    ) {
      continue;
    }
    // Preserve the FIRST (topmost, MTA-prepended) header value so lower sender-forged headers
    // (especially Authentication-Results) cannot overwrite Gmail's authoritative verdict.
    const headers = new Map<string, string>();
    for (const h of (m.payload?.headers || []) as Array<{ name: string; value: string }>) {
      const k = String(h.name || "").toLowerCase();
      if (k && !headers.has(k)) {
        headers.set(k, h.value);
      }
    }
    const from = emailAddress(headers.get("from") || "");
    const subject = headers.get("subject") || "(No subject)";
    const replyTo = extractReplyToEmail(headers, from, subject);
    const effectiveCustomerEmail = replyTo || from;
    // Web contact-form relays (e.g. mailer@shopify.com) carry user-typed Reply-To addresses
    // without verifying ownership of that email, so require 2FA phone verification on those threads.
    const authVerified = replyTo ? false : isInboundEmailAuthVerified(headers);
    const outbound = Boolean(m.labelIds?.includes("SENT") || from === mbLower);
    const msgMs = Number(m.internalDate || Date.now());
    parsed.push({
      raw: m,
      headers,
      from,
      subject,
      replyTo,
      effectiveCustomerEmail,
      authVerified,
      outbound,
      msgMs,
      msgIso: new Date(msgMs).toISOString(),
      mid: headers.get("message-id") || "",
    });
  }
  if (!parsed.length) return;

  const hasAnyOutbound = parsed.some((p) => p.outbound);
  const firstOutbound = parsed.find((p) => p.outbound) || null;
  const latestInbound = [...parsed].reverse().find((p) => !p.outbound) || null;
  const latestMsg = parsed[parsed.length - 1];

  const db = await operationsDb();
  const threadLockKey = `${mailbox()}:${threadId}`;
  await db.transaction(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${threadLockKey}))`;
    let [ticket] =
      await sql`SELECT * FROM support_tickets WHERE mailbox=${mailbox()} AND gmail_thread_id=${threadId}`;
    const existingTicketUpdatedAtMs = ticket?.updated_at
      ? new Date(String(ticket.updated_at)).getTime()
      : 0;
    const seenThreadInlineKeys = new Set<string>();
    if (ticket) {
      const priorMsgs = await sql`SELECT attachments FROM support_messages WHERE ticket_id=${ticket.id}`;
      for (const row of priorMsgs) {
        const list = Array.isArray(row.attachments) ? row.attachments : [];
        for (const rawAtt of list) {
          const att = rawAtt as { name?: string; size?: number };
          const nm = String(att?.name || "").trim().toLowerCase();
          const sz = Number(att?.size || 0);
          if (nm && sz > 0) seenThreadInlineKeys.add(`${nm}:${sz}`);
        }
      }
    } else {
      // Derive ticket metadata from the whole thread so outbound-initiated threads
      // (both outbound-only and outbound-first followed by customer reply) keep full history.
      const firstValidInbound = parsed.find((p) => {
        if (p.outbound || !p.from) return false;
        if (matchesRestrictedDomain(p.effectiveCustomerEmail, restrictedDomains)) {
          return false;
        }
        const isInboxResponse =
          hasAnyOutbound || p.headers.has("in-reply-to") || p.headers.has("references");
        if (
          !isInboxResponse &&
          isAutomatedSupportNoise(p.headers, p.from, p.subject, p.raw.labelIds, restrictedDomains)
        ) {
          return false;
        }
        return true;
      });

      let customerEmail = "";
      let customerName = "";
      let ticketReplyTo = "";
      let ticketAuthVerified = false;
      let ticketSubject = parsed[0].subject;

      if (firstValidInbound) {
        customerEmail = firstValidInbound.effectiveCustomerEmail;
        customerName = firstValidInbound.headers.get("from") || customerEmail;
        ticketReplyTo = firstValidInbound.replyTo;
        ticketAuthVerified = firstValidInbound.authVerified;
        ticketSubject = firstValidInbound.subject || parsed[0].subject;
      } else if (hasAnyOutbound) {
        for (const p of parsed) {
          if (!p.outbound) continue;
          const recipient = extractOutboundCustomer(
            p.headers,
            p.subject,
            mailbox(),
            p.raw.labelIds,
            restrictedDomains,
          );
          if (recipient) {
            customerEmail = recipient.email;
            customerName = recipient.displayName;
            ticketSubject = p.subject || parsed[0].subject;
            // Outbound-initiated threads have not yet had a DKIM/SPF-verified inbound customer email
            ticketAuthVerified = false;
            break;
          }
        }
      }

      if (!customerEmail) return;

      const initialState = determineInitialImportedTicketState({
        latestIsOutbound: latestMsg.outbound,
        latestMsgMs: latestMsg.msgMs,
      });
      const createdIso = parsed[0].msgIso;
      const updatedIso = latestMsg.msgIso;
      const lastInboundIso = latestInbound ? latestInbound.msgIso : null;
      const firstResponseIso = firstOutbound ? firstOutbound.msgIso : null;
      const slaDueAt = latestInbound ? computeSlaDueAt(latestInbound.msgIso, "normal") : null;

      [ticket] =
        await sql`INSERT INTO support_tickets(id,mailbox,gmail_thread_id,subject,customer_email,customer_name,reply_to_email,inbound_auth_verified,status,first_response_at,resolved_at,last_inbound_at,sla_due_at,created_at,updated_at) VALUES(${randomUUID()},${mailbox()},${threadId},${ticketSubject},${customerEmail},${customerName},${ticketReplyTo},${ticketAuthVerified},${initialState.status},${firstResponseIso}::timestamptz,${initialState.resolvedAtIso}::timestamptz,${lastInboundIso}::timestamptz,${slaDueAt}::timestamptz,${createdIso}::timestamptz,${updatedIso}::timestamptz) RETURNING *`;
      if (initialState.status === "open") {
        await assignWaitingTickets(sql);
      }
      await supportEvent(sql, "gmail", ticket.id, "created", {
        outboundInitiated: Boolean(parsed[0].outbound),
      });
    }

    for (const p of parsed) {
      const m = p.raw;
      if (p.outbound && p.mid) {
        const existing =
          await sql`UPDATE support_messages SET gmail_message_id=${m.id},delivery_status='sent',last_error='' WHERE ticket_id=${ticket.id} AND message_id=${p.mid} AND direction='outbound' AND delivery_status<>'sent' RETURNING id,resolve_after_send`;
        if (existing.length) {
          if (existing[0].resolve_after_send)
            await sql`UPDATE support_tickets SET status='resolved',resolved_at=COALESCE(resolved_at,now()),first_response_at=COALESCE(first_response_at,now()),version=version+1 WHERE id=${ticket.id}`;
          continue;
        }
        const alreadySentByMid =
          await sql`UPDATE support_messages SET gmail_message_id=COALESCE(gmail_message_id,${m.id}) WHERE ticket_id=${ticket.id} AND message_id=${p.mid} AND direction='outbound' AND delivery_status='sent' RETURNING id`;
        if (alreadySentByMid.length) {
          continue;
        }
      }
      const cleanedBody = normalizeEmailForStorage(
        messageText(m.payload || {}) || m.snippet || "",
      );
      const dedupedAttachments = attachments(m.payload || {}, seenThreadInlineKeys);
      const inserted =
        await sql`INSERT INTO support_messages(id,ticket_id,gmail_message_id,message_id,direction,sender,recipients,body,attachments,delivery_status,created_at) VALUES(${randomUUID()},${ticket.id},${m.id},${p.mid},${p.outbound ? "outbound" : "inbound"},${p.headers.get("from") || p.from},${p.headers.get("to") || mailbox()},${cleanedBody},${sql.json(dedupedAttachments)},${p.outbound ? "sent" : "received"},${p.msgIso}) ON CONFLICT(gmail_message_id) DO NOTHING RETURNING id`;
      if (inserted.length) {
        const isNewestInThread = m.id === latestMsg.raw.id;
        if (p.outbound) {
          const shouldMoveToWaiting =
            isNewestInThread &&
            existingTicketUpdatedAtMs > 0 &&
            p.msgMs >= existingTicketUpdatedAtMs;
          await sql`UPDATE support_tickets SET updated_at=GREATEST(updated_at,${p.msgIso}::timestamptz),first_response_at=CASE WHEN first_response_at IS NULL THEN ${p.msgIso}::timestamptz ELSE LEAST(first_response_at,${p.msgIso}::timestamptz) END,status=CASE WHEN ${shouldMoveToWaiting} AND status='open' THEN 'waiting' ELSE status END,version=version+1 WHERE id=${ticket.id}`;
        } else {
          // Only reopen a resolved/waiting ticket when the newly imported inbound email is actually newer
          // than the ticket's previous latest activity and is the latest message in the thread.
          const shouldReopen =
            isNewestInThread &&
            existingTicketUpdatedAtMs > 0 &&
            p.msgMs > existingTicketUpdatedAtMs;
          // Never overwrite an existing ticket's customer_email or escalate inbound_auth_verified via Reply-To
          await sql`UPDATE support_tickets SET reply_to_email=CASE WHEN ${p.replyTo}<>'' AND COALESCE(reply_to_email,'')='' THEN ${p.replyTo} ELSE reply_to_email END, inbound_auth_verified=CASE WHEN inbound_auth_verified=FALSE THEN FALSE ELSE ${p.authVerified} END, updated_at=GREATEST(updated_at,${p.msgIso}::timestamptz),last_inbound_at=GREATEST(COALESCE(last_inbound_at,${p.msgIso}::timestamptz),${p.msgIso}::timestamptz),status=CASE WHEN ${shouldReopen} AND status IN ('resolved','waiting') THEN 'open' ELSE status END,resolved_at=CASE WHEN ${shouldReopen} AND status='resolved' THEN NULL ELSE resolved_at END,sla_due_at=COALESCE(sla_due_at, ${computeSlaDueAt(p.msgIso, String(ticket.priority || "normal"))}::timestamptz),version=version+1 WHERE id=${ticket.id}`;
        }
      }
    }
  });
}

export type SyncMailboxResult = {
  busy?: boolean;
  reconciling?: boolean;
  imported?: number;
  pagesProcessed?: number;
  importComplete?: boolean;
  hasMore?: boolean;
  importSince?: string;
};

export async function syncMailbox(options?: {
  maxPages?: number;
  timeBudgetMs?: number;
}): Promise<SyncMailboxResult> {
  const db = await operationsDb();
  const lock = await db
    .prepare(
      "UPDATE support_mailboxes SET sync_lease_until=now()+interval '6 minutes' WHERE email=? AND (sync_lease_until IS NULL OR sync_lease_until<now()) RETURNING *,sync_lease_until::text AS lease_token",
    )
    .bind(mailbox())
    .first<Record<string, unknown>>();
  if (!lock) return { busy: true };
  let activeLeaseToken = String(lock.lease_token || "");
  const maxPages = Math.max(1, Math.min(200, Math.floor(options?.maxPages ?? 3)));
  const timeBudgetMs = Math.max(5_000, Math.min(240_000, Math.floor(options?.timeBudgetMs ?? 45_000)));
  const startedAt = Date.now();
  try {
    const token = await bearer();
    const restrictedDomains = await getRestrictedEmailDomains();
    let imported = 0;
    let pagesProcessed = 0;
    let importComplete = Boolean(lock.import_complete);
    const importSince = String(lock.import_since || "") || computeGmailImportSince(DEFAULT_GMAIL_IMPORT_DAYS);

    if (!importComplete) {
      let history = String(lock.history_id || "");
      if (!history) {
        history = String((await gmail("profile", token)).historyId);
        await db
          .prepare("UPDATE support_mailboxes SET history_id=? WHERE email=?")
          .bind(history, mailbox())
          .run();
      }
      let cursor = String(lock.import_cursor || "");
      while (!importComplete && pagesProcessed < maxPages) {
        if (pagesProcessed > 0 && Date.now() - startedAt >= timeBudgetMs) {
          break;
        }
        const params = new URLSearchParams({
          maxResults: "40",
          q: `after:${importSince}`,
        });
        if (cursor) params.set("pageToken", cursor);
        const page = await gmail("threads?" + params, token);
        for (const t of page.threads || []) {
          await importThread(t.id, token, restrictedDomains);
          imported++;
        }
        cursor = String(page.nextPageToken || "");
        importComplete = !cursor;
        pagesProcessed++;
        const refreshed = await db
          .prepare(
            "UPDATE support_mailboxes SET import_cursor=?,import_complete=?,import_since=?,sync_lease_until=now()+interval '6 minutes' WHERE email=? RETURNING sync_lease_until::text AS lease_token",
          )
          .bind(cursor, importComplete, importSince, mailbox())
          .first<{ lease_token?: string }>();
        if (refreshed?.lease_token) {
          activeLeaseToken = String(refreshed.lease_token);
        }
      }
    } else {
      let pageToken = "";
      let history = String(lock.history_id);
      let pages = 0;
      do {
        const params = new URLSearchParams({
          startHistoryId: String(lock.history_id),
          maxResults: "100",
        });
        if (pageToken) params.set("pageToken", pageToken);
        let page;
        try {
          page = await gmail("history?" + params, token);
        } catch (e) {
          if (e instanceof GmailError && e.status === 404) {
            await db
              .prepare(
                "UPDATE support_mailboxes SET import_complete=FALSE,import_cursor='',history_id='' WHERE email=?",
              )
              .bind(mailbox())
              .run();
            return { reconciling: true, hasMore: true, importComplete: false, importSince };
          }
          throw e;
        }
        const ids = new Set<string>();
        for (const h of page.history || [])
          for (const x of h.messagesAdded || []) ids.add(x.message.threadId);
        for (const id of ids) {
          await importThread(id, token, restrictedDomains);
          imported++;
        }
        history = page.historyId;
        pageToken = page.nextPageToken || "";
        pages++;
        pagesProcessed = pages;
        if (pages >= 10 && pageToken)
          throw new HttpError(
            503,
            "Mailbox catch-up is still pending; retry synchronization",
          );
      } while (pageToken);
      await db
        .prepare("UPDATE support_mailboxes SET history_id=? WHERE email=?")
        .bind(history, mailbox())
        .run();
    }
    if (Number(lock.watch_expiration) < Date.now() + 2 * 86400000)
      await renewWatch(token);
    await db
      .prepare(
        "UPDATE support_mailboxes SET last_sync_at=now(),last_error='' WHERE email=?",
      )
      .bind(mailbox())
      .run();
    return {
      imported,
      pagesProcessed,
      importComplete,
      hasMore: !importComplete,
      importSince,
    };
  } catch (e) {
    await db
      .prepare("UPDATE support_mailboxes SET last_error=? WHERE email=?")
      .bind(
        e instanceof HttpError
          ? e.message
          : "Mailbox synchronization failed. Retry or reconnect Gmail.",
        mailbox(),
      )
      .run();
    throw e;
  } finally {
    await db
      .prepare(
        "UPDATE support_mailboxes SET sync_lease_until=NULL WHERE email=? AND sync_lease_until::text=?",
      )
      .bind(mailbox(), activeLeaseToken)
      .run();
  }
}

export async function startGmailBackfill(options?: {
  days?: number;
  maxPages?: number;
  timeBudgetMs?: number;
}): Promise<SyncMailboxResult & { days: number; importSince: string }> {
  const days = Number.isFinite(options?.days)
    ? Math.max(1, Math.min(730, Math.floor(Number(options?.days))))
    : DEFAULT_GMAIL_IMPORT_DAYS;
  const since = computeGmailImportSince(days);
  const db = await operationsDb();
  const row = await db
    .prepare(
      "SELECT email, encrypted_refresh_token FROM support_mailboxes WHERE email=?",
    )
    .bind(mailbox())
    .first<{ email: string; encrypted_refresh_token: string }>();
  if (!row?.encrypted_refresh_token) {
    throw new HttpError(409, "Connect the Gmail mailbox first");
  }
  await db
    .prepare(
      `UPDATE support_mailboxes
       SET import_since = ?,
           import_cursor = '',
           import_complete = FALSE,
           last_error = '',
           sync_lease_until = CASE WHEN sync_lease_until < now() THEN NULL ELSE sync_lease_until END
       WHERE email = ?`,
    )
    .bind(since, mailbox())
    .run();

  const syncResult = await syncMailbox({
    maxPages: options?.maxPages ?? 3,
    timeBudgetMs: options?.timeBudgetMs ?? 45_000,
  });
  return {
    ...syncResult,
    days,
    importSince: since,
  };
}
function cleanHeader(s: string) {
  return s.replace(/[\r\n]/g, " ").trim();
}
export type OutboundEmailAttachment = {
  name: string;
  mimeType?: string;
  dataBase64?: string;
};

export function replyMime(
  from: string,
  to: string,
  subject: string,
  body: string,
  id: string,
  replyTo: string,
  outboundAttachments?: OutboundEmailAttachment[],
  references?: string,
) {
  const validAttachments = (outboundAttachments || []).filter(
    (a) => a && a.dataBase64,
  );
  const refsHeader = cleanHeader(references || replyTo);
  if (!validAttachments.length) {
    return [
      `From: ${cleanHeader(from)}`,
      `To: ${cleanHeader(to)}`,
      `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
      `Message-ID: ${cleanHeader(id)}`,
      ...(replyTo
        ? [
            `In-Reply-To: ${cleanHeader(replyTo)}`,
            `References: ${refsHeader}`,
          ]
        : []),
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(body)
        .toString("base64")
        .match(/.{1,76}/g)
        ?.join("\r\n") || "",
    ].join("\r\n");
  }

  const boundary = `satmi_mixed_${randomBytes(12).toString("hex")}`;
  const parts: string[] = [
    `From: ${cleanHeader(from)}`,
    `To: ${cleanHeader(to)}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    `Message-ID: ${cleanHeader(id)}`,
    ...(replyTo
      ? [
          `In-Reply-To: ${cleanHeader(replyTo)}`,
          `References: ${refsHeader}`,
        ]
      : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(body || " ")
      .toString("base64")
      .match(/.{1,76}/g)
      ?.join("\r\n") || "",
  ];

  for (const att of validAttachments) {
    const safeName = cleanHeader(att.name || "attachment").replace(/"/g, "'");
    const safeMime = cleanHeader(att.mimeType || "application/octet-stream");
    const b64Lines = String(att.dataBase64 || "").match(/.{1,76}/g)?.join("\r\n") || "";
    parts.push(
      `--${boundary}`,
      `Content-Type: ${safeMime}; name="${safeName}"`,
      `Content-Disposition: attachment; filename="${safeName}"`,
      "Content-Transfer-Encoding: base64",
      "",
      b64Lines,
    );
  }
  parts.push(`--${boundary}--`, "");
  return parts.join("\r\n");
}
function isTestFixtureEmailTicket(m: Record<string, unknown>): boolean {
  if (process.env.SUPPORT_TEST_DRY_RUN === "true") return true;
  const threadId = String(m.gmail_thread_id || "");
  const addr = String(m.reply_to_email || m.recipients || m.customer_email || "").toLowerCase();
  return (
    /^(?:e2e:|test:|l3_thread_)/i.test(threadId) ||
    addr.endsWith("@example.test") ||
    addr.startsWith("e2e.") ||
    addr.startsWith("test.")
  );
}

export async function flushOutbox() {
  const db = await operationsDb();
  let token = "";
  try {
    token = await bearer();
  } catch (err) {
    // Allow local test fixture outbox flush even when Gmail OAuth is not reachable
    const hasTestQueued = await db
      .prepare(
        "SELECT 1 FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id WHERE m.delivery_status = 'queued' AND (t.gmail_thread_id LIKE 'e2e:%' OR t.gmail_thread_id LIKE 'test:%' OR t.customer_email LIKE '%@example.test') LIMIT 1",
      )
      .first();
    if (!hasTestQueued && process.env.SUPPORT_TEST_DRY_RUN !== "true") {
      throw err;
    }
  }
  await db
    .prepare(
      "UPDATE support_messages SET delivery_status='uncertain',last_error='Send interrupted; checking Gmail before any retry' WHERE delivery_status='sending' AND COALESCE(send_started_at,created_at)<now()-interval '5 minutes'",
    )
    .run();
  if (token && process.env.SUPPORT_TEST_DRY_RUN !== "true") {
    const uncertain = await db
      .prepare(
        "SELECT * FROM support_messages WHERE delivery_status='uncertain' ORDER BY created_at LIMIT 10",
      )
      .all<Record<string, unknown>>();
    for (const m of uncertain.results) {
      const found = await gmail(
        "messages?" +
          new URLSearchParams({
            q: `in:sent rfc822msgid:${String(m.message_id).replace(/[<>]/g, "")}`,
          }),
        token,
      );
      if (found.messages?.length)
        await importThread(found.messages[0].threadId, token);
    }
  }
  for (let i = 0; i < 10; i++) {
    const m = await db.transaction(async (sql) => {
      const [r] =
        await sql`SELECT m.*,t.gmail_thread_id,t.subject,t.channel,t.reply_to_email,t.customer_email,t.external_username,t.external_user_id FROM support_messages m JOIN support_tickets t ON t.id=m.ticket_id WHERE m.delivery_status='queued' AND COALESCE(t.channel, 'email')='email' ORDER BY m.created_at FOR UPDATE OF m SKIP LOCKED LIMIT 1`;
      if (!r) return null;
      await sql`UPDATE support_messages SET delivery_status='sending',send_started_at=now(),attempts=attempts+1 WHERE id=${r.id}`;
      return r;
    });
    if (!m) break;
    if (String(m.created_by || "") === "ai_agent") {
      const gate = await checkAiLiveOutboundGate({
        channel: String(m.channel || "email"),
        customerEmail: String(m.reply_to_email || m.recipients || m.customer_email || ""),
        externalUsername: String(m.external_username || ""),
        externalUserId: String(m.external_user_id || ""),
      });
      if (!gate.allowed) {
        await db
          .prepare("UPDATE support_messages SET delivery_status='ai_draft',send_started_at=NULL,last_error=? WHERE id=?")
          .bind(gate.reason, m.id)
          .run();
        continue;
      }
    }
    if (isTestFixtureEmailTicket(m)) {
      await db.transaction(async (sql) => {
        await sql`UPDATE support_messages SET delivery_status='sent',gmail_message_id=${`test_sent_${m.id}`},last_error='' WHERE id=${m.id}`;
        await sql`UPDATE support_tickets SET status=${m.resolve_after_send ? "resolved" : "waiting"},first_response_at=COALESCE(first_response_at,now()),resolved_at=CASE WHEN ${Boolean(m.resolve_after_send)} THEN COALESCE(resolved_at,now()) ELSE resolved_at END,version=version+1,updated_at=now() WHERE id=${m.ticket_id}`;
        await supportEvent(sql, m.created_by, m.ticket_id, "reply_sent", {
          messageId: m.id,
          dryRunFixture: true,
        });
      });
      continue;
    }
    try {
      const priorMessages = await db
        .prepare(
          "SELECT message_id, direction FROM support_messages WHERE ticket_id=? AND id<>? AND COALESCE(message_id,'')<>'' ORDER BY created_at ASC",
        )
        .bind(m.ticket_id, m.id)
        .all<{ message_id: string; direction: string }>();
      const priorIds = Array.from(
        new Set(
          priorMessages.results
            .map((row) => String(row.message_id || "").trim())
            .filter(Boolean),
        ),
      );
      const latestInboundId =
        [...priorMessages.results]
          .reverse()
          .find((row) => row.direction === "inbound" && String(row.message_id || "").trim())
          ?.message_id?.trim() || "";
      const inReplyTo = latestInboundId || priorIds[priorIds.length - 1] || "";
      const referencesChain = priorIds.slice(-10).join(" ");
      const rawSubject = String(m.subject || "(No subject)").trim();
      const threadedSubject =
        inReplyTo && !/^re:/i.test(rawSubject) ? `Re: ${rawSubject}` : rawSubject;
      const recipientAddress = String(m.reply_to_email || m.recipients || m.customer_email || "");
      const raw = replyMime(
        mailbox(),
        recipientAddress,
        threadedSubject,
        m.body,
        m.message_id,
        inReplyTo,
        Array.isArray(m.attachments) ? (m.attachments as OutboundEmailAttachment[]) : undefined,
        referencesChain,
      );
      const sent = await gmail("messages/send", token, {
        raw: Buffer.from(raw).toString("base64url"),
        ...(String(m.gmail_thread_id).startsWith("manual:") ? {} : {threadId: m.gmail_thread_id}),
      });
      await db.transaction(async (sql) => {
        await sql`UPDATE support_messages SET delivery_status='sent',gmail_message_id=${sent.id},last_error='' WHERE id=${m.id}`;
        if (String(m.gmail_thread_id).startsWith("manual:") && sent.threadId) await sql`UPDATE support_tickets SET gmail_thread_id=${sent.threadId} WHERE id=${m.ticket_id}`;
        await sql`UPDATE support_tickets SET status=${m.resolve_after_send ? "resolved" : "waiting"},first_response_at=COALESCE(first_response_at,now()),resolved_at=CASE WHEN ${Boolean(m.resolve_after_send)} THEN COALESCE(resolved_at,now()) ELSE resolved_at END,version=version+1,updated_at=now() WHERE id=${m.ticket_id}`;
        await supportEvent(sql, m.created_by, m.ticket_id, "reply_sent", {
          messageId: m.id,
        });
      });
    } catch (e) {
      const definite =
        e instanceof GmailError && [400, 401, 403, 404, 429].includes(e.status);
      await db
        .prepare(
          "UPDATE support_messages SET delivery_status=?,last_error=? WHERE id=?",
        )
        .bind(
          definite ? "failed" : "uncertain",
          definite
            ? "Google rejected this send. Resolve the connection or limit and retry."
            : "Delivery is uncertain. The app will check Sent mail before any retry.",
          m.id,
        )
        .run();
    }
  }
}
let googleJwksCache: { keys: Array<{ kid: string } & Record<string, unknown>>; expiresAt: number; fetchedAt: number } | null = null;

async function fetchGoogleJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && googleJwksCache && googleJwksCache.expiresAt > now) {
    return googleJwksCache.keys;
  }
  if (forceRefresh && googleJwksCache && now - googleJwksCache.fetchedAt < 15_000) {
    return googleJwksCache.keys;
  }
  const res = await fetch("https://www.googleapis.com/oauth2/v3/certs", {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new HttpError(401, "Could not verify push identity");
  const maxAgeMatch = (res.headers.get("cache-control") || "").match(/max-age=(\d+)/i);
  const ttlSec = Math.max(60, Math.min(3600, Number(maxAgeMatch?.[1] || 600)));
  const payload = (await res.json()) as { keys?: Array<{ kid: string } & Record<string, unknown>> };
  const keys = Array.isArray(payload.keys) ? payload.keys : [];
  googleJwksCache = { keys, fetchedAt: now, expiresAt: now + ttlSec * 1000 };
  return keys;
}

export async function verifyPush(request: Request) {
  const jwt =
    request.headers.get("authorization")?.replace(/^Bearer /i, "") || "";
  const parts = jwt.split(".");
  if (jwt.length > 12000 || parts.length !== 3)
    throw new HttpError(401, "Missing Google push identity");
  let header,claims;
  try{header=JSON.parse(Buffer.from(parts[0],"base64url").toString());claims=JSON.parse(Buffer.from(parts[1],"base64url").toString());if(!header||!claims)throw Error();}catch{throw new HttpError(401,"Invalid push identity");}
  if (header.alg !== "RS256") throw new HttpError(401, "Invalid push identity");
  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (
    !jwk ||
    !verify(
      "RSA-SHA256",
      Buffer.from(parts[0] + "." + parts[1]),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"),
    ) ||
    !["accounts.google.com", "https://accounts.google.com"].includes(
      claims.iss,
    ) ||
    claims.aud !== process.env.GMAIL_PUSH_AUDIENCE ||
    claims.email !== process.env.GMAIL_PUSH_SERVICE_ACCOUNT ||
    claims.email_verified !== true ||
    typeof claims.exp !== "number" ||
    !Number.isFinite(claims.exp) ||
    claims.exp * 1000 < Date.now() ||
    (claims.nbf !== undefined &&
      (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf * 1000 > Date.now() + 60_000))
  )
    throw new HttpError(401, "Invalid push identity");
}
export async function gmailAttachment(messageId: string, attachmentId: string) {
  return gmail(
    `messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    await bearer(),
  );
}
export async function runSupport() {
  await refreshAgents();
  const result = await syncMailbox();
  await flushOutbox();
  return result;
}
