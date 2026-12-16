"use client";

import { isTransientRequestError, readJson, requestErrorMessage } from "../lib/http";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Mail,
  RefreshCw,
  Send,
  ArrowUpRight,
  ArrowLeft,
  Paperclip,
  CheckCircle2,
  FileText,
  Plus,
  Trash2,
  UserRoundCheck,
  X,
  LayoutGrid,
  Rows3,
  UserCheck,
  Sparkles,
  MessageSquare,
  StickyNote,
  Zap,
  Clock,
  AlertTriangle,
  Download,
  ExternalLink,
  PanelRightClose,
  PanelRightOpen,
  Check,
  XCircle,
  Truck,
  Phone,
  PhoneCall,
  PhoneOff,
  CalendarClock,
  Package,
  Coins,
  Eye,
  Ban,
  ShieldAlert,
  ShieldCheck,
  History,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import SupportSidebar from "../components/SupportSidebar";
import SupportTopBar from "../components/SupportTopBar";
import SupportInsightsView, { type InsightsData } from "../components/SupportInsightsView";
import SupportAiKnowledgeView from "../components/SupportAiKnowledgeView";
import SecurityMonitorView from "../components/SecurityMonitorView";
import TicketAiAssistantCard, { type AiEscalationItem } from "../components/TicketAiAssistantCard";
import CustomerProfileSidebar from "../components/CustomerProfileSidebar";
import ExcelReviewTable, { type ExcelColumnDef } from "../components/ExcelReviewTable";
import AgentQueueView from "../components/AgentQueueView";
import OrderTrackingModal from "../components/OrderTrackingModal";
import DeclineReplyModal from "../components/DeclineReplyModal";
import TokenBreakdownModal, { type InspectableTokenLog } from "../components/TokenBreakdownModal";
import SupportErrorBoundary from "../components/SupportErrorBoundary";
import SupportLogsView from "../components/SupportLogsView";
import SupportSettingsView from "../components/SupportSettingsView";
import DelayedOrdersView from "../components/DelayedOrdersView";
import ScheduledCallsView from "../components/ScheduledCallsView";
import CancelCallModal from "../components/CancelCallModal";
import SocialCommentsView from "../components/SocialCommentsView";
import AdminUsers from "./admin/users/AdminUsers";
import { SupportModals } from "../components/SupportModals";
import { Button } from "../components/ui/button";
import { useEntryDialog } from "./Modal";
import { splitEmailBody, visibleEmailBody } from "../lib/email-body";
import { computeCustomer360, evaluateSlaState } from "../lib/operations/sla";
import type { ScheduledCallItem } from "../lib/operations/scheduled-calls";
import {
  cleanTicketPreviewText,
  describeCallTiming,
  emptySupportSnapshot,
  extractLegacyAttachmentUrls,
  fileToBase64Attachment,
  formatBytes,
  formatCallDateTime,
  formatCostUsd,
  formatShortDate,
  formatTokensCompact,
  getChannelBadge,
  getColumnSnapshot,
  getPriorityBadgeStyle,
  getStatusBadgeStyle,
  isImageAttachment,
  isPdfAttachment,
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  packMasonryColumns,
  subscribeResize,
  type ActiveMacro,
  type ActivityLog,
  type CustomerInfo,
  type Data,
  type Event,
  type Message,
  type PendingAttachment,
  type ReplyTemplate,
} from "../lib/support-ui";

const empty = emptySupportSnapshot;

export default function SupportPanel({
  active,
  isAdmin = false,
  userId = "",
  userLabel = "Kritika Singh",
  userEmail = "admin@satmi.in",
  userRole = "admin",
  initialView = "tickets",
  initialQuery = "",
}: {
  active: boolean;
  isAdmin?: boolean;
  userId?: string;
  userLabel?: string;
  userEmail?: string;
  userRole?: string;
  initialView?: "tickets" | "queue" | "comments" | "delays" | "calls" | "security" | "ai" | "insights" | "settings" | "logs" | "users";
  initialQuery?: string;
}) {
  const [data, setData] = useState<Data>(empty);
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState(1);
  const [queue, setQueue] = useState(initialView === "queue" ? "human_queue" : "all");
  const [channelFilter, setChannelFilter] = useState<"all" | "email" | "instagram" | "facebook">("all");
  const [sortBy, setSortBy] = useState<
    "newest" | "oldest" | "needs_reply" | "updated" | "fifo" | "sla" | "ticket_desc" | "ticket_asc"
  >("newest");
  const [search, setSearch] = useState(initialQuery);
  const [body, setBody] = useState("");
  const [craftedReply, setCraftedReply] = useState<{
    reply: string;
    summary: string;
    reasoning: string;
    tokens: number;
    costUsd: number;
    source: "ai_crafted" | "ai_draft";
  } | null>(null);
  const [craftBusy, setCraftBusy] = useState(false);
  const [securityBlockBanner, setSecurityBlockBanner] = useState<{
    reviewId: string;
    severity: string;
    summary: string;
    reasoning: string;
    flags: Array<{ code: string; label: string; severity: string; detail: string }>;
  } | null>(null);
  const [noteBody, setNoteBody] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [notesPanelOpen, setNotesPanelOpen] = useState(true);
  const [detailsSidebarOpen, setDetailsSidebarOpen] = useState(true);
  const [quickRepliesOpen, setQuickRepliesOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [trackingTarget, setTrackingTarget] = useState<{
    awb?: string;
    orderId?: number | null;
    orderCode?: string;
    ticketId?: string;
    courier?: string;
    trackingUrl?: string;
  } | null>(null);
  const [declineTarget, setDeclineTarget] = useState<{
    id: string;
    ticketNumber: number;
    channel?: string;
    customerLabel: string;
    customerQuery: string;
    proposedReply: string;
    version?: number;
  } | null>(null);
  const [cancelCallTarget, setCancelCallTarget] = useState<ScheduledCallItem | null>(null);
  const [tokenInspectModal, setTokenInspectModal] = useState<{
    title: string;
    logs: InspectableTokenLog[];
    initialLogId?: string | null;
    loading?: boolean;
  } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string; downloadUrl: string } | null>(null);
  const [expandedQuotedIds, setExpandedQuotedIds] = useState<Record<string, boolean>>({});
  const [activeMacro, setActiveMacro] = useState<ActiveMacro | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [viewMode, setViewMode] = useState<"tickets" | "queue" | "comments" | "delays" | "calls" | "security" | "ai" | "insights" | "settings" | "logs" | "users">(initialView);
  const [listLayout, setListLayout] = useState<"grid" | "list">("list");
  const [selectedTickets, setSelectedTickets] = useState<string[]>([]);
  const [bulkAssignee, setBulkAssignee] = useState("");
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<ReplyTemplate | null>(null);
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const [requestKey, setRequestKey] = useState("");

  const [newSubject, setNewSubject] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newQuery, setNewQuery] = useState("");
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [insightsDays, setInsightsDays] = useState(14);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [liveViewers, setLiveViewers] = useState<
    Array<{ userId: string; name: string; at: string }>
  >([]);
  const [staleVersion, setStaleVersion] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const streamSignatureRef = useRef("");
  const selectedVersionRef = useRef<{ id: string; version: number | null }>({ id: "", version: null });
  const deletedTicketIdRef = useRef("");
  const masonryCols = useSyncExternalStore(subscribeResize, getColumnSnapshot, () => 3);

  useEffect(() => {
    selectedVersionRef.current = {
      id: data.selectedTicket?.id || "",
      version: data.selectedTicket?.version != null ? Number(data.selectedTicket.version) : null,
    };
  }, [data.selectedTicket?.id, data.selectedTicket?.version]);

  const { requestEntry, dialog } = useEntryDialog();
  const [loaded, setLoaded] = useState(false);
  const [pastHistoryOpen, setPastHistoryOpen] = useState(false);
  const [deferredSearch, setDeferredSearch] = useState(search);

  useEffect(() => {
    const timer = setTimeout(() => setDeferredSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadController = useRef<AbortController | null>(null);

  const load = useCallback(
    async (quiet = false, overrideSelected?: string) => {
      if (quiet && (document.hidden || loadController.current)) return;
      loadController.current?.abort();
      const controller = new AbortController();
      loadController.current = controller;
      const rawSelected = overrideSelected !== undefined ? overrideSelected : selected;
      const ticketParam =
        rawSelected && rawSelected === deletedTicketIdRef.current ? "" : rawSelected;
      try {
        const next = await readJson<Data>(
          await fetch(
            "/api/support?" +
              new URLSearchParams({
                ticket: ticketParam,
                page: String(page),
                queue,
                channel: channelFilter,
                sort: sortBy,
                q: deferredSearch,
              }),
            {
              cache: "no-store",
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
            }
          )
        );
        if (controller.signal.aborted) return;
        setData(next);
        setLiveViewers(next.activeViewers || []);
        setStaleVersion(false);
        setLoaded(true);
        if (!quiet) setError("");
      } catch (e) {
        if (!controller.signal.aborted) setError(requestErrorMessage(e, "Could not load support"));
      } finally {
        if (loadController.current === controller) loadController.current = null;
      }
    },
    [selected, page, queue, channelFilter, sortBy, deferredSearch]
  );

  useEffect(() => {
    if (!active) return;
    const initial = setTimeout(() => void load(), 0);

    const hasSse = typeof EventSource !== "undefined";
    const fallbackTimer = setInterval(() => void load(true), hasSse ? 30000 : 10000);
    let source: EventSource | null = null;
    if (hasSse) {
      source = new EventSource(
        "/api/support/stream?" + new URLSearchParams({ ticket: selected }),
      );
      source.addEventListener("sync", (event) => {
        try {
          const delta = JSON.parse((event as MessageEvent).data) as {
            count?: number;
            maxUpdated?: string;
            selectedVersion?: number | null;
            activeViewers?: Array<{ userId: string; name: string; at: string }>;
          };
          if (Array.isArray(delta.activeViewers)) {
            setLiveViewers(delta.activeViewers);
          }
          const sig = `${delta.count ?? 0}:${delta.maxUpdated ?? ""}`;
          if (streamSignatureRef.current && streamSignatureRef.current !== sig) {
            void load(true);
          }
          streamSignatureRef.current = sig;

          const currentVer =
            selectedVersionRef.current.id === selected ? selectedVersionRef.current.version : null;
          if (
            selected &&
            delta.selectedVersion != null &&
            currentVer != null &&
            delta.selectedVersion !== currentVer
          ) {
            setStaleVersion(true);
          }
        } catch {
          /* ignore malformed SSE frame */
        }
      });
    }

    return () => {
      clearTimeout(initial);
      clearInterval(fallbackTimer);
      source?.close();
      loadController.current?.abort();
      loadController.current = null;
    };
  }, [active, load, selected]);

  // Soft presence heartbeat while viewing a ticket
  useEffect(() => {
    if (!active || !selected) return;
    const ping = (leaving = false) => {
      void fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "viewing", ticketId: selected, leaving }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((res: { activeViewers?: Array<{ userId: string; name: string; at: string }> } | null) => {
          if (res?.activeViewers && !leaving) setLiveViewers(res.activeViewers);
        })
        .catch(() => null);
    };
    const initial = setTimeout(() => ping(false), 300);
    const interval = setInterval(() => ping(false), 15000);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
      if (deletedTicketIdRef.current !== selected) {
        ping(true);
      }
    };
  }, [active, selected]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const response = await fetch("/api/logs", {
        cache: "no-store",
        signal: AbortSignal.timeout(25000),
      });
      const payload = (await readJson(response)) as { logs: ActivityLog[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not load activity logs");
      setLogs(payload.logs || []);
    } catch (logsError) {
      if (!isTransientRequestError(logsError)) {
        setError(logsError instanceof Error ? logsError.message : "Could not load activity logs");
      }
    } finally {
      setLogsLoading(false);
    }
  }, []);

  const loadInsights = useCallback(async (daysWindow = 14) => {
    setInsightsLoading(true);
    try {
      const payload = await readJson<InsightsData>(
        await fetch(
          "/api/support?" + new URLSearchParams({ mode: "insights", days: String(daysWindow) }),
          { cache: "no-store", signal: AbortSignal.timeout(25000) },
        ),
      );
      setInsights(payload);
    } catch (e) {
      if (!isTransientRequestError(e)) {
        setError(e instanceof Error ? e.message : "Could not load insights");
      }
    } finally {
      setInsightsLoading(false);
    }
  }, []);

  const ticket = data.selectedTicket?.id === selected ? data.selectedTicket : null;
  const ticketSingular =
    String((data.aiSettings as { ticketLabelSingular?: string } | undefined)?.ticketLabelSingular || "Ticket").trim() || "Ticket";
  const ticketPlural =
    String((data.aiSettings as { ticketLabelPlural?: string } | undefined)?.ticketLabelPlural || "Tickets").trim() || "Tickets";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      params.delete("new");
      const nextSearch = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (nextSearch ? `?${nextSearch}` : ""));
      const timer = setTimeout(() => setNewTicketOpen(true), 0);
      return () => clearTimeout(timer);
    }
  }, []);
  const activeMessages = (data.messages as Message[]).filter(
    (m) => !m.ticket_id || m.ticket_id === selected,
  );
  const chatMessages = activeMessages.filter((m) => m.direction !== "note");
  const internalNotes = activeMessages.filter((m) => m.direction === "note");
  // Deduplicate identical attachments within a message and suppress re-quoted inline CID images
  // (e.g. `image001.png` carried forward across Gmail/Outlook replies with the exact same byte size).
  const dedupedAttachmentsByMessageId = (() => {
    const map = new Map<string, Message["attachments"]>();
    const seenThreadInlineImages = new Set<string>();
    const inlineAutoNameRe = /^(?:image\d+|outlook-[^.\s]+)\.(?:png|jpe?g|gif|webp|bmp)$/i;
    for (const msg of chatMessages) {
      const seenIds = new Set<string>();
      const seenMsgKeys = new Set<string>();
      const kept: Message["attachments"] = [];
      for (const att of msg.attachments || []) {
        if (att.attachmentId && seenIds.has(att.attachmentId)) continue;
        const normName = String(att.name || "").trim().toLowerCase();
        const sz = typeof att.size === "number" ? att.size : 0;
        const key = normName && sz > 0 ? `${normName}:${sz}` : "";
        if (key && seenMsgKeys.has(key)) continue;
        const isAutoInlineImage =
          isImageAttachment(att) && inlineAutoNameRe.test(normName);
        if (isAutoInlineImage && key && seenThreadInlineImages.has(key)) continue;
        if (att.attachmentId) seenIds.add(att.attachmentId);
        if (key) seenMsgKeys.add(key);
        if (isAutoInlineImage && key) seenThreadInlineImages.add(key);
        kept.push(att);
      }
      map.set(msg.id, kept);
    }
    return map;
  })();
  const activeCustomer = data.customer as CustomerInfo;
  const hasAdminRole =
    isAdmin ||
    String(userRole || "")
      .toLowerCase()
      .split(",")
      .map((r) => r.trim())
      .includes("admin");
  const canManage =
    hasAdminRole ||
    Boolean(data.canManage) ||
    String(userRole || "")
      .toLowerCase()
      .split(",")
      .map((r) => r.trim())
      .some((r) => r === "admin" || r === "support_manager");

  async function openTicketTokenBreakdown(
    ticketId: string,
    title: string,
    preferredMessageId?: string | null,
  ) {
    setTokenInspectModal({ title, logs: [], loading: true });
    try {
      const res = await readJson<{ ok: boolean; logs: InspectableTokenLog[] }>(
        await fetch(
          `/api/support?mode=ticket_token_logs&ticketId=${encodeURIComponent(ticketId)}`,
          { cache: "no-store" },
        ),
      );
      const logs = res.logs || [];
      const matched = preferredMessageId
        ? logs.find((l) => l.messageId === preferredMessageId)
        : logs.find((l) => l.operationType !== "embedding") || logs[0];
      setTokenInspectModal({
        title,
        logs,
        initialLogId: matched?.id || logs[0]?.id || null,
        loading: false,
      });
    } catch (err) {
      setTokenInspectModal(null);
      setError(requestErrorMessage(err, "Could not load token consumption breakdown"));
    }
  }

  const selectView = useCallback(
    (next: "tickets" | "queue" | "comments" | "delays" | "calls" | "security" | "ai" | "insights" | "settings" | "logs" | "users") => {
      setViewMode(next);
      if (next === "tickets") {
        setQueue("all");
        setChannelFilter("all");
        setPage(1);
      } else if (next === "queue") {
        setQueue("human_queue");
        setChannelFilter("all");
        setPage(1);
        setSelected("");
      } else if (next === "comments" || next === "delays" || next === "calls" || next === "security" || next === "users") {
        setSelected("");
      }
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.pathname = "/";
        if (next === "tickets") {
          url.searchParams.delete("view");
        } else {
          url.searchParams.set("view", next);
        }
        window.history.replaceState(null, "", url.pathname + url.search);
      }
      if (next === "logs") {
        void loadLogs();
      } else if (next === "insights") {
        void loadInsights(insightsDays);
      }
    },
    [loadLogs, loadInsights, insightsDays]
  );

  useEffect(() => {
    if (!active) return;
    if (initialView === "logs") {
      const timer = setTimeout(() => void loadLogs(), 0);
      return () => clearTimeout(timer);
    }
    if (initialView === "insights") {
      const timer = setTimeout(() => void loadInsights(14), 0);
      return () => clearTimeout(timer);
    }
  }, [active, initialView, loadLogs, loadInsights]);

  useEffect(() => {
    if (!ticket?.id) return;
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [ticket?.id, chatMessages.length]);

  const openTicket = (ticketId: string) => {
    setSelected(ticketId);
    setPastHistoryOpen(false);
    setBody("");
    setCraftedReply(null);
    setSecurityBlockBanner(null);
    setNoteBody("");
    setPendingAttachments([]);
    setActiveMacro(null);
    setStaleVersion(false);
    setLiveViewers([]);
    setRequestKey("");
  };

  const closeTicket = () => {
    if ((body.trim() || craftedReply || pendingAttachments.length > 0) && !confirm("Discard unsent draft?")) return;
    setSelected("");
    setBody("");
    setCraftedReply(null);
    setNoteBody("");
    setPendingAttachments([]);
    setActiveMacro(null);
    setStaleVersion(false);
    setLiveViewers([]);
    setRequestKey("");
  };

  const applyTemplate = (template: ReplyTemplate) => {
    const customerName = activeCustomer.name?.trim() || "there";
    const firstOrder = data.orders?.[0] as { channel_order_id?: string; id?: number } | undefined;
    const orderRef = firstOrder?.channel_order_id || (firstOrder?.id ? `#${firstOrder.id}` : "recent order");
    setBody(
      template.body
        .replaceAll("{{customer_name}}", customerName)
        .replaceAll("{{customer_email}}", ticket?.customer_email || activeCustomer.email || "")
        .replaceAll("{{order_id}}", orderRef)
    );
    setCraftedReply(null);
    const hasMacro =
      Boolean(template.macro_status) ||
      Boolean(template.macro_priority) ||
      Boolean(template.macro_tags?.length);
    setActiveMacro(
      hasMacro
        ? {
            templateName: template.name,
            macroStatus: template.macro_status || "",
            macroPriority: template.macro_priority || "",
            macroTags: template.macro_tags || [],
          }
        : null,
    );
  };

  // Detect /reply or /<shortcut> command at end or standalone line
  const templatesList = (data.templates || []) as ReplyTemplate[];
  const slashMatch = body.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
  const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;
  const slashTemplates =
    slashQuery !== null
      ? templatesList.filter((tpl) => {
          if (!slashQuery || slashQuery === "reply") return true;
          const cleanQuery = slashQuery.replace(/^reply[:\s-]*/, "");
          return (
            tpl.name.toLowerCase().includes(cleanQuery) ||
            String(tpl.shortcut || "").toLowerCase().includes(cleanQuery)
          );
        })
      : [];

  const selectSlashTemplate = (tpl: ReplyTemplate) => {
    const customerName = activeCustomer.name?.trim() || "there";
    const firstOrder = data.orders?.[0] as { channel_order_id?: string; id?: number } | undefined;
    const orderRef = firstOrder?.channel_order_id || (firstOrder?.id ? `#${firstOrder.id}` : "recent order");
    const filled = tpl.body
      .replaceAll("{{customer_name}}", customerName)
      .replaceAll("{{customer_email}}", ticket?.customer_email || activeCustomer.email || "")
      .replaceAll("{{order_id}}", orderRef);
    const cleaned = slashMatch
      ? body.slice(0, body.length - slashMatch[0].length).trimEnd()
      : body;
    setBody(cleaned ? `${cleaned}\n${filled}` : filled);
    setCraftedReply(null);
    const hasMacro =
      Boolean(tpl.macro_status) ||
      Boolean(tpl.macro_priority) ||
      Boolean(tpl.macro_tags?.length);
    setActiveMacro(
      hasMacro
        ? {
            templateName: tpl.name,
            macroStatus: tpl.macro_status || "",
            macroPriority: tpl.macro_priority || "",
            macroTags: tpl.macro_tags || [],
          }
        : null,
    );
    setSlashIndex(0);
  };

  async function handleAttachmentSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setError("");

    if (pendingAttachments.length + files.length > MAX_ATTACHMENT_COUNT) {
      setError(`You can attach up to ${MAX_ATTACHMENT_COUNT} files per message.`);
      return;
    }

    let runningTotal = pendingAttachments.reduce((sum, a) => sum + a.size, 0);
    const added: PendingAttachment[] = [];

    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
        setError(`${file.name} exceeds the 4 MB per-file limit.`);
        return;
      }
      runningTotal += file.size;
      if (runningTotal > MAX_ATTACHMENT_TOTAL_BYTES) {
        setError("Total attachment size cannot exceed 10 MB.");
        return;
      }
      added.push(await fileToBase64Attachment(file));
    }

    setPendingAttachments((curr) => [...curr, ...added]);
  }

  async function act(
    action: string,
    b: Record<string, unknown> = {},
    targetTicketId?: string,
    targetVersion?: number
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await readJson<{
        id?: string;
        messageId?: string;
        notice?: string;
        warning?: string;
        deliveryStatus?: string;
        deliveryError?: string;
        deleted?: boolean;
        blockedByMonitor?: boolean;
        reviewId?: string;
        securityAlert?: {
          reviewId: string;
          severity: string;
          summary: string;
          reasoning: string;
          flags: Array<{ code: string; label: string; severity: string; detail: string }>;
        };
      }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            ticketId: targetTicketId ?? selected,
            version: targetVersion ?? ticket?.version,
            ...b,
          }),
          signal: AbortSignal.timeout(
            ["sync", "gmail_backfill", "ai_batch_triage", "ai_run_ticket", "ai_knowledge_sync", "ai_knowledge_reembed", "ai_simulate"].includes(action)
              ? 180000
              : 60000
          ),
        })
      );
      if (result.blockedByMonitor && result.securityAlert) {
        setCraftedReply(null);
        setSecurityBlockBanner(result.securityAlert);
        await load(true);
        setError(
          result.notice ||
            `Blocked by Security Monitor (${result.securityAlert.summary}) — moved to Admin Approval.`,
        );
        return false;
      }
      if (result.deleted) {
        deletedTicketIdRef.current = targetTicketId ?? selected;
        setSelected("");
        setBody("");
        setCraftedReply(null);
        setPendingAttachments([]);
      }
      await load(false, result.deleted ? "" : undefined);
      if (result.deliveryError) {
        setError(result.deliveryError);
        // The message was persisted in support_messages (status='failed'), so return true for reply
        // so the composer resets and gets a fresh requestKey for the next reply.
        return action === "reply" && Boolean(result.messageId || result.id);
      }
      if (result.warning) {
        setNotice(result.notice || "Synced.");
        setError(result.warning);
        return true;
      }
      setNotice(result.notice || "Saved.");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function craftWithAi() {
    if (!ticket) return;
    const instruction =
      body.trim() ||
      (pendingAttachments.length > 0
        ? `Politely share the attached file(s) (${pendingAttachments.map((a) => a.name).join(", ")}) with the customer.`
        : "");
    if (!instruction) return;
    setCraftBusy(true);
    setError("");
    setNotice("");
    try {
      const lastIn = [...chatMessages].reverse().find((m) => m.direction === "inbound");
      const res = await readJson<{
        ok: boolean;
        paraphrasedReply: string;
        grammarFixesSummary?: string;
        reasoning?: string;
        usage?: { totalTokens?: number; estimatedCostUsd?: number };
        blockedByMonitor?: boolean;
        reviewId?: string;
        notice?: string;
        securityAlert?: {
          reviewId: string;
          severity: string;
          summary: string;
          reasoning: string;
          flags: Array<{ code: string; label: string; severity: string; detail: string }>;
        };
      }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "ai_paraphrase_reply",
            ticketId: ticket.id,
            customerName:
              activeCustomer.name ||
              ticket.external_username ||
              ticket.customer_name ||
              "Customer",
            channel: ticket.channel || "email",
            customerQuery: cleanTicketPreviewText(
              String(lastIn?.body || ticket.subject || ""),
              String(ticket.subject || ""),
            ),
            draftResponse: instruction,
          }),
          signal: AbortSignal.timeout(60000),
        }),
      );
      if (res.blockedByMonitor && res.securityAlert) {
        setCraftedReply(null);
        setSecurityBlockBanner(res.securityAlert);
        setError(
          res.notice ||
            `Blocked by Security Monitor (${res.securityAlert.summary}) — moved to Admin Approval.`,
        );
        void load(true);
        return;
      }
      setSecurityBlockBanner(null);
      setCraftedReply({
        reply: String(res.paraphrasedReply || "").trim(),
        summary:
          res.grammarFixesSummary || "Crafted by Satmi AI from your instruction.",
        reasoning: res.reasoning || "",
        tokens: Number(res.usage?.totalTokens || 0),
        costUsd: Number(res.usage?.estimatedCostUsd || 0),
        source: "ai_crafted",
      });
      void load(true);
    } catch (e) {
      setError(requestErrorMessage(e, "AI could not craft the response. Please retry."));
    } finally {
      setCraftBusy(false);
    }
  }

  async function send(resolve = false) {
    if (!craftedReply?.reply.trim()) return;
    const key = requestKey || crypto.randomUUID();
    setRequestKey(key);
    const attachmentPayload = pendingAttachments.map(({ name, mimeType, dataBase64 }) => ({
      name,
      mimeType,
      dataBase64,
    }));
    if (
      await act("reply", {
        body: craftedReply.reply.trim(),
        requestKey: key,
        resolve,
        ...(activeMacro?.macroStatus ? { macroStatus: activeMacro.macroStatus } : {}),
        ...(activeMacro?.macroPriority ? { macroPriority: activeMacro.macroPriority } : {}),
        ...(activeMacro?.macroTags?.length ? { macroTags: activeMacro.macroTags } : {}),
        ...(attachmentPayload.length ? { attachments: attachmentPayload } : {}),
      })
    ) {
      setBody("");
      setCraftedReply(null);
      setPendingAttachments([]);
      setActiveMacro(null);
      setRequestKey("");
    }
  }

  async function sendNote() {
    if (!noteBody.trim()) return;
    if (
      await act("note", {
        body: noteBody.trim(),
        requestKey: crypto.randomUUID(),
      })
    ) {
      setNoteBody("");
    }
  }

  async function submitQuickTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!newSubject.trim() || !newEmail.trim() || !newQuery.trim()) return;
    const ok = await act("create", {
      channel: "email",
      subject: newSubject.trim(),
      email: newEmail.trim(),
      query: newQuery.trim(),
      requestKey: crypto.randomUUID(),
    });
    if (ok) {
      setNewSubject("");
      setNewEmail("");
      setNewQuery("");
      setNewTicketOpen(false);
    }
  }

  const filtered = data.tickets;
  if (!active) return null;

  const channelTabs = [
    { key: "all" as const, label: "All", count: data.summary.open },
    { key: "facebook" as const, label: "Facebook", count: data.summary.facebook_open },
    { key: "instagram" as const, label: "Instagram", count: data.summary.instagram_open },
    { key: "email" as const, label: "Email", count: data.summary.email_open },
  ];

  const queueTabs = [
    { key: "all", label: "All Active", count: Number(data.summary.open) || undefined, tone: "" },
    {
      key: "ai_drafts",
      label: "AI Answered",
      count: Number(data.summary.ai_drafts) || undefined,
      tone: "green",
    },
    {
      key: "ai_needs_admin",
      label: "Needs Your Input",
      count: Number(data.summary.ai_needs_admin) || undefined,
      tone: "red",
    },
    {
      key: "ai_human_action",
      label: "Human Action / Callbacks",
      count: Number(data.summary.ai_human_action) || undefined,
      tone: "amber",
    },
    {
      key: "delivery_delays",
      label: "Delivery Delays",
      count: Number(data.summary.delayed_shipments) || undefined,
      tone: "amber",
    },
    {
      key: "scheduled_calls",
      label: "Scheduled Calls",
      count: Number(data.summary.scheduled_calls) || undefined,
      tone: Number(data.summary.overdue_calls || 0) > 0 ? "red" : "amber",
    },
    { key: "resolved", label: "Resolved", count: Number(data.summary.resolved) || undefined, tone: "" },
  ];

  const availableAgents = data.agents.filter((agent) => agent.available);
  const masonryColumns = packMasonryColumns(filtered, masonryCols);
  const gridColsClass =
    masonryCols === 1
      ? "grid-cols-1"
      : masonryCols === 2
        ? "grid-cols-2"
        : masonryCols === 3
          ? "grid-cols-3"
          : "grid-cols-4";

  const inTicketWorkspace = Boolean(ticket && viewMode === "tickets");
  const approvalModeEnabled = data.aiSettings?.approvalModeEnabled ?? true;
  const confidenceThresholdPercent = Math.round(
    (data.aiSettings?.autoReplyConfidenceThreshold ?? 0.82) * 100,
  );
  const envLiveOutboundEnabled = Boolean(data.aiSettings?.envLiveOutboundEnabled);

  type TicketListRow = Data["tickets"][number];

  const toggleTicketSelection = (ticketId: string) => {
    setSelectedTickets((prev) =>
      prev.includes(ticketId) ? prev.filter((id) => id !== ticketId) : [...prev, ticketId],
    );
  };

  const excelColumns: ExcelColumnDef<TicketListRow>[] = [
    ...(canManage
      ? [
          {
            id: "select",
            label: "✓",
            defaultWidth: 38,
            minWidth: 34,
            maxWidth: 44,
            sortable: false,
            renderCell: (t: TicketListRow) => (
              <div className="flex items-center justify-center">
                <input
                  type="checkbox"
                  aria-label={`Select ticket #${String(t.ticket_number).padStart(4, "0")}`}
                  checked={selectedTickets.includes(t.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleTicketSelection(t.id)}
                  className="size-3.5 rounded border-input accent-primary cursor-pointer"
                />
              </div>
            ),
          },
        ]
      : []),
    {
      id: "customer",
      label: "Customer",
      defaultWidth: 165,
      minWidth: 110,
      sortable: true,
      sortValue: (t) =>
        String(t.external_username || t.customer_name || t.customer_email || "").toLowerCase(),
      renderCell: (t) => {
        const channelBadge = getChannelBadge(t.channel);
        return (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`size-2 rounded-full shrink-0 ${channelBadge.dotClass}`} title={channelBadge.shortLabel} />
              <strong className="font-semibold text-foreground truncate">
                {t.external_username || t.customer_name || t.customer_email}
              </strong>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono">
              <span>#{String(t.ticket_number).padStart(4, "0")}</span>
              <span>·</span>
              <span>{formatShortDate(String(t.last_message_at || t.customer_last_at || t.updated_at))}</span>
            </div>
            {t.resolved_customer_phone && (
              <div className="inline-flex items-center gap-1 text-[10px] font-mono text-primary">
                <Phone size={10} /> {t.resolved_customer_phone}
              </div>
            )}
            {(t.next_call_id || t.next_call_at) && (() => {
              const hasTime = Boolean(t.next_call_at);
              const ct = describeCallTiming(t.next_call_at);
              return (
                <div
                  title={String(t.next_call_reason || "Scheduled customer call")}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    !hasTime
                      ? "border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300"
                      : ct.tone === "overdue"
                        ? "border-destructive/40 bg-destructive/15 text-destructive"
                        : ct.tone === "soon"
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300"
                          : "border-primary/35 bg-primary/10 text-primary"
                  }`}
                >
                  <PhoneCall size={9} />{" "}
                  {hasTime ? `Call: ${ct.shortLabel}` : "Callback Scheduled"}
                </div>
              );
            })()}
            {Number(t.ai_total_tokens || 0) > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void openTicketTokenBreakdown(
                    t.id,
                    `#${String(t.ticket_number).padStart(4, "0")} · ${t.external_username || t.customer_name || t.customer_email}`,
                  );
                }}
                title="Click to view full AI context fed, memory used, thinking & token breakdown"
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.2 text-[10px] font-mono text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition cursor-pointer"
              >
                <Coins size={9} />
                {formatTokensCompact(Number(t.ai_total_tokens))} tok ·{" "}
                {formatCostUsd(Number(t.ai_total_cost_usd || 0))}
                <Eye size={9} className="opacity-75" />
              </button>
            )}
            {t.channel === "email" && t.domain_flag_status === "flagged" && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span
                  title={String(t.domain_flag_reason || "AI flagged this email domain as no-response")}
                  className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.2 text-[9px] font-bold text-amber-800 dark:text-amber-300"
                >
                  <Ban size={9} /> No-Response Domain?
                </span>
                {canManage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      const emailAddr = String(t.reply_to_email || t.customer_email || "");
                      const dom = emailAddr.split("@")[1] || "";
                      if (dom) {
                        void act("email_domains_restrict", {
                          domains: [dom],
                          resolveExistingOpen: true,
                        });
                      }
                    }}
                    className="rounded-full bg-destructive/15 px-1.5 py-0.2 text-[9px] font-bold text-destructive hover:bg-destructive hover:text-white transition cursor-pointer"
                  >
                    Restrict
                  </button>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    {
      id: "request",
      label: "Request Received",
      defaultWidth: 250,
      minWidth: 140,
      sortable: true,
      sortValue: (t) => String(t.subject || "").toLowerCase(),
      renderCell: (t) => {
        const queryText = cleanTicketPreviewText(
          String(t.customer_last_body || t.excerpt || ""),
          t.subject || `Inquiry from ${t.customer_name || t.customer_email}`,
        );
        return (
          <div className="space-y-0.5">
            {t.subject && (
              <p className="font-semibold text-foreground line-clamp-1">{t.subject}</p>
            )}
            <p className="text-muted-foreground leading-relaxed whitespace-pre-line">
              {queryText}
            </p>
          </div>
        );
      },
    },
    {
      id: "proposed",
      label: "Proposed Answer",
      defaultWidth: 270,
      minWidth: 150,
      sortable: true,
      sortValue: (t) => String(t.ai_reply_body || t.ai_question_for_admin || ""),
      renderCell: (t) => {
        if (t.ai_reply_body) {
          return (
            <div className="space-y-1">
              <p className="text-foreground leading-relaxed whitespace-pre-line">
                {t.ai_reply_body}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {t.ai_confidence != null && (
                  <span className="inline-block rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-success">
                    Confidence: {Math.round(Number(t.ai_confidence) * 100)}%
                  </span>
                )}
                {Number(t.ai_reply_tokens || 0) > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openTicketTokenBreakdown(
                        t.id,
                        `#${String(t.ticket_number).padStart(4, "0")} · AI Draft Breakdown`,
                        String(t.ai_reply_id || "") || null,
                      );
                    }}
                    title="Inspect what went into this AI response, how it thought & tokens consumed"
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition cursor-pointer"
                  >
                    <Coins size={9} />
                    Msg: {formatTokensCompact(Number(t.ai_reply_tokens))} tok ·{" "}
                    {formatCostUsd(Number(t.ai_reply_cost_usd || 0))}
                    <Eye size={9} />
                  </button>
                )}
              </div>
            </div>
          );
        }
        if (t.ai_question_for_admin) {
          return (
            <div className="space-y-1 text-amber-800 dark:text-amber-300">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase">
                <AlertTriangle size={10} /> Needs Human Input
              </span>
              <p className="leading-snug">{t.ai_question_for_admin}</p>
            </div>
          );
        }
        return (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground italic">No AI proposal yet</span>
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                void act("ai_run_ticket", {}, t.id);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
            >
              <Sparkles size={10} /> Run AI
            </button>
          </div>
        );
      },
    },
    {
      id: "tracking",
      label: "Order & Tracking",
      defaultWidth: 145,
      minWidth: 110,
      sortable: true,
      sortValue: (t) => String(t.order_tracking_id || t.order_code || ""),
      renderCell: (t) => {
        if (!t.order_code && !t.order_tracking_id && !t.order_tracking_url) {
          return <span className="text-muted-foreground">—</span>;
        }
        const openTrackingModal = (e: React.MouseEvent) => {
          e.stopPropagation();
          setTrackingTarget({
            awb: String(t.order_tracking_id || ""),
            orderId: t.order_id ? Number(t.order_id) : null,
            orderCode: String(t.order_code || ""),
            ticketId: t.id,
            courier: String(t.order_courier || ""),
            trackingUrl: String(t.order_tracking_url || ""),
          });
        };
        return (
          <div className="space-y-1">
            {t.order_code && (
              <button
                type="button"
                onClick={openTrackingModal}
                title="View order & live tracking"
                className="inline-flex items-center gap-1 font-mono font-semibold text-foreground hover:text-primary transition cursor-pointer"
              >
                <Package size={11} className="text-primary" /> {t.order_code}
              </button>
            )}
            {t.order_tracking_id || t.order_tracking_url ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={openTrackingModal}
                  className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
                  title="One-click order tracking info"
                >
                  <Truck size={10} /> {t.order_tracking_id || "Track Order"}
                </button>
                {t.order_tracking_url && (
                  <a
                    href={t.order_tracking_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    title="Open courier tracking page"
                    className="inline-flex items-center justify-center rounded-full border border-border bg-background/60 p-1 text-muted-foreground hover:text-primary hover:border-primary/40 transition"
                  >
                    <ExternalLink size={10} />
                  </a>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={openTrackingModal}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:text-primary hover:border-primary/40 transition cursor-pointer"
              >
                <Truck size={10} /> Fetch tracking
              </button>
            )}
          </div>
        );
      },
    },
    {
      id: "status",
      label: "Status",
      defaultWidth: 110,
      minWidth: 85,
      sortable: true,
      sortValue: (t) => String(t.ai_status || t.status || ""),
      renderCell: (t) => {
        const statusStyle = getStatusBadgeStyle(t.status);
        if (t.status === "resolved") {
          return (
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusStyle.badge}`}>
              Resolved
            </span>
          );
        }
        if (t.security_flag_status === "pending_admin_approval") {
          return (
            <span className="inline-flex items-center gap-1 rounded-full border border-destructive/45 bg-destructive/15 px-2 py-0.5 text-[10px] font-bold text-destructive">
              <ShieldAlert size={10} /> Security Hold
            </span>
          );
        }
        if (t.ai_status === "auto_replied" || t.ai_approval_status === "auto_sent") {
          return (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/15 px-2 py-0.5 text-[10px] font-bold text-success">
              Auto-Sent
            </span>
          );
        }
        if (t.ai_status === "needs_human_action" || t.ai_status === "needs_admin_input") {
          return (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
              Human Queue
            </span>
          );
        }
        if (t.ai_reply_body) {
          return (
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
              Pending Review
            </span>
          );
        }
        return (
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusStyle.badge}`}>
            {statusStyle.label}
          </span>
        );
      },
    },
    {
      id: "actions",
      label: "Approve / Decline",
      defaultWidth: 165,
      minWidth: 155,
      sortable: false,
      renderCell: (t) => {
        const queryText = cleanTicketPreviewText(
          String(t.customer_last_body || t.excerpt || ""),
          t.subject || "",
        );
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy || !t.ai_reply_body}
              onClick={(e) => {
                e.stopPropagation();
                void act(
                  "ai_approve_reply",
                  {
                    proposedReply: t.ai_reply_body,
                    requestKey: crypto.randomUUID(),
                  },
                  t.id,
                  t.version,
                );
              }}
              title={t.ai_reply_body ? "Approve & send AI response" : "Run AI first to generate a proposed answer"}
              className="inline-flex items-center gap-1 rounded-lg bg-success px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Check size={12} /> Approve
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                setDeclineTarget({
                  id: t.id,
                  ticketNumber: Number(t.ticket_number),
                  channel: String(t.channel || "email"),
                  customerLabel: String(t.external_username || t.customer_name || t.customer_email || ""),
                  customerQuery: queryText,
                  proposedReply: String(t.ai_reply_body || ""),
                  version: Number(t.version),
                });
              }}
              title="Decline AI response, enter reason & send corrected answer"
              className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] font-semibold text-destructive hover:bg-destructive hover:text-white transition cursor-pointer disabled:opacity-40"
            >
              <XCircle size={12} /> Decline
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div
      className={`${
        inTicketWorkspace ? "h-screen overflow-hidden" : "min-h-screen"
      } bg-background text-foreground flex`}
    >
      {dialog}

      <SupportSidebar
        activeNav={viewMode}
        canManage={canManage}
        isAdmin={hasAdminRole}
        nomenclature={{ singular: ticketSingular, plural: ticketPlural }}
        openCount={Number(data.summary.open || 0)}
        humanQueueCount={Number(data.summary.human_queue ?? data.summary.ai_needs_admin ?? 0)}
        socialCommentsCount={Number(data.summary.social_comments_pending || 0)}
        delayedOrdersCount={Number(data.summary.delayed_shipments || 0)}
        scheduledCallsCount={Number(data.summary.scheduled_calls || 0)}
        overdueCallsCount={Number(data.summary.overdue_calls || 0)}
        unreviewedCancelledCallsCount={Number(data.summary.unreviewed_cancelled_calls || 0)}
        securityPendingCount={Number(data.summary.security_pending || 0)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectView={(next) => {
          if (selected) {
            setSelected("");
          }
          selectView(next);
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
      <SupportTopBar
        activeNav={viewMode}
        canManage={canManage}
        isAdmin={hasAdminRole}
        userLabel={userLabel}
        userEmail={userEmail}
        nomenclature={{ singular: ticketSingular, plural: ticketPlural }}
        searchValue={search}
        onSearchChange={(next) => {
          setSearch(next);
          setPage(1);
          if (viewMode !== "tickets") selectView("tickets");
        }}
        onOpenMobileMenu={() => setMobileMenuOpen(true)}
        onSelectView={(next) => {
          if (selected) {
            setSelected("");
          }
          selectView(next);
        }}
        onOpenNewTicket={() => setNewTicketOpen(true)}
        onSync={() => void act("sync")}
        busy={busy}
        approvalModeEnabled={approvalModeEnabled}
        confidenceThresholdPercent={confidenceThresholdPercent}
        onToggleApprovalMode={() =>
          void act("ai_settings_update", {
            approvalModeEnabled: !approvalModeEnabled,
          })
        }
      />

      {/* MAIN FULL-WIDTH CONTENT */}
      {!inTicketWorkspace && (
      <main className="flex-1 min-w-0">
        <div className="mx-auto w-full max-w-[1640px] px-4 sm:px-6 py-4 pb-8 space-y-4">
          {/* Error / Notice Banners */}
          {error && (
            <div
              className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-medium text-destructive"
              role="alert"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError("")}
                className="rounded-md border border-destructive/30 px-2.5 py-0.5 text-[11px] font-semibold hover:bg-destructive/15"
              >
                Dismiss
              </button>
            </div>
          )}

          {notice && (
            <div
              className="flex items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/10 px-4 py-2.5 text-xs font-medium text-success"
              role="status"
            >
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice("")}
                className="rounded-md border border-success/30 px-2.5 py-0.5 text-[11px] font-semibold hover:bg-success/15"
              >
                OK
              </button>
            </div>
          )}

          {/* Bulk Selection Bar */}
          {canManage && viewMode === "tickets" && selectedTickets.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-accent/50 px-4 py-2.5 text-xs">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedTickets([])}
                  title="Clear selection"
                  aria-label="Clear selection"
                  className="flex size-7 items-center justify-center rounded-md text-accent-foreground hover:bg-accent cursor-pointer"
                >
                  <X size={15} />
                </button>
                <strong className="font-semibold text-accent-foreground">
                  {selectedTickets.length} selected
                </strong>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Bulk assign agent"
                  value={bulkAssignee}
                  onChange={(event) => setBulkAssignee(event.target.value)}
                  className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
                >
                  <option value="">Assign to agent…</option>
                  {availableAgents.map((agent) => (
                    <option key={agent.user_id} value={agent.user_id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="primary"
                  size="sm"
                  className="h-8 px-3 text-xs"
                  disabled={busy || !bulkAssignee}
                  onClick={async () => {
                    if (
                      await act("bulk_assign", {
                        ticketIds: selectedTickets,
                        agentId: bulkAssignee,
                      })
                    ) {
                      setSelectedTickets([]);
                      setBulkAssignee("");
                    }
                  }}
                >
                  <UserRoundCheck size={14} /> Assign
                </Button>
              </div>
            </div>
          )}

          {/* VIEW: HUMAN INTERVENTION QUEUE (CHAT-ONLY ONE-BY-ONE) */}
          {viewMode === "queue" ? (
            <SupportErrorBoundary fallbackTitle="Agent Queue failed to render">
              <AgentQueueView
                queueTickets={filtered}
                activeTicketId={selected}
                selectedTicket={ticket}
                messages={activeMessages}
                orders={data.orders || []}
                customer={activeCustomer}
                isAdmin={hasAdminRole}
                busy={busy}
                onSelectTicket={(ticketId) => setSelected(ticketId)}
                onSendAiResponse={async (ticketId, proposedBody, version) =>
                  act(
                    "ai_approve_reply",
                    { proposedReply: proposedBody, requestKey: crypto.randomUUID() },
                    ticketId,
                    version,
                  )
                }
                onSendCorrectedResponse={async (payload) =>
                  act(
                    "ai_decline_reply",
                    {
                      customerQuery: payload.customerQuery,
                      proposedReply: payload.proposedReply,
                      declineReason: payload.declineReason,
                      correctedReply: payload.correctedReply,
                      saveToMemory: payload.saveToMemory,
                      requestKey: crypto.randomUUID(),
                    },
                    payload.ticketId,
                    payload.version,
                  )
                }
                onTrackOrder={(target) => setTrackingTarget(target)}
              />
            </SupportErrorBoundary>
          ) : viewMode === "comments" ? (
            <SupportErrorBoundary fallbackTitle="Social Comments view failed to render">
              <SocialCommentsView
                canManage={canManage}
                isAdmin={hasAdminRole}
                approvalModeEnabled={approvalModeEnabled}
                onRefreshDashboard={() => void load()}
              />
            </SupportErrorBoundary>
          ) : viewMode === "delays" ? (
            <SupportErrorBoundary fallbackTitle="Delivery Delays view failed to render">
              <DelayedOrdersView
                canManage={canManage}
                onOpenTicket={(ticketId) => {
                  selectView("tickets");
                  openTicket(ticketId);
                }}
                onTrackOrder={(target) => setTrackingTarget(target)}
                onRefreshDashboard={() => void load()}
              />
            </SupportErrorBoundary>
          ) : viewMode === "calls" ? (
            <SupportErrorBoundary fallbackTitle="Call Schedule view failed to render">
              <ScheduledCallsView
                canManage={canManage}
                isAdmin={hasAdminRole}
                onOpenTicket={(ticketId) => {
                  selectView("tickets");
                  openTicket(ticketId);
                }}
                onRefreshDashboard={() => void load()}
              />
            </SupportErrorBoundary>
          ) : viewMode === "security" && canManage ? (
            <SupportErrorBoundary fallbackTitle="Security Monitor view failed to render">
              <SecurityMonitorView
                isAdmin={hasAdminRole}
                onOpenTicket={(ticketId) => {
                  selectView("tickets");
                  openTicket(ticketId);
                }}
                onRefreshDashboard={() => void load()}
              />
            </SupportErrorBoundary>
          ) : viewMode === "ai" && canManage ? (
            <SupportErrorBoundary fallbackTitle="AI & RAG view failed to render">
              <SupportAiKnowledgeView
                isAdmin={hasAdminRole}
                knowledgeSummary={data.aiKnowledgeSummary}
                onOpenTicket={(ticketId) => {
                  selectView("tickets");
                  openTicket(ticketId);
                }}
                onRefreshDashboard={() => void load()}
              />
            </SupportErrorBoundary>
          ) : viewMode === "insights" && canManage ? (
            <SupportErrorBoundary fallbackTitle="Insights view failed to render">
              <SupportInsightsView
                insights={insights}
                loading={insightsLoading}
                days={insightsDays}
                onChangeDays={(d) => {
                  setInsightsDays(d);
                  void loadInsights(d);
                }}
                onRefresh={() => void loadInsights(insightsDays)}
                onBack={() => selectView("tickets")}
              />
            </SupportErrorBoundary>
          ) : viewMode === "settings" && canManage ? (
            <SupportErrorBoundary fallbackTitle="Settings view failed to render">
              <SupportSettingsView
                data={data}
                isAdmin={hasAdminRole}
                userRole={userRole}
                busy={busy}
                ticketPlural={ticketPlural}
                onBack={() => selectView("tickets")}
                onAct={(action, b) => act(action, b)}
                onRefresh={async () => {
                  await load();
                }}
                onError={setError}
                onNotice={setNotice}
              />
            </SupportErrorBoundary>
          ) : viewMode === "logs" && canManage ? (
            <SupportErrorBoundary fallbackTitle="Activity log failed to render">
              <SupportLogsView
                logs={logs}
                logsLoading={logsLoading}
                onRefresh={() => void loadLogs()}
                onBack={() => selectView("tickets")}
              />
            </SupportErrorBoundary>
          ) : viewMode === "users" && hasAdminRole ? (
            <SupportErrorBoundary fallbackTitle="User management failed to render">
              <AdminUsers currentUserId={userId} />
            </SupportErrorBoundary>
          ) : (
            /* VIEW: AI-FIRST AUTONOMOUS TICKET INBOX */
            <>
              {/* AI Autopilot Top Bar */}
              <div className="panel p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {queueTabs.map((qt) => {
                    const isActive = queue === qt.key;
                    return (
                      <button
                        key={qt.key}
                        type="button"
                        onClick={() => {
                          setQueue(qt.key);
                          setPage(1);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          isActive
                            ? "border-primary bg-primary text-primary-foreground shadow-xs"
                            : "border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
                        }`}
                      >
                        <span>{qt.label}</span>
                        {qt.count !== undefined && (
                          <span
                            className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono font-bold ${
                              isActive
                                ? "bg-white/20 text-primary-foreground"
                                : qt.tone === "red"
                                  ? "bg-destructive/15 text-destructive"
                                  : qt.tone === "green"
                                    ? "bg-success/15 text-success"
                                    : "bg-card text-foreground"
                            }`}
                          >
                            {qt.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter by channel"
                    value={channelFilter}
                    onChange={(e) => {
                      setChannelFilter(e.target.value as "all" | "email" | "instagram" | "facebook");
                      setPage(1);
                    }}
                    className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground outline-none focus:border-ring cursor-pointer"
                  >
                    {channelTabs.map((ch) => (
                      <option key={ch.key} value={ch.key}>
                        {ch.key === "all" ? "All Channels" : ch.label}
                        {Number(ch.count || 0) > 0 ? ` (${ch.count})` : ""}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Sort queries"
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(
                        e.target.value as
                          | "newest"
                          | "oldest"
                          | "needs_reply"
                          | "updated"
                          | "fifo"
                          | "sla"
                          | "ticket_desc"
                          | "ticket_asc",
                      );
                      setPage(1);
                    }}
                    className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground outline-none focus:border-ring cursor-pointer"
                  >
                    <option value="newest">Sort: Newest Message</option>
                    <option value="needs_reply">Sort: Needs Reply First</option>
                    <option value="oldest">Sort: Oldest Message</option>
                    <option value="updated">Sort: Recently Updated</option>
                    <option value="fifo">Sort: Open Longest (FIFO)</option>
                    <option value="sla">Sort: SLA Urgency</option>
                    <option value="ticket_desc">Sort: Ticket # High → Low</option>
                    <option value="ticket_asc">Sort: Ticket # Low → High</option>
                  </select>

                  {canManage && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void act("ai_batch_triage")}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      <Sparkles size={12} /> Auto-Answer Batch (AI)
                    </Button>
                  )}

                  <button
                    type="button"
                    title={
                      listLayout === "grid" ? "Switch to table view" : "Switch to card view"
                    }
                    aria-label={
                      listLayout === "grid" ? "Switch to table view" : "Switch to card view"
                    }
                    onClick={() => setListLayout((l) => (l === "grid" ? "list" : "grid"))}
                    className="flex size-7 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition hover:border-primary/40 hover:text-foreground cursor-pointer"
                  >
                    {listLayout === "grid" ? <Rows3 size={13} /> : <LayoutGrid size={13} />}
                  </button>
                </div>
              </div>

              {/* Ticket Canvas: Loading / Empty / Excel Review Table / Simplified Cards */}
              {!loaded ? (
                <div className="panel py-20 flex flex-col items-center justify-center text-center text-muted-foreground gap-3">
                  <div className="size-7 rounded-full border-2 border-border border-t-primary animate-spin" />
                  <p className="text-xs">Loading support queries…</p>
                </div>
              ) : filtered.length === 0 ? (
                <div className="panel py-20 px-6 flex flex-col items-center justify-center text-center gap-2">
                  <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground mb-2">
                    <Mail size={22} />
                  </div>
                  <h2 className="text-base font-semibold text-foreground">
                    {search ? "No matching queries" : "Inbox is clear"}
                  </h2>
                  <p className="text-xs text-muted-foreground max-w-sm">
                    {search
                      ? "Try clearing your search or switching channels."
                      : "Customer emails, Instagram DMs, and Facebook messages will appear here."}
                  </p>
                </div>
              ) : listLayout === "list" ? (
                <ExcelReviewTable
                  rows={filtered}
                  columns={excelColumns}
                  rowKey={(t) => t.id}
                  storageKey="satmi_support_review"
                  defaultRowHeight={46}
                  defaultRowHeightMode="autofit"
                  onRowClick={(t) => openTicket(t.id)}
                  isRowSelected={(t) => selected === t.id || selectedTickets.includes(t.id)}
                  toolbarExtra={
                    !approvalModeEnabled ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-[11px] font-semibold text-success">
                        <Sparkles size={11} />
                        Auto-Send ON (Confidence ≥ {confidenceThresholdPercent}%
                        {!envLiveOutboundEnabled ? " · Env Gate Held" : ""})
                      </span>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">
                        Approval Mode ON · Drag column/row edges to resize
                      </span>
                    )
                  }
                />
              ) : (
                /* SIMPLIFIED UNIFORM CARDS */
                <div className={`grid ${gridColsClass} gap-3 items-stretch`}>
                  {masonryColumns.flat().map((t) => {
                    const isChecked = selectedTickets.includes(t.id);
                    const isSelected = selected === t.id;
                    const cleanQuery = cleanTicketPreviewText(
                      String(t.customer_last_body || t.excerpt || ""),
                      t.subject || `Inquiry from ${t.external_username || t.customer_name || t.customer_email}`,
                    );
                    const statusStyle = getStatusBadgeStyle(t.status);
                    const channelBadge = getChannelBadge(t.channel);

                    return (
                      <div
                        key={t.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => openTicket(t.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openTicket(t.id);
                          }
                        }}
                        className={`group panel p-3.5 flex flex-col justify-between gap-2.5 text-left transition cursor-pointer hover:border-primary/45 ${
                          isSelected || isChecked ? "ring-2 ring-primary border-primary" : ""
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                              {canManage && (
                                <input
                                  type="checkbox"
                                  aria-label={`Select ticket #${String(t.ticket_number).padStart(4, "0")}`}
                                  checked={isChecked}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={() => toggleTicketSelection(t.id)}
                                  className="size-3.5 rounded border-input accent-primary cursor-pointer mr-0.5"
                                />
                              )}
                              <span className={`size-2 rounded-full ${channelBadge.dotClass}`} />
                              {channelBadge.shortLabel} · #{String(t.ticket_number).padStart(4, "0")}
                            </span>
                            {t.ai_reply_body ? (
                              <span className="rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-bold text-success">
                                Proposed{t.ai_confidence != null ? ` · ${Math.round(Number(t.ai_confidence) * 100)}%` : ""}
                              </span>
                            ) : t.ai_status === "needs_human_action" || t.ai_status === "needs_admin_input" ? (
                              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                                Needs Human
                              </span>
                            ) : (
                              <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusStyle.badge}`}>
                                {statusStyle.label}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-bold text-foreground truncate">
                              {t.external_username || t.customer_name || t.customer_email}
                            </p>
                            <span className="text-[10px] text-muted-foreground shrink-0">
                              {formatShortDate(String(t.last_message_at || t.customer_last_at || t.updated_at))}
                            </span>
                          </div>

                          <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                            {cleanQuery}
                          </p>
                          {(t.next_call_id || t.next_call_at) && (() => {
                            const hasTime = Boolean(t.next_call_at);
                            const ct = describeCallTiming(t.next_call_at);
                            return (
                              <span
                                title={String(t.next_call_reason || "Scheduled customer call")}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  !hasTime
                                    ? "border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300"
                                    : ct.tone === "overdue"
                                      ? "border-destructive/40 bg-destructive/15 text-destructive"
                                      : ct.tone === "soon"
                                        ? "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                        : "border-primary/35 bg-primary/10 text-primary"
                                }`}
                              >
                                <PhoneCall size={9} />{" "}
                                {hasTime
                                  ? `Call: ${ct.shortLabel} (${ct.relativeLabel})`
                                  : "Callback Scheduled"}
                              </span>
                            );
                          })()}
                          {Number(t.ai_total_tokens || 0) > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono text-amber-700 dark:text-amber-300">
                              <Coins size={9} />
                              {formatTokensCompact(Number(t.ai_total_tokens))} tok ·{" "}
                              {formatCostUsd(Number(t.ai_total_cost_usd || 0))}
                            </span>
                          )}
                        </div>

                        <div className="pt-2 border-t border-border/50 flex items-center justify-between gap-2 text-[11px]">
                          {t.order_tracking_id || t.order_code ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTrackingTarget({
                                    awb: String(t.order_tracking_id || ""),
                                    orderId: t.order_id ? Number(t.order_id) : null,
                                    orderCode: String(t.order_code || ""),
                                    ticketId: t.id,
                                    courier: String(t.order_courier || ""),
                                    trackingUrl: String(t.order_tracking_url || ""),
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
                              >
                                <Truck size={10} /> {t.order_tracking_id || t.order_code}
                              </button>
                              {t.order_tracking_url && (
                                <a
                                  href={t.order_tracking_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Open courier tracking page"
                                  className="inline-flex items-center justify-center rounded-full border border-border bg-background/60 p-1 text-muted-foreground hover:text-primary hover:border-primary/40 transition"
                                >
                                  <ExternalLink size={10} />
                                </a>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground truncate">
                              {t.ai_reply_body ? "AI reply ready" : "Click to open"}
                            </span>
                          )}
                          <span className="font-semibold text-primary group-hover:underline shrink-0">
                            Open →
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Clean Bottom Pagination */}
              {data.totalPages > 1 && (
                <div className="flex items-center justify-center gap-3 pt-2 text-xs text-muted-foreground">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 px-3 text-xs"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </Button>
                  <span className="font-mono text-xs">
                    Page {page} of {data.totalPages} ({data.total})
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 px-3 text-xs"
                    disabled={page >= data.totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </main>
      )}

      {/* IN-SHELL TICKET CHAT WORKSPACE (keeps SupportTopBar visible) */}
      {inTicketWorkspace && ticket && (
        <div
          className="flex-1 min-h-0 bg-background text-foreground flex flex-col overflow-hidden"
          aria-label={ticket.subject}
        >
          {/* Top Header */}
          <header className="shrink-0 border-b border-border bg-card px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
              <Button
                variant="secondary"
                size="sm"
                onClick={closeTicket}
                className="h-8 px-2.5 text-xs shrink-0"
              >
                <ArrowLeft size={14} /> Back
              </Button>

              {(() => {
                const ch = getChannelBadge(ticket.channel);
                return (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold shrink-0 ${ch.className}`}
                  >
                    <span className={`size-1.5 rounded-full ${ch.dotClass}`} />
                    {ch.shortLabel}
                  </span>
                );
              })()}

              <div className="min-w-0 max-w-md mr-1">
                <h2 className="truncate text-sm sm:text-base font-bold text-foreground leading-tight">
                  {activeCustomer.name ||
                    ticket.external_username ||
                    ticket.customer_name ||
                    ticket.customer_email}
                </h2>
                <p className="truncate text-[11px] text-muted-foreground">
                  #{String(ticket.ticket_number).padStart(4, "0")} · {ticket.subject}
                </p>
              </div>

              <select
                aria-label="Status"
                disabled={busy}
                value={ticket.status}
                onChange={(event) => void act("status", { status: event.target.value })}
                className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground capitalize outline-none focus:border-ring"
              >
                {["open", "in_progress", "waiting", "escalated", "resolved"].map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll("_", " ")}
                  </option>
                ))}
              </select>

              {canManage ? (
                <select
                  aria-label="Assignee"
                  disabled={busy}
                  value={ticket.assignee_id || ""}
                  onChange={(event) => void act("assign", { agentId: event.target.value })}
                  className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground outline-none focus:border-ring"
                >
                  <option value="">Unassigned</option>
                  {availableAgents.map((agent) => (
                    <option key={agent.user_id} value={agent.user_id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-[11px] font-medium text-foreground">
                  <UserCheck size={12} className="text-primary" />
                  {data.agents.find((a) => a.user_id === ticket.assignee_id)?.name || userLabel}
                </span>
              )}
            </div>

            {/* Top-Right: SLA + Priority + Notes + Escalate + Remove (manager only) */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {(() => {
                const sla = evaluateSlaState({
                  ...ticket,
                  last_direction: chatMessages[chatMessages.length - 1]?.direction || "inbound",
                });
                if (sla.state !== "breached" && sla.state !== "due_soon") return null;
                return (
                  <span
                    className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-bold ${
                      sla.state === "breached"
                        ? "bg-destructive/15 text-destructive border border-destructive/30"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                    }`}
                  >
                    <Clock size={12} /> {sla.label}
                  </span>
                );
              })()}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hidden sm:inline">
                  Priority
                </span>
                <select
                  aria-label="Priority"
                  disabled={busy}
                  value={ticket.priority}
                  onChange={(event) => void act("priority", { priority: event.target.value })}
                  className={`h-8 rounded-full px-3 text-xs font-semibold capitalize outline-none cursor-pointer ${getPriorityBadgeStyle(
                    ticket.priority
                  )}`}
                >
                  {["low", "normal", "high", "urgent"].map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => {
                  setNotesPanelOpen((prev) => {
                    if (typeof window !== "undefined" && window.innerWidth < 1024) {
                      return !prev;
                    }
                    return true;
                  });
                  setTimeout(() => noteInputRef.current?.focus(), 60);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition cursor-pointer"
              >
                <StickyNote size={13} />
                <span>Notes</span>
                <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono">
                  {internalNotes.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setDetailsSidebarOpen((prev) => !prev);
                  setNotesPanelOpen(true);
                }}
                title={detailsSidebarOpen ? "Hide customer & notes panel" : "Show customer & notes panel"}
                className="hidden lg:inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted transition cursor-pointer"
              >
                {detailsSidebarOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                <span>Details</span>
              </button>

              <Button
                variant="secondary"
                size="sm"
                className="h-8 px-2.5 text-xs"
                disabled={busy}
                onClick={async () => {
                  const response = await requestEntry(`Escalate ${ticketSingular.toLowerCase()}`, [
                    { name: "reason", label: "Escalation reason" },
                  ]);
                  if (response?.reason) void act("escalate", { reason: response.reason });
                }}
              >
                <ArrowUpRight size={14} /> <span className="hidden sm:inline">Escalate</span>
              </Button>

              {canManage && (
                <button
                  type="button"
                  title={`Remove ${ticketSingular.toLowerCase()}`}
                  aria-label={`Remove ${ticketSingular.toLowerCase()}`}
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`Permanently remove this ${ticketSingular.toLowerCase()} from the dashboard?`)) {
                      void act("delete_ticket");
                    }
                  }}
                  className="flex size-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive transition cursor-pointer disabled:opacity-40"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </header>

          {/* Scheduled Call Banner (or Admin Cancelled-Callback Notice) for this Ticket */}
          {(() => {
            const allTicketCalls = (data.scheduledCalls || []) as ScheduledCallItem[];
            const ticketCalls = allTicketCalls.filter((c) => c.status === "scheduled");
            const nextCall = ticketCalls[0];
            if (nextCall) {
              const hasTime = Boolean(nextCall.scheduledAt);
              const ct = describeCallTiming(nextCall.scheduledAt);
              const bannerCls = !hasTime
                ? "border-purple-500/40 bg-purple-500/10 text-foreground"
                : ct.tone === "overdue"
                  ? "border-destructive/40 bg-destructive/10 text-destructive"
                  : ct.tone === "soon"
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200"
                    : "border-primary/35 bg-primary/10 text-foreground";
              return (
                <div className="shrink-0 px-4 sm:px-6 pt-2.5 bg-muted/20 dark:bg-background">
                  <div
                    data-testid="ticket-scheduled-call-banner"
                    className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2 text-xs ${bannerCls}`}
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <PhoneCall size={14} className="shrink-0" />
                      <strong className="font-bold">
                        {hasTime
                          ? `Call Scheduled: ${ct.shortLabel}`
                          : "Callback Scheduled"}
                      </strong>
                      {hasTime && (
                        <span className="rounded-full bg-card/85 px-2 py-0.5 text-[10px] font-semibold text-foreground">
                          {`${ct.relativeLabel} · ${nextCall.durationMinutes}m`}
                        </span>
                      )}
                      {nextCall.source === "ai_detected" && (
                        <span className="inline-flex items-center gap-0.5 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                          <Sparkles size={9} /> AI Scheduled
                        </span>
                      )}
                      {nextCall.customerPhone && (
                        <a
                          href={`tel:${nextCall.customerPhone.replace(/[^\d+]/g, "")}`}
                          className="font-mono text-[11px] font-semibold underline"
                        >
                          {nextCall.customerPhone}
                        </a>
                      )}
                      {nextCall.reason && (
                        <span className="text-[11px] opacity-90 truncate max-w-[340px]">
                          — {nextCall.reason}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void act("update_scheduled_call", {
                            callId: nextCall.id,
                            status: "completed",
                          })
                        }
                        className="h-6 px-2.5 text-[11px] bg-success hover:bg-success/90 border-success text-white"
                      >
                        <CheckCircle2 size={11} /> Mark Done
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => setCancelCallTarget(nextCall)}
                        data-testid="banner-cancel-call-btn"
                        className="h-6 px-2 text-[11px] text-destructive hover:bg-destructive/10"
                      >
                        <PhoneOff size={11} /> Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setSelected("");
                          selectView("calls");
                        }}
                        className="h-6 px-2.5 text-[11px]"
                      >
                        <CalendarClock size={11} /> All Calls
                      </Button>
                    </div>
                  </div>
                </div>
              );
            }

            const recentCancelled = canManage
              ? allTicketCalls.find((c) => c.status === "cancelled")
              : null;
            if (!recentCancelled) return null;
            return (
              <div className="shrink-0 px-4 sm:px-6 pt-2.5 bg-muted/20 dark:bg-background">
                <div
                  data-testid="ticket-cancelled-call-admin-banner"
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-destructive/35 bg-destructive/[0.06] px-3.5 py-2 text-xs text-foreground"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <ShieldAlert size={14} className="shrink-0 text-destructive" />
                    <strong className="font-bold text-destructive">
                      Callback Cancelled by {recentCancelled.cancelledByName || "Support Agent"}
                    </strong>
                    {recentCancelled.cancelledAt && (
                      <span className="text-[10px] text-muted-foreground">
                        ({formatCallDateTime(recentCancelled.cancelledAt)})
                      </span>
                    )}
                    <span className="text-xs text-foreground">
                      — Reason: &ldquo;{recentCancelled.cancelReason || "No reason recorded"}&rdquo;
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSelected("");
                      selectView("calls");
                    }}
                    className="h-6 px-2.5 text-[11px] shrink-0"
                  >
                    <CalendarClock size={11} /> Call Schedule
                  </Button>
                </div>
              </div>
            );
          })()}

          {/* Soft Collision & Live Presence Banner */}
          {(liveViewers.length > 0 || staleVersion) && (
            <div className="shrink-0 px-4 sm:px-6 pt-2.5 space-y-2 bg-muted/20 dark:bg-background">
              <div
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2 text-xs font-medium ${
                  staleVersion
                    ? "border-destructive/35 bg-destructive/10 text-destructive"
                    : "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                }`}
                role="status"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>
                    {staleVersion
                      ? "This ticket was updated by another teammate while you had it open."
                      : `${liveViewers.map((v) => v.name).join(", ")} ${
                          liveViewers.length === 1 ? "is" : "are"
                        } also viewing this ticket.`}
                  </span>
                </div>
                {staleVersion && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() => void load()}
                  >
                    <RefreshCw size={11} /> Refresh thread
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* In-Workspace Error / Notice */}
          {(error || notice) && (
            <div className="shrink-0 px-4 sm:px-6 pt-3 space-y-2 bg-muted/20 dark:bg-background">
              {error && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-xs font-medium text-destructive"
                  role="alert"
                >
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={() => setError("")}
                    className="rounded-md border border-destructive/30 px-2 py-0.5 text-[11px] font-semibold hover:bg-destructive/15"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {notice && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/10 px-4 py-2 text-xs font-medium text-success"
                  role="status"
                >
                  <span>{notice}</span>
                  <button
                    type="button"
                    onClick={() => setNotice("")}
                    className="rounded-md border border-success/30 px-2 py-0.5 text-[11px] font-semibold hover:bg-success/15"
                  >
                    OK
                  </button>
                </div>
              )}
            </div>
          )}

          {/* AI Assistant, 10,000-Token Rolling Compactor & Admin Clarification -> Rephrase -> Memory Card */}
          <TicketAiAssistantCard
            key={String(ticket.id)}
            ticket={{
              id: String(ticket.id),
              channel: String(ticket.channel || "email"),
              customer_name: String(ticket.customer_name || ""),
              customer_email: String(ticket.customer_email || ""),
              external_username: String(ticket.external_username || ""),
              subject: String(ticket.subject || ""),
              ai_status: String(ticket.ai_status || "idle"),
              ai_confidence: ticket.ai_confidence as number | string | null,
              ai_summary: String(ticket.ai_summary || ""),
              ai_summary_tokens: Number(ticket.ai_summary_tokens || 0),
              ai_pinned_facts: ticket.ai_pinned_facts as Record<string, unknown> | string | null,
            }}
            escalations={(data.aiEscalations || []) as AiEscalationItem[]}
            threadTokenEstimate={Number(data.aiThreadTokenEstimate || 0)}
            chatTokenTotals={data.aiChatTokenTotals}
            chatTokenLogs={data.aiChatTokenLogs || []}
            compactionThreshold={Number(data.aiSettings?.compactionTokenThreshold || 10000)}
            approvalModeEnabled={approvalModeEnabled}
            isAdmin={hasAdminRole}
            latestInboundText={visibleEmailBody(
              [...chatMessages]
                .reverse()
                .find((m) => m.direction === "inbound")?.body ||
                String(ticket.subject || ""),
            )}
            onLoadIntoComposer={(rephrasedBody) =>
              setCraftedReply({
                reply: rephrasedBody,
                summary: "Rephrased by Satmi AI — verify and approve below to send.",
                reasoning: "",
                tokens: 0,
                costUsd: 0,
                source: "ai_draft",
              })
            }
            onRefreshTicket={async () => {
              await load();
            }}
          />

          {/* Split Body */}
          <div
            className={`flex-1 min-h-0 grid grid-cols-1 overflow-hidden ${
              detailsSidebarOpen ? "lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px]" : ""
            }`}
          >
            {/* LEFT/CENTER: CHAT THREAD + COMPOSER */}
            <section className="min-w-0 min-h-0 flex flex-col bg-muted/20 dark:bg-background overflow-hidden">
              <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 space-y-3">
                {Array.isArray(data.customerHistory) && data.customerHistory.length > 0 && (() => {
                  const historyThreads = data.customerHistory;
                  const totalPastMessages = historyThreads.reduce(
                    (sum, th) => sum + (th.messages?.length || 0),
                    0,
                  );
                  return (
                    <div
                      data-testid="past-customer-history"
                      className="rounded-2xl border border-border bg-card/85 shadow-xs overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setPastHistoryOpen((v) => !v)}
                        className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-muted/40 transition cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <History size={14} className="shrink-0 text-primary" />
                          <span className="text-xs font-semibold text-foreground truncate">
                            Previous Mail &amp; Conversations ({historyThreads.length} thread
                            {historyThreads.length === 1 ? "" : "s"}
                            {totalPastMessages > 0 ? ` · ${totalPastMessages} messages` : ""})
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary shrink-0">
                          {pastHistoryOpen ? "Hide history" : "Show full history"}
                          {pastHistoryOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </span>
                      </button>

                      {pastHistoryOpen && (
                        <div className="border-t border-border divide-y divide-border max-h-96 overflow-y-auto bg-muted/15">
                          {historyThreads.map((th) => {
                            const st = getStatusBadgeStyle(th.status);
                            return (
                              <div key={th.id} className="px-4 py-3 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                                    <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                                      #{String(th.ticket_number).padStart(4, "0")}
                                    </span>
                                    <strong className="text-xs font-semibold text-foreground truncate max-w-[360px]">
                                      {th.subject}
                                    </strong>
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.badge}`}
                                    >
                                      {st.label}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <time className="text-[10px] text-muted-foreground">
                                      {formatShortDate(th.updated_at || th.created_at)}
                                    </time>
                                    {th.canOpen && (
                                      <button
                                        type="button"
                                        onClick={() => openTicket(th.id)}
                                        className="inline-flex items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground transition cursor-pointer"
                                      >
                                        Open <ArrowUpRight size={10} />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {th.messages.length > 0 ? (
                                  <div className="space-y-1.5 pl-2 border-l-2 border-border/80">
                                    {th.messages.map((pm) => {
                                      const pmOutbound = pm.direction === "outbound";
                                      const preview = visibleEmailBody(pm.body || "");
                                      return (
                                        <div
                                          key={pm.id}
                                          className={`rounded-xl border px-3 py-2 text-xs ${
                                            pmOutbound
                                              ? "border-primary/25 bg-primary/5"
                                              : "border-border bg-card"
                                          }`}
                                        >
                                          <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground mb-1">
                                            <span className="font-semibold text-foreground truncate">
                                              {pmOutbound
                                                ? `Satmi Support (Sent) · ${pm.sender || data.connection.email}`
                                                : pm.sender || activeCustomer.name || "Customer"}
                                            </span>
                                            <time className="shrink-0">
                                              {formatShortDate(pm.created_at)}
                                            </time>
                                          </div>
                                          <p className="text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap break-words">
                                            {preview || "(Empty message)"}
                                          </p>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <p className="text-[11px] text-muted-foreground pl-2">
                                    No messages archived in this thread.
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {chatMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-muted-foreground py-12 gap-2">
                    <MessageSquare size={26} className="opacity-40" />
                    <p className="text-xs">No conversation messages yet.</p>
                  </div>
                ) : (
                  chatMessages.map((m) => {
                    const isOutbound = m.direction === "outbound";
                    return (
                      <div
                        key={m.id}
                        className={`flex w-full ${isOutbound ? "justify-end" : "justify-start"}`}
                      >
                        <article
                          className={`max-w-[84%] sm:max-w-[70%] rounded-2xl border px-4 py-3 text-sm shadow-xs ${
                            isOutbound
                              ? "rounded-tr-sm border-primary/30 bg-primary/10 dark:bg-primary/15 text-foreground"
                              : "rounded-tl-sm border-border bg-card text-card-foreground"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground mb-1.5">
                            <strong className="font-semibold text-foreground truncate">
                              {isOutbound
                                ? `Satmi Support · ${m.sender || data.connection.email}`
                                : activeCustomer.name ||
                                  ticket.external_username ||
                                  ticket.customer_name ||
                                  m.sender ||
                                  "Customer"}
                            </strong>
                            <div className="flex items-center gap-2 shrink-0">
                              {m.token_usage && m.token_usage.totalTokens > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const chatLogs = (data.aiChatTokenLogs || []) as InspectableTokenLog[];
                                    const matchedId =
                                      m.token_usage?.id ||
                                      chatLogs.find((l) => l.messageId === m.id)?.id ||
                                      chatLogs[0]?.id ||
                                      null;
                                    setTokenInspectModal({
                                      title: `AI Response Breakdown · #${String(ticket.ticket_number).padStart(4, "0")}`,
                                      logs: chatLogs.length
                                        ? chatLogs
                                        : [
                                            {
                                              id: m.token_usage?.id || `msg_${m.id}`,
                                              messageId: m.id,
                                              operationType: m.token_usage?.operationType || "triage",
                                              provider: m.token_usage?.provider || "ai",
                                              model: m.token_usage?.model || "ai",
                                              inputTokens: m.token_usage?.inputTokens || 0,
                                              outputTokens: m.token_usage?.outputTokens || 0,
                                              totalTokens: m.token_usage?.totalTokens || 0,
                                              estimatedCostUsd: m.token_usage?.estimatedCostUsd || 0,
                                              details: m.token_usage?.details || {},
                                              createdAt: m.token_usage?.createdAt || m.created_at,
                                            },
                                          ],
                                      initialLogId: matchedId,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition cursor-pointer"
                                  title="Click to inspect full AI context fed, AI memory, reasoning & token cost"
                                >
                                  <Coins size={9} />
                                  {formatTokensCompact(m.token_usage.totalTokens)} tok ·{" "}
                                  {formatCostUsd(m.token_usage.estimatedCostUsd)}
                                  <Eye size={9} />
                                </button>
                              )}
                              <time className="text-[10px]">{formatShortDate(m.created_at)}</time>
                              {isOutbound && (
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                    m.delivery_status === "sent"
                                      ? "bg-success/15 text-success"
                                      : m.delivery_status === "failed"
                                        ? "bg-destructive/15 text-destructive"
                                        : "bg-muted text-muted-foreground"
                                  }`}
                                >
                                  {m.delivery_status === "sent"
                                    ? "Sent"
                                    : m.delivery_status === "failed"
                                      ? "Failed"
                                      : m.delivery_status === "ai_draft"
                                        ? "AI Draft (Safe Mode · Not Sent)"
                                        : "Queued"}
                                </span>
                              )}
                            </div>
                          </div>

                          {(() => {
                            const { visible, quoted, isForwarded } = splitEmailBody(m.body || "");
                            const { cleanBody, urls: legacyUrls } = extractLegacyAttachmentUrls(visible);
                            const structuredAtts = dedupedAttachmentsByMessageId.get(m.id) || [];
                            const quotedExpanded = Boolean(expandedQuotedIds[m.id]);
                            return (
                              <>
                                {cleanBody && (
                                  <div className="text-sm leading-relaxed text-foreground whitespace-pre-wrap break-words">
                                    {cleanBody}
                                  </div>
                                )}

                                {quoted && (
                                  <div className="mt-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedQuotedIds((prev) => ({
                                          ...prev,
                                          [m.id]: !prev[m.id],
                                        }))
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                                      title={
                                        quotedExpanded
                                          ? "Hide quoted email history"
                                          : "Show quoted email history"
                                      }
                                    >
                                      <span className="font-mono tracking-widest leading-none">···</span>
                                      <span>
                                        {quotedExpanded
                                          ? isForwarded
                                            ? "Hide forwarded message"
                                            : "Hide quoted thread"
                                          : isForwarded
                                            ? "Show forwarded message"
                                            : "Show quoted thread"}
                                      </span>
                                    </button>
                                    {quotedExpanded && (
                                      <div className="mt-2 rounded-lg border border-border/80 border-l-2 border-l-muted-foreground/50 bg-muted/35 px-3 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
                                        {quoted}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {m.delivery_status === "ai_draft" && (
                                  <div className="mt-2.5 flex flex-wrap items-center gap-2 pt-2 border-t border-primary/20">
                                    <Button
                                      variant="primary"
                                      size="sm"
                                      className="h-7 px-2.5 text-xs"
                                      disabled={busy}
                                      onClick={() =>
                                        setCraftedReply({
                                          reply: visibleEmailBody(m.body),
                                          summary: "Loaded Satmi AI Draft — verify below and approve to send.",
                                          reasoning: "",
                                          tokens: Number(m.token_usage?.totalTokens || 0),
                                          costUsd: Number(m.token_usage?.estimatedCostUsd || 0),
                                          source: "ai_draft",
                                        })
                                      }
                                    >
                                      <Sparkles size={12} /> Review &amp; Approve Draft
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      className="h-7 px-2.5 text-xs text-destructive border-destructive/35 hover:bg-destructive/10"
                                      disabled={busy}
                                      onClick={() => {
                                        const lastIn = [...chatMessages]
                                          .reverse()
                                          .find((msg) => msg.direction === "inbound");
                                        setDeclineTarget({
                                          id: String(ticket.id),
                                          ticketNumber: Number(ticket.ticket_number),
                                          channel: String(ticket.channel || "email"),
                                          customerLabel: String(
                                            activeCustomer.name ||
                                              ticket.external_username ||
                                              ticket.customer_name ||
                                              ticket.customer_email ||
                                              "",
                                          ),
                                          customerQuery: cleanTicketPreviewText(
                                            String(lastIn?.body || ticket.subject || ""),
                                            String(ticket.subject || ""),
                                          ),
                                          proposedReply: visibleEmailBody(m.body || ""),
                                          version: Number(ticket.version),
                                        });
                                      }}
                                    >
                                      <XCircle size={12} /> Decline &amp; Paraphrase Reply
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      className="h-7 px-2.5 text-xs"
                                      disabled={busy}
                                      onClick={() => void act("ai_discard_draft")}
                                    >
                                      Discard AI Draft
                                    </Button>
                                  </div>
                                )}

                                {(structuredAtts.length > 0 || legacyUrls.length > 0) && (
                                  <div className="mt-2.5 space-y-2">
                                    {/* Inline Image Attachments */}
                                    <div className="flex flex-wrap gap-2">
                                      {structuredAtts
                                        .filter((a) => isImageAttachment(a))
                                        .map((a) => {
                                          const inlineSrc =
                                            "/api/support/attachment?" +
                                            new URLSearchParams({
                                              message: m.id,
                                              attachment: a.attachmentId,
                                              inline: "1",
                                            });
                                          const downloadSrc =
                                            "/api/support/attachment?" +
                                            new URLSearchParams({
                                              message: m.id,
                                              attachment: a.attachmentId,
                                            });
                                          return (
                                            <div
                                              key={a.attachmentId}
                                              className="group relative overflow-hidden rounded-xl border border-border bg-background/80"
                                            >
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setLightboxImage({
                                                      src: inlineSrc,
                                                      name: a.name,
                                                      downloadUrl: downloadSrc,
                                                    })
                                                  }
                                                  className="block cursor-zoom-in"
                                                  title={`Preview ${a.name}`}
                                                  aria-label={`Preview ${a.name}`}
                                                >
                                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                                  <img
                                                    src={inlineSrc}
                                                    alt=""
                                                    loading="lazy"
                                                    className="max-h-56 max-w-[260px] object-cover transition group-hover:opacity-95"
                                                  />
                                                </button>
                                              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] bg-card/90 border-t border-border">
                                                <span className="truncate max-w-[160px] font-medium text-foreground">
                                                  {a.name}
                                                </span>
                                                <a
                                                  href={downloadSrc}
                                                  download={a.name}
                                                  className="inline-flex items-center gap-1 text-primary hover:underline shrink-0"
                                                  title={`Download ${a.name}`}
                                                >
                                                  <Download size={11} />
                                                </a>
                                              </div>
                                            </div>
                                          );
                                        })}

                                      {legacyUrls.map((url, idx) => (
                                        <div
                                          key={`${m.id}-legacy-${idx}`}
                                          className="group relative overflow-hidden rounded-xl border border-border bg-background/80"
                                        >
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setLightboxImage({
                                                src: url,
                                                name: `Attachment ${idx + 1}`,
                                                downloadUrl: url,
                                              })
                                            }
                                            className="block cursor-zoom-in"
                                          >
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                              src={url}
                                              alt={`Attachment ${idx + 1}`}
                                              loading="lazy"
                                              className="max-h-56 max-w-[260px] object-cover"
                                            />
                                          </button>
                                          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] bg-card/90 border-t border-border">
                                            <span className="font-medium text-foreground">Media {idx + 1}</span>
                                            <a
                                              href={url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="inline-flex items-center gap-1 text-primary hover:underline"
                                            >
                                              <ExternalLink size={11} />
                                            </a>
                                          </div>
                                        </div>
                                      ))}
                                    </div>

                                    {/* Non-Image File Attachments (PDF, Docs, Audio, Video, etc.) */}
                                    <div className="flex flex-wrap gap-2">
                                      {structuredAtts
                                        .filter((a) => !isImageAttachment(a))
                                        .map((a) => {
                                          const downloadSrc =
                                            "/api/support/attachment?" +
                                            new URLSearchParams({
                                              message: m.id,
                                              attachment: a.attachmentId,
                                            });
                                          const inlineSrc =
                                            "/api/support/attachment?" +
                                            new URLSearchParams({
                                              message: m.id,
                                              attachment: a.attachmentId,
                                              inline: "1",
                                            });
                                          const canInlineOpen = isPdfAttachment(a);
                                          return (
                                            <div
                                              key={a.attachmentId}
                                              className="inline-flex items-center gap-2 rounded-xl border border-border bg-background/90 px-3 py-2 text-xs font-medium text-foreground"
                                            >
                                              <FileText size={15} className="text-primary shrink-0" />
                                              <div className="min-w-0">
                                                <p className="truncate max-w-[180px] font-medium">
                                                  {a.name}
                                                </p>
                                                {typeof a.size === "number" && a.size > 0 && (
                                                  <p className="text-[10px] text-muted-foreground">
                                                    {formatBytes(a.size)}
                                                  </p>
                                                )}
                                              </div>
                                              <div className="flex items-center gap-1 ml-1">
                                                {canInlineOpen && (
                                                  <a
                                                    href={inlineSrc}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition"
                                                    title="Open in new tab"
                                                  >
                                                    <ExternalLink size={13} />
                                                  </a>
                                                )}
                                                <a
                                                  href={downloadSrc}
                                                  download={a.name}
                                                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-primary transition"
                                                  title={`Download ${a.name}`}
                                                >
                                                  <Download size={13} />
                                                </a>
                                              </div>
                                            </div>
                                          );
                                        })}
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}

                          {m.last_error && (
                            <p className="mt-2 text-xs font-medium text-destructive">{m.last_error}</p>
                          )}

                          {m.delivery_status === "failed" && (
                            <div className="mt-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                                disabled={busy}
                                onClick={() => void act("retry", { messageId: m.id })}
                              >
                                Retry send
                              </Button>
                            </div>
                          )}
                        </article>
                      </div>
                    );
                  })
                )}
                <div ref={threadEndRef} />
              </div>

              {/* Bottom Chat Composer */}
              <footer className="relative shrink-0 border-t border-border bg-card px-4 sm:px-6 py-3 space-y-2.5">
                {/* /reply Slash Command Popover */}
                {slashQuery !== null && slashTemplates.length > 0 && (
                  <div
                    className="absolute bottom-full left-4 sm:left-6 right-4 sm:right-6 mb-2 rounded-2xl border border-border bg-card shadow-float p-2 z-20 max-h-60 overflow-y-auto"
                    role="listbox"
                    aria-label="Quick reply commands"
                  >
                    <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Quick responses &amp; macros (↑↓ Enter to insert, Esc to close)
                    </div>
                    {slashTemplates.map((tpl, idx) => {
                      const activeRow = idx === Math.min(slashIndex, slashTemplates.length - 1);
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            selectSlashTemplate(tpl);
                          }}
                          className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition cursor-pointer ${
                            activeRow
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-muted/60 text-foreground"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <strong className="font-semibold truncate">{tpl.name}</strong>
                              {tpl.shortcut && (
                                <span className="rounded bg-primary/15 px-1.5 py-0.2 font-mono text-[10px] text-primary">
                                  /{tpl.shortcut}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {tpl.body}
                            </p>
                          </div>
                          {(tpl.macro_status || tpl.macro_priority || tpl.macro_tags?.length) && (
                            <div className="flex flex-wrap items-center gap-1 shrink-0">
                              {tpl.macro_status && (
                                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium capitalize">
                                  → {tpl.macro_status.replaceAll("_", " ")}
                                </span>
                              )}
                              {tpl.macro_tags?.map((tg) => (
                                <span
                                  key={tg}
                                  className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                                >
                                  +{tg}
                                </span>
                              ))}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Quick Replies Popover (opened from toolbar button) */}
                {quickRepliesOpen && (
                  <div className="absolute bottom-full left-4 sm:left-6 mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-card shadow-float p-2 z-20 max-h-64 overflow-y-auto">
                    <div className="flex items-center justify-between px-2.5 py-1 border-b border-border/60 mb-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Quick Replies &amp; Macros
                      </span>
                      <div className="flex items-center gap-2">
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuickRepliesOpen(false);
                              setTemplatesOpen(true);
                            }}
                            className="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                          >
                            Manage
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setQuickRepliesOpen(false)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                          aria-label="Close quick replies"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                    {templatesList.length > 0 ? (
                      templatesList.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            applyTemplate(tpl);
                            setQuickRepliesOpen(false);
                          }}
                          className="w-full flex flex-col items-start rounded-xl px-2.5 py-2 text-left text-xs hover:bg-muted/60 transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2 w-full">
                            <strong className="font-semibold text-foreground truncate">{tpl.name}</strong>
                            {tpl.shortcut && (
                              <span className="rounded bg-primary/15 px-1.5 py-0.2 font-mono text-[10px] text-primary">
                                /{tpl.shortcut}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate w-full mt-0.5">
                            {tpl.body}
                          </p>
                        </button>
                      ))
                    ) : (
                      <p className="px-2.5 py-3 text-xs text-muted-foreground">
                        No templates yet. Type <code className="font-mono text-primary">/reply</code> or click Manage.
                      </p>
                    )}
                  </div>
                )}

                {/* Active Macro Actions Strip */}
                {activeMacro && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-primary">
                      Macro ({activeMacro.templateName}):
                    </span>
                    {activeMacro.macroStatus && (
                      <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 font-medium text-primary capitalize">
                        Status → {activeMacro.macroStatus.replaceAll("_", " ")}
                      </span>
                    )}
                    {activeMacro.macroPriority && (
                      <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300 capitalize">
                        Priority → {activeMacro.macroPriority}
                      </span>
                    )}
                    {activeMacro.macroTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300"
                      >
                        +{tag}
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => setActiveMacro(null)}
                      className="text-muted-foreground hover:text-foreground underline ml-1 cursor-pointer"
                    >
                      Clear macro
                    </button>
                  </div>
                )}

                {/* Pending Attachment Previews */}
                {pendingAttachments.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {pendingAttachments.map((file, idx) => {
                      const isImg = file.mimeType.startsWith("image/") && !file.mimeType.includes("svg");
                      return (
                        <span
                          key={`${file.name}-${idx}`}
                          className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-accent/60 px-2.5 py-1.5 text-xs font-medium text-accent-foreground"
                        >
                          {isImg ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={`data:${file.mimeType};base64,${file.dataBase64}`}
                              alt={file.name}
                              className="size-7 rounded-md object-cover border border-border shrink-0"
                            />
                          ) : (
                            <Paperclip size={12} className="text-primary shrink-0" />
                          )}
                          <span className="max-w-[160px] truncate">{file.name}</span>
                          <span className="text-[10px] text-muted-foreground">
                            ({formatBytes(file.size)})
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${file.name}`}
                            onClick={() =>
                              setPendingAttachments((curr) => curr.filter((_, i) => i !== idx))
                            }
                            className="ml-0.5 rounded-full p-0.5 hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            <X size={11} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Ticket Security State Lock Banner (Allowlist: 1-Click Safe Verification Request) */}
                {(() => {
                  const ticketTagList: string[] = Array.isArray(ticket.tags)
                    ? ticket.tags.map((t: unknown) => String(t).trim().toLowerCase())
                    : [];
                  const isPhoneMismatchLocked = ticketTagList.includes("phone mismatch");
                  const isUnverifiedLocked =
                    ticketTagList.includes("unverified customer") ||
                    ticketTagList.includes("unverified-customer");
                  const isSecurityHoldLocked =
                    ticket.security_flag_status === "pending_admin_approval" ||
                    ticketTagList.includes("security hold");
                  if (!isPhoneMismatchLocked && !isUnverifiedLocked && !isSecurityHoldLocked) {
                    return null;
                  }
                  const lockLabel = isPhoneMismatchLocked
                    ? "PHONE MISMATCH GUARD"
                    : isSecurityHoldLocked
                      ? "SECURITY GUARD"
                      : "UNVERIFIED CUSTOMER";
                  return (
                    <div
                      data-testid="workspace-security-state-lock-banner"
                      className="rounded-2xl border border-amber-500/45 bg-amber-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <ShieldAlert
                          size={15}
                          className="text-amber-700 dark:text-amber-300 shrink-0 mt-0.5"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full border border-amber-500/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-200">
                              {lockLabel}
                            </span>
                            <span className="text-[11px] font-semibold text-foreground">
                              Privacy Protection Active
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                            Normal, policy-safe replies send directly. Only replies that disclose
                            unverified order PII/tracking, promise unauthorized refunds, or violate
                            security policy route to{" "}
                            <strong className="text-foreground">Admin Approval</strong>.
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="send-safe-verification-btn"
                          disabled={busy || craftBusy}
                          onClick={() =>
                            void act("send_safe_verification_request", {
                              templateKey: "phone_verification",
                              requestKey: crypto.randomUUID(),
                            })
                          }
                          className="h-8 px-3 text-[11px] shrink-0 border-primary/40 bg-card text-primary hover:bg-primary hover:text-primary-foreground"
                        >
                          <ShieldCheck size={13} />
                          Send Safe Phone Verification Request
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="send-safe-contact-policy-btn"
                          disabled={busy || craftBusy}
                          onClick={() =>
                            void act("send_safe_verification_request", {
                              templateKey: "contact_update_policy",
                              requestKey: crypto.randomUUID(),
                            })
                          }
                          className="h-8 px-3 text-[11px] shrink-0 border-amber-500/45 bg-card text-amber-800 dark:text-amber-200 hover:bg-amber-500/15"
                        >
                          <ShieldCheck size={13} />
                          Phone Can&apos;t Change After Shipping
                        </Button>
                        {hasAdminRole && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid="admin-unlock-security-btn"
                            disabled={busy || craftBusy}
                            onClick={() =>
                              void act("admin_unlock_ticket_security", {
                                notes: "Verified and unlocked from ticket workspace",
                              })
                            }
                            className="h-8 px-3 text-[11px] shrink-0 border-success/45 bg-success/10 text-success hover:bg-success hover:text-white"
                          >
                            <ShieldCheck size={13} />
                            Verify &amp; Unlock
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Security Monitoring Blocked Card (Response NOT sent — Moved to Admin Approval) */}
                {securityBlockBanner && (
                  <div
                    data-testid="workspace-security-blocked-card"
                    className="rounded-2xl border border-destructive/50 bg-destructive/10 p-3.5 space-y-2.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-destructive/20 border border-destructive/40 px-2.5 py-0.5 text-[11px] font-bold text-destructive">
                          <ShieldAlert size={12} />
                          Flagged by Security Monitor — Response NOT Sent
                        </span>
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase text-amber-800 dark:text-amber-300">
                          Moved to Admin Approval Queue
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSecurityBlockBanner(null)}
                        className="text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>

                    {securityBlockBanner.flags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {securityBlockBanner.flags.map((f, idx) => (
                          <span
                            key={`${f.code}-${idx}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-destructive/35 bg-background/80 px-2 py-0.5 text-[10px] font-semibold text-destructive"
                          >
                            <AlertTriangle size={10} />
                            {f.label}
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="text-xs text-foreground leading-relaxed">
                      {securityBlockBanner.reasoning || securityBlockBanner.summary}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                      <span>
                        This query and attempted response are held for Administrator review (ID:{" "}
                        <code className="font-mono text-foreground">{securityBlockBanner.reviewId}</code>).
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelected("");
                            selectView("security");
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline cursor-pointer"
                        >
                          Open Security Monitor <ArrowUpRight size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* AI-Crafted Verification Panel (Required before AI sends to customer) */}
                {craftedReply && (
                  <div
                    data-testid="workspace-ai-verify-card"
                    className="rounded-2xl border border-success/40 bg-success/5 p-3.5 space-y-2.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-success/15 border border-success/30 px-2.5 py-0.5 text-[11px] font-bold text-success">
                          <Sparkles size={11} />
                          {craftedReply.source === "ai_draft"
                            ? "AI Draft Ready — Verify Before Sending"
                            : "AI Crafted Reply — Verify Before Sending"}
                        </span>
                        {craftedReply.tokens > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              void openTicketTokenBreakdown(
                                String(ticket.id),
                                `#${String(ticket.ticket_number).padStart(4, "0")} · AI Decision Process`,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                            title="Inspect AI decision-making process and tokens consumed"
                          >
                            <Coins size={10} />
                            {formatTokensCompact(craftedReply.tokens)} tok ·{" "}
                            {formatCostUsd(craftedReply.costUsd)}
                            <Eye size={10} />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setCraftedReply(null)}
                        className="text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Discard &amp; revise instruction
                      </button>
                    </div>

                    <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm leading-relaxed text-foreground whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
                      {craftedReply.reply}
                    </div>

                    {craftedReply.summary && (
                      <p className="text-[11px] text-muted-foreground">
                        <strong className="text-foreground">AI Note:</strong> {craftedReply.summary}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-muted-foreground">
                        Want changes? Edit your instruction below and click{" "}
                        <strong className="text-foreground">Craft with AI</strong> again.
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="workspace-approve-resolve-btn"
                          disabled={busy || craftBusy}
                          onClick={() => void send(true)}
                          className="h-8 px-3 text-xs"
                        >
                          <CheckCircle2 size={13} /> Approve, AI Send &amp; Resolve
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          data-testid="workspace-approve-send-btn"
                          disabled={busy || craftBusy}
                          onClick={() => void send(false)}
                          className="h-8 px-3.5 text-xs bg-success hover:bg-success/90 border-success text-white"
                        >
                          <Send size={13} /> {busy ? "Sending…" : "Approve & AI Send"}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {/* AI-Mediated Instruction Box (No Direct Human Send) */}
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground px-1">
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles size={12} className="text-primary shrink-0" />
                    <span>
                      <strong className="text-foreground">AI-Assisted Only:</strong> Tell Satmi AI
                      what to answer — AI crafts the message and sends only after your approval.
                    </span>
                  </span>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleAttachmentSelect(e)}
                />

                <div className="flex items-end gap-2 rounded-2xl border border-input bg-background p-2 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
                  <button
                    type="button"
                    aria-label="Attach files"
                    title="Attach file (max 4 MB per file)"
                    disabled={busy || craftBusy}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-foreground hover:border-primary/50 hover:bg-accent hover:text-primary transition cursor-pointer disabled:opacity-50"
                  >
                    <Plus size={18} />
                  </button>

                  <button
                    type="button"
                    aria-label="Quick replies and macros"
                    title="Quick replies & macros (or type /reply)"
                    disabled={busy || craftBusy}
                    onClick={() => setQuickRepliesOpen((o) => !o)}
                    className={`flex size-9 shrink-0 items-center justify-center rounded-xl border transition cursor-pointer disabled:opacity-50 ${
                      quickRepliesOpen
                        ? "border-primary bg-accent text-primary"
                        : "border-border bg-card text-muted-foreground hover:border-primary/50 hover:bg-accent hover:text-primary"
                    }`}
                  >
                    <Zap size={16} />
                  </button>

                  <textarea
                    aria-label="Tell AI what to answer"
                    value={body}
                    onChange={(e) => {
                      setBody(e.target.value);
                      if (craftedReply) setCraftedReply(null);
                      setSlashIndex(0);
                    }}
                    onKeyDown={(e) => {
                      if (slashQuery !== null && slashTemplates.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % slashTemplates.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setSlashIndex(
                            (i) => (i - 1 + slashTemplates.length) % slashTemplates.length,
                          );
                          return;
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          const chosen =
                            slashTemplates[Math.min(slashIndex, slashTemplates.length - 1)];
                          if (chosen) selectSlashTemplate(chosen);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setBody((curr) => curr.replace(/(?:^|\s)\/[a-z0-9_-]*$/i, ""));
                          return;
                        }
                      }
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        if (craftedReply) {
                          void send(false);
                        } else {
                          void craftWithAi();
                        }
                      }
                    }}
                    rows={2}
                    placeholder={
                      ticket.channel === "instagram"
                        ? `Tell AI what to reply to ${ticket.external_username || ticket.customer_email} on Instagram (type /reply for macros)…`
                        : ticket.channel === "facebook"
                          ? `Tell AI what to reply to ${ticket.customer_name || ticket.customer_email} on Facebook (type /reply for macros)…`
                          : `Tell AI what to email ${ticket.customer_email} (e.g. 'apologize for delay, share tracking update', or type /reply)…`
                    }
                    className="flex-1 min-h-[42px] max-h-40 border-0 bg-transparent px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground outline-none resize-y"
                  />

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      data-testid="workspace-craft-ai-btn"
                      title="Ask Satmi AI to craft a polished customer reply for your verification (Cmd/Ctrl + Enter)"
                      disabled={busy || craftBusy || (!body.trim() && pendingAttachments.length === 0)}
                      onClick={() => void craftWithAi()}
                      className="h-9 px-3.5 text-xs"
                    >
                      <Sparkles size={14} className={craftBusy ? "spin" : ""} />
                      <span>{craftBusy ? "Crafting…" : craftedReply ? "Re-craft with AI" : "Craft with AI"}</span>
                    </Button>
                  </div>
                </div>
              </footer>
            </section>

            {/* RIGHT PANEL: NOTES & CUSTOMER 360 + LINK ORDER */}
            {detailsSidebarOpen && (
            <CustomerProfileSidebar
              visibleOnMobile={notesPanelOpen}
              ticket={ticket}
              internalNotes={internalNotes}
              noteBody={noteBody}
              onNoteBodyChange={setNoteBody}
              onSendNote={() => void sendNote()}
              noteInputRef={noteInputRef}
              activeCustomer={activeCustomer}
              customer360={data.customer360 || computeCustomer360([], 0)}
              linkedCustomer={
                data.linkedCustomer || {
                  isLinked: false,
                  linkedOrderId: null,
                  linkedEmail: "",
                  linkedPhone: "",
                  linkedName: "",
                }
              }
              orders={data.orders || []}
              events={(data.events as Event[]) || []}
              customerHistory={data.customerHistory || []}
              onOpenTicket={(tid) => openTicket(tid)}
              scheduledCalls={(data.scheduledCalls || []) as ScheduledCallItem[]}
              agents={(data.agents || []).map((a) => ({
                user_id: String(a.user_id),
                name: String(a.name || a.email || "Agent"),
              }))}
              canManage={canManage}
              busy={busy}
              priorityBadgeClass={getPriorityBadgeStyle(ticket.priority)}
              formatShortDate={formatShortDate}
              visibleBody={visibleEmailBody}
              onScheduleCall={async (payload) => {
                await act("schedule_call", {
                  ticketId: ticket.id,
                  ...payload,
                });
              }}
              onUpdateScheduledCall={async (callId, patch) => {
                await act("update_scheduled_call", {
                  callId,
                  ...patch,
                });
              }}
              onLinkCustomer={async (hit) => {
                await act("link_customer", {
                  orderId: hit.id,
                  customerEmail: hit.customer_email,
                  customerPhone: hit.customer_phone,
                  customerName: hit.customer_name,
                });
              }}
              onUnlinkCustomer={async () => {
                await act("unlink_customer");
              }}
              onTrackOrder={(target) => setTrackingTarget(target)}
            />
            )}
          </div>
        </div>
      )}

      </div>

      <OrderTrackingModal
        target={trackingTarget}
        onClose={() => setTrackingTarget(null)}
      />

      <CancelCallModal
        key={cancelCallTarget?.id || "cancel-call-closed"}
        call={cancelCallTarget}
        busy={busy}
        onClose={() => setCancelCallTarget(null)}
        onConfirm={async (callId, cancelReason) => {
          const ok = await act("update_scheduled_call", {
            callId,
            status: "cancelled",
            cancelReason,
          });
          if (ok) setCancelCallTarget(null);
        }}
      />

      <DeclineReplyModal
        key={declineTarget?.id || "decline-closed"}
        ticket={declineTarget}
        isAdmin={hasAdminRole}
        busy={busy}
        onClose={() => setDeclineTarget(null)}
        onSubmit={async (payload) => {
          const ok = await act(
            "ai_decline_reply",
            {
              customerQuery: payload.customerQuery,
              proposedReply: payload.proposedReply,
              declineReason: payload.declineReason,
              correctedReply: payload.correctedReply,
              saveToMemory: payload.saveToMemory,
              requestKey: crypto.randomUUID(),
            },
            payload.ticketId,
            payload.version,
          );
          if (ok) setDeclineTarget(null);
        }}
      />

      {tokenInspectModal && (
        <TokenBreakdownModal
          title={tokenInspectModal.title}
          logs={tokenInspectModal.logs}
          initialLogId={tokenInspectModal.initialLogId}
          loading={tokenInspectModal.loading}
          onClose={() => setTokenInspectModal(null)}
        />
      )}

      <SupportModals
        lightboxImage={lightboxImage}
        onCloseLightbox={() => setLightboxImage(null)}
        newTicketOpen={newTicketOpen}
        onCloseNewTicket={() => setNewTicketOpen(false)}
        ticketSingular={ticketSingular}
        newEmail={newEmail}
        onNewEmailChange={setNewEmail}
        newSubject={newSubject}
        onNewSubjectChange={setNewSubject}
        newQuery={newQuery}
        onNewQueryChange={setNewQuery}
        onSubmitQuickTicket={submitQuickTicket}
        templatesOpen={templatesOpen}
        onCloseTemplates={() => {
          setTemplatesOpen(false);
          setTemplateDraft(null);
        }}
        templatesList={templatesList}
        templateDraft={templateDraft}
        onTemplateDraftChange={setTemplateDraft}
        onAct={(action, b) => act(action, b)}
        busy={busy}
      />
    </div>
  );
}
