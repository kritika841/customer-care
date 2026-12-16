"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  ExternalLink,
  FlaskConical,
  Heart,
  Image as ImageIcon,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Square,
  ThumbsUp,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import type {
  AutoHideSensitivity,
  SocialCommentBulkAction,
  SocialCommentRecord,
  SocialCommentsSummary,
  SocialCommentSettings,
  SocialPlatform,
  SocialPostRecord,
} from "../lib/operations/social-comments";

type SocialConnectionInfo = {
  channel: string;
  accountName: string;
  username: string;
  connected: boolean;
  lastSyncAt: string | null;
  lastError: string;
};

const EMPTY_SUMMARY: SocialCommentsSummary = {
  total: 0,
  instagramCount: 0,
  facebookCount: 0,
  pendingCount: 0,
  draftReadyCount: 0,
  needsReviewCount: 0,
  autoHiddenCount: 0,
  totalHiddenCount: 0,
  repliedCount: 0,
  likedOnlyCount: 0,
  ignoredCount: 0,
  escalatedCount: 0,
  declinedCount: 0,
  failedCount: 0,
  emojiCommentsCount: 0,
  emojiOnlyCount: 0,
  harmfulCount: 0,
  sentimentCounts: {
    positive: 0,
    neutralMixed: 0,
    negative: 0,
    pending: 0,
  },
};

const SENTIMENT_META: Record<string, { label: string; cls: string }> = {
  very_positive: {
    label: "Very Positive",
    cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  positive: {
    label: "Positive",
    cls: "border-success/40 bg-success/15 text-success",
  },
  neutral: {
    label: "Neutral",
    cls: "border-border bg-muted text-muted-foreground",
  },
  mixed: {
    label: "Mixed",
    cls: "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  },
  negative: {
    label: "Negative",
    cls: "border-orange-500/45 bg-orange-500/15 text-orange-700 dark:text-orange-300",
  },
  very_negative: {
    label: "Very Negative",
    cls: "border-destructive/50 bg-destructive/15 text-destructive",
  },
  pending: {
    label: "Pending",
    cls: "border-border bg-muted/60 text-muted-foreground",
  },
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: {
    label: "Pending AI",
    cls: "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  },
  draft_ready: {
    label: "Draft Ready",
    cls: "border-primary/40 bg-primary/15 text-primary",
  },
  replied: {
    label: "Replied",
    cls: "border-success/40 bg-success/15 text-success",
  },
  liked_only: {
    label: "Liked & Left Be",
    cls: "border-pink-500/40 bg-pink-500/15 text-pink-700 dark:text-pink-300",
  },
  auto_hidden: {
    label: "Auto-Hidden",
    cls: "border-destructive/50 bg-destructive/15 text-destructive",
  },
  hidden_manual: {
    label: "Hidden",
    cls: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  unhidden: {
    label: "Unhidden",
    cls: "border-border bg-muted text-foreground",
  },
  ignored: {
    label: "Left Be",
    cls: "border-border bg-muted/70 text-muted-foreground",
  },
  escalated: {
    label: "Hide Suggested",
    cls: "border-orange-500/45 bg-orange-500/15 text-orange-700 dark:text-orange-300",
  },
  failed: {
    label: "Action Failed",
    cls: "border-destructive/50 bg-destructive/15 text-destructive",
  },
};

const INTENT_LABELS: Record<string, string> = {
  abusive_or_harassment: "Abusive / Harassment",
  malicious_or_spam: "Malicious / Spam",
  defamation_or_trolling: "Defamation / Trolling",
  order_or_service_complaint: "Order / Service Complaint",
  product_question: "Product Question",
  purchase_intent: "Purchase Intent",
  praise_or_appreciation: "Praise / Appreciation",
  emoji_reaction: "Emoji Reaction",
  tag_friend_or_mention: "Tag Friend / Mention",
  general_comment: "General Comment",
  unclassified: "Unclassified",
};

const ACTION_LABELS: Record<string, string> = {
  auto_hide: "Hide",
  hide_and_escalate: "Hide & Escalate",
  like_and_reply: "Like & Reply",
  reply: "Reply",
  like_only: "Like & Leave Be",
  ignore_leave_be: "Leave Be",
  pending: "Pending",
};

const SIMULATOR_PRESETS: Array<{
  label: string;
  platform: SocialPlatform;
  postMediaType: string;
  postCaption: string;
  authorUsername: string;
  commentText: string;
}> = [
  {
    label: "IG Devotional Reel + Hype Emojis (Like & Leave Be)",
    platform: "instagram",
    postMediaType: "REEL",
    postCaption:
      "Start your morning pooja with Satmi Bambooless Incense Sticks ✨ Pure Gulab, Chandan & Oudh fragrances. Shop at satmi.in!",
    authorUsername: "@ananya_bhakti",
    commentText: "🔥🔥😍😍🙏✨",
  },
  {
    label: "IG Post + Hostile Emojis (Auto-Hide)",
    platform: "instagram",
    postMediaType: "REEL",
    postCaption:
      "Govt. Lab Certified Original Karungali Malai ✨ Buy any 2 Karungali items at ₹999 on satmi.in!",
    authorUsername: "@troll_acc99",
    commentText: "🤮💩🤡👎",
  },
  {
    label: "FB Bundle Offer + Playful 💸😭 (Post-Context Positive)",
    platform: "facebook",
    postMediaType: "POST",
    postCaption:
      "Satmi Bambooless Incense Bundle Offer is LIVE! Pick any 3 fragrances (300 sticks) at ₹999 + Free 5 Mukhi Rudraksha on every order.",
    authorUsername: "Riya Sharma",
    commentText: "💸😭🛍️",
  },
  {
    label: "IG Apology + Sarcastic 😂😂 (Auto-Hide)",
    platform: "instagram",
    postMediaType: "IMAGE",
    postCaption:
      "We sincerely apologize for the shipping delay caused by heavy rains this week. Our logistics team is expediting every parcel.",
    authorUsername: "@sarcastic_user",
    commentText: "😂😂🤡",
  },
  {
    label: "IG Negative / Defamation (Auto-Hide)",
    platform: "instagram",
    postMediaType: "IMAGE",
    postCaption: "Real customer love for Satmi Govt. Lab Certified Karungali Mala 💛",
    authorUsername: "@angry_buyer",
    commentText: "Total scam fake brand worst quality do not buy waste of money!",
  },
  {
    label: "FB Combo Price Question (Live Store Price Draft)",
    platform: "facebook",
    postMediaType: "POST",
    postCaption:
      "Bring home pure bambooless incense sticks for your daily pooja — 6 divine fragrances on satmi.in ✨",
    authorUsername: "Meera Nair",
    commentText: "Combo 3 price?? And any free gift included? 👀",
  },
];

function formatCommentTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatReplySourceLabel(repliedBy: string, platform: SocialPlatform): string {
  const plat = platform === "instagram" ? "Instagram" : "Facebook";
  if (repliedBy === "ai_moderator") return "AI";
  if (repliedBy === "native_meta" || repliedBy === "page_existing") {
    return `Manual on ${plat}`;
  }
  return "Team";
}

function formatHiddenSourceLabel(hiddenBy: string, platform: SocialPlatform): string {
  const plat = platform === "instagram" ? "Instagram" : "Facebook";
  if (hiddenBy === "ai_moderator") return "AI Auto-Hide";
  if (hiddenBy === "native_meta") return `Hidden on ${plat}`;
  return hiddenBy ? `Hidden by ${hiddenBy}` : "Manual";
}

export default function SocialCommentsView({
  canManage,
  isAdmin = false,
  approvalModeEnabled,
  onRefreshDashboard,
}: {
  canManage: boolean;
  isAdmin?: boolean;
  approvalModeEnabled?: boolean;
  onRefreshDashboard: () => void;
}) {
  const [comments, setComments] = useState<SocialCommentRecord[]>([]);
  const [posts, setPosts] = useState<SocialPostRecord[]>([]);
  const [summary, setSummary] = useState<SocialCommentsSummary>(EMPTY_SUMMARY);
  const [settings, setSettings] = useState<SocialCommentSettings | null>(null);
  const [connections, setConnections] = useState<SocialConnectionInfo[]>([]);

  const [platformFilter, setPlatformFilter] = useState<"all" | "instagram" | "facebook">("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sentimentFilter, setSentimentFilter] = useState<string>("all");
  const [postFilter, setPostFilter] = useState<string>("");
  const [emojiFilter, setEmojiFilter] = useState<"all" | "has_emojis" | "emoji_only">("all");
  const [harmfulOnly, setHarmfulOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(250);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [busyCommentId, setBusyCommentId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [commentErrors, setCommentErrors] = useState<Record<string, string>>({});

  // Bulk selection & bulk decline modal state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeclineOpen, setBulkDeclineOpen] = useState(false);
  const [bulkDeclineReason, setBulkDeclineReason] = useState("");
  const [bulkDeclineHide, setBulkDeclineHide] = useState(false);

  // Per-comment UI state
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openComposerIds, setOpenComposerIds] = useState<Record<string, boolean>>({});
  const [expandedDetailsIds, setExpandedDetailsIds] = useState<Record<string, boolean>>({});
  const [declineOpenIds, setDeclineOpenIds] = useState<Record<string, boolean>>({});
  const [declineReasons, setDeclineReasons] = useState<Record<string, string>>({});
  const [declineInstructions, setDeclineInstructions] = useState<Record<string, string>>({});
  const [rulesOpen, setRulesOpen] = useState(false);
  const [simulatorOpen, setSimulatorOpen] = useState(false);

  // Settings form draft
  const [settingsDraft, setSettingsDraft] = useState<{
    autoAnalyzeOnSync: boolean;
    autoHideNegativeHarmful: boolean;
    autoHideSensitivity: AutoHideSensitivity;
    autoLikePositive: boolean;
    autoReplyEnabled: boolean;
    igLikeFallbackHeartReply: boolean;
    brandCommentPersona: string;
  } | null>(null);

  // Simulator state
  const [simPlatform, setSimPlatform] = useState<SocialPlatform>("instagram");
  const [simMediaType, setSimMediaType] = useState("REEL");
  const [simPostCaption, setSimPostCaption] = useState(SIMULATOR_PRESETS[0].postCaption);
  const [simAuthor, setSimAuthor] = useState(SIMULATOR_PRESETS[0].authorUsername);
  const [simCommentText, setSimCommentText] = useState(SIMULATOR_PRESETS[0].commentText);

  const isInteractingRef = useRef(false);
  const bulkDeclineInputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    isInteractingRef.current =
      Boolean(busyAction) ||
      Boolean(busyCommentId) ||
      bulkDeclineOpen ||
      Object.values(declineOpenIds).some(Boolean) ||
      Object.values(openComposerIds).some(Boolean);
  }, [busyAction, busyCommentId, bulkDeclineOpen, declineOpenIds, openComposerIds]);

  useEffect(() => {
    if (bulkDeclineOpen) {
      bulkDeclineInputRef.current?.focus();
    }
  }, [bulkDeclineOpen]);

  const loadComments = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      if (!silent) setError("");
      try {
        const qs = new URLSearchParams({
          mode: "social_comments",
          platform: platformFilter,
          status: statusFilter,
          sentiment: sentimentFilter,
          ...(postFilter ? { postId: postFilter } : {}),
          ...(emojiFilter === "emoji_only"
            ? { emojiOnly: "1" }
            : emojiFilter === "has_emojis"
              ? { hasEmojis: "1" }
              : {}),
          ...(harmfulOnly ? { harmfulOnly: "1" } : {}),
          ...(search.trim() ? { q: search.trim() } : {}),
          page: String(page),
          limit: String(pageSize),
        });
        const res = await readJson<{
          ok: boolean;
          comments: SocialCommentRecord[];
          posts: SocialPostRecord[];
          filteredTotal?: number;
          page?: number;
          totalPages?: number;
          summary: SocialCommentsSummary;
          settings: SocialCommentSettings;
          connections: SocialConnectionInfo[];
        }>(await fetch(`/api/support?${qs.toString()}`, { cache: "no-store" }));

        const nextComments = res.comments || [];
        setComments(nextComments);
        setPosts(res.posts || []);
        setFilteredTotal(Number(res.filteredTotal ?? nextComments.length ?? 0));
        setTotalPages(Math.max(1, Number(res.totalPages || 1)));
        if (res.summary) setSummary(res.summary);
        if (res.settings) {
          setSettings(res.settings);
          setSettingsDraft((prev) =>
            prev
              ? prev
              : {
                  autoAnalyzeOnSync: res.settings.autoAnalyzeOnSync,
                  autoHideNegativeHarmful: res.settings.autoHideNegativeHarmful,
                  autoHideSensitivity: res.settings.autoHideSensitivity,
                  autoLikePositive: res.settings.autoLikePositive,
                  autoReplyEnabled: res.settings.autoReplyEnabled,
                  igLikeFallbackHeartReply: res.settings.igLikeFallbackHeartReply,
                  brandCommentPersona: res.settings.brandCommentPersona,
                },
          );
        }
        setConnections(res.connections || []);

        // Prune selected IDs that are no longer visible on the current page
        const visibleSet = new Set(nextComments.map((item) => item.id));
        setSelectedIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const id of prev) {
            if (visibleSet.has(id)) next.add(id);
          }
          return next.size === prev.size ? prev : next;
        });
      } catch (e) {
        if (!silent) {
          setError(requestErrorMessage(e, "Failed to load social comments"));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [
      platformFilter,
      statusFilter,
      sentimentFilter,
      postFilter,
      emojiFilter,
      harmfulOnly,
      search,
      page,
      pageSize,
    ],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadComments(false);
    }, 120);
    return () => clearTimeout(timer);
  }, [loadComments]);

  // Keep Admin and Support Agents in sync automatically every 30s (paused while typing/modal open)
  useEffect(() => {
    const interval = setInterval(() => {
      if (!isInteractingRef.current && document.visibilityState === "visible") {
        void loadComments(true);
      }
    }, 30000);
    return () => clearInterval(interval);
  }, [loadComments]);

  // Auto-dismiss success toast after 6s (keep errors visible until dismissed)
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 6500);
    return () => clearTimeout(t);
  }, [notice]);

  async function runGlobalAction(
    action: string,
    payload: Record<string, unknown> = {},
    label = action,
  ) {
    setBusyAction(label);
    setError("");
    setNotice("");
    try {
      const res = await readJson<{ ok: boolean; notice?: string; warning?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...payload }),
        }),
      );
      if (res.notice) setNotice(res.notice);
      if (res.warning) setError(res.warning);
      await loadComments(true);
      onRefreshDashboard();
      return true;
    } catch (e) {
      setError(requestErrorMessage(e, "Social comment action failed"));
      return false;
    } finally {
      setBusyAction("");
    }
  }

  async function runCommentAction(
    commentId: string,
    action: string,
    payload: Record<string, unknown> = {},
  ) {
    setBusyCommentId(commentId);
    setError("");
    setNotice("");
    setCommentErrors((prev) => {
      if (!prev[commentId]) return prev;
      const next = { ...prev };
      delete next[commentId];
      return next;
    });
    try {
      const res = await readJson<{
        ok: boolean;
        notice?: string;
        replyDraft?: string;
        comment?: SocialCommentRecord;
      }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, commentId, ...payload }),
        }),
      );
      // Immediately patch the updated comment in local state so UI reflects the action instantaneously
      if (res.comment) {
        setComments((prev) =>
          prev.map((item) => (item.id === commentId ? res.comment! : item)),
        );
      }
      if (res.notice) setNotice(res.notice);
      if (action === "social_comment_redraft" && res.replyDraft) {
        setReplyDrafts((prev) => ({ ...prev, [commentId]: res.replyDraft || "" }));
        setOpenComposerIds((prev) => ({ ...prev, [commentId]: true }));
      }
      if (action === "social_comment_decline") {
        setDeclineOpenIds((prev) => ({ ...prev, [commentId]: false }));
        setDeclineReasons((prev) => ({ ...prev, [commentId]: "" }));
        setDeclineInstructions((prev) => ({ ...prev, [commentId]: "" }));
        setReplyDrafts((prev) => {
          const next = { ...prev };
          delete next[commentId];
          return next;
        });
      }
      if (action === "social_comment_reply" || action === "social_comment_hide") {
        setDeclineOpenIds((prev) => ({ ...prev, [commentId]: false }));
        setOpenComposerIds((prev) => ({ ...prev, [commentId]: false }));
      }
      await loadComments(true);
      onRefreshDashboard();
      return true;
    } catch (e) {
      const msg = requestErrorMessage(e, "Comment moderation action failed");
      setError(msg);
      setCommentErrors((prev) => ({ ...prev, [commentId]: msg }));
      return false;
    } finally {
      setBusyCommentId("");
    }
  }

  async function runBulkAction(
    bulkAction: SocialCommentBulkAction,
    extra: { declineReason?: string; hideAfterDecline?: boolean; hideReason?: string } = {},
  ) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (bulkAction === "decline" && String(extra.declineReason || "").trim().length < 3) {
      setError("Please enter a mandatory reason (at least 3 characters) before bulk declining.");
      return;
    }
    const ok = await runGlobalAction(
      "social_comment_bulk",
      {
        commentIds: ids,
        bulkAction,
        ...extra,
      },
      `bulk_${bulkAction}`,
    );
    if (ok) {
      setSelectedIds(new Set());
      if (bulkAction === "decline") {
        setBulkDeclineOpen(false);
        setBulkDeclineReason("");
        setBulkDeclineHide(false);
      }
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    if (comments.length > 0 && selectedIds.size === comments.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(comments.map((c) => c.id)));
    }
  }

  const selectedComments = useMemo(
    () => comments.filter((c) => selectedIds.has(c.id)),
    [comments, selectedIds],
  );
  const selectedDraftCount = useMemo(
    () =>
      selectedComments.filter(
        (c) => Boolean(c.aiReplyDraft.trim()) && c.replyStatus !== "sent" && !c.isHidden,
      ).length,
    [selectedComments],
  );
  const selectedVisibleCount = useMemo(
    () => selectedComments.filter((c) => !c.isHidden).length,
    [selectedComments],
  );
  const selectedHiddenCount = useMemo(
    () => selectedComments.filter((c) => c.isHidden).length,
    [selectedComments],
  );

  const visibleDraftIds = useMemo(
    () =>
      comments
        .filter((c) => Boolean(c.aiReplyDraft.trim()) && c.replyStatus !== "sent" && !c.isHidden)
        .map((c) => c.id),
    [comments],
  );
  const visibleHideSuggestedIds = useMemo(
    () =>
      comments
        .filter(
          (c) =>
            !c.isHidden &&
            (c.moderationStatus === "escalated" ||
              ((c.aiRecommendedAction === "auto_hide" ||
                c.aiRecommendedAction === "hide_and_escalate") &&
                c.moderationStatus !== "ignored" &&
                c.moderationStatus !== "unhidden" &&
                c.moderationStatus !== "replied")),
        )
        .map((c) => c.id),
    [comments],
  );

  const totalAnalyzedSentiment =
    summary.sentimentCounts.positive +
    summary.sentimentCounts.neutralMixed +
    summary.sentimentCounts.negative;
  const posPct = totalAnalyzedSentiment
    ? Math.round((summary.sentimentCounts.positive / totalAnalyzedSentiment) * 100)
    : 0;
  const neuPct = totalAnalyzedSentiment
    ? Math.round((summary.sentimentCounts.neutralMixed / totalAnalyzedSentiment) * 100)
    : 0;
  const negPct = totalAnalyzedSentiment ? Math.max(0, 100 - posPct - neuPct) : 0;

  const hasSimulated = comments.some((c) => c.externalCommentId.startsWith("sim_"));
  const igConn = connections.find((c) => c.channel === "instagram");
  const fbConn = connections.find((c) => c.channel === "facebook");
  const effectiveApprovalMode =
    typeof approvalModeEnabled === "boolean"
      ? approvalModeEnabled
      : settings?.approvalModeEnabled !== false;
  const allVisibleSelected = comments.length > 0 && selectedIds.size === comments.length;

  return (
    <div className="space-y-3 pb-16" data-testid="social-comments-view">
      {/* Compact Header & Clickable KPI Strip */}
      <div className="panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-pink-500/15 text-pink-600 dark:text-pink-300 border border-pink-500/30">
              <MessageCircle size={18} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold text-foreground">
                  Social Comments &amp; AI Moderation
                </h1>
                <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                  Separated from DMs &amp; Tickets
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 mt-0.5 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`size-2 rounded-full ${igConn?.connected ? "bg-success" : "bg-amber-500"}`}
                  />
                  IG: {igConn?.connected ? igConn.username || igConn.accountName : "Disconnected"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`size-2 rounded-full ${fbConn?.connected ? "bg-success" : "bg-amber-500"}`}
                  />
                  FB: {fbConn?.connected ? fbConn.accountName : "Disconnected"}
                </span>
                {settings && (
                  <span className="inline-flex items-center gap-1 text-foreground/80 font-medium">
                    <ShieldCheck size={12} className="text-primary" />
                    {effectiveApprovalMode
                      ? "Approval Mode ON (Suggest-Only)"
                      : settings.autoHideNegativeHarmful
                        ? `Auto-Hide ON (${settings.autoHideSensitivity})`
                        : "Auto-Hide OFF"}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={Boolean(busyAction)}
              title="Sync new comments AND refresh live hidden/replied statuses from Instagram & Facebook"
              onClick={() => void runGlobalAction("social_comments_sync", { lookbackDays: 0 }, "sync")}
              className="h-8 px-3 text-xs"
            >
              <RefreshCw size={13} className={busyAction === "sync" ? "spin" : ""} />
              {busyAction === "sync" ? "Syncing…" : "Sync Live Status"}
            </Button>

            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={Boolean(busyAction)}
              onClick={() => void runGlobalAction("social_comment_analyze", {}, "analyze_all")}
              className="h-8 px-3 text-xs"
            >
              <Sparkles size={13} />
              {busyAction === "analyze_all"
                ? "Analyzing…"
                : `Analyze Pending${summary.pendingCount > 0 ? ` (${summary.pendingCount})` : ""}`}
            </Button>

            {canManage && (
              <>
                <Button
                  type="button"
                  variant={simulatorOpen ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => setSimulatorOpen((v) => !v)}
                  className="h-8 px-2.5 text-xs"
                  data-testid="toggle-comment-simulator"
                >
                  <FlaskConical size={13} />
                  Test Comment / Emoji
                </Button>
                <Button
                  type="button"
                  variant={rulesOpen ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => {
                    if (!rulesOpen && settings) {
                      setSettingsDraft({
                        autoAnalyzeOnSync: settings.autoAnalyzeOnSync,
                        autoHideNegativeHarmful: settings.autoHideNegativeHarmful,
                        autoHideSensitivity: settings.autoHideSensitivity,
                        autoLikePositive: settings.autoLikePositive,
                        autoReplyEnabled: settings.autoReplyEnabled,
                        igLikeFallbackHeartReply: settings.igLikeFallbackHeartReply,
                        brandCommentPersona: settings.brandCommentPersona,
                      });
                    }
                    setRulesOpen((v) => !v);
                  }}
                  className="h-8 px-2.5 text-xs"
                  data-testid="toggle-comment-rules"
                >
                  <SlidersHorizontal size={13} />
                  AI Rules
                </Button>
              </>
            )}
          </div>
        </div>

        {effectiveApprovalMode && (
          <div
            data-testid="comments-approval-mode-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/8 px-3 py-1.5 text-[11px] text-primary"
          >
            <div className="flex items-center gap-1.5">
              <ShieldCheck size={14} className="shrink-0" />
              <span>
                <strong>Approval Mode is ON:</strong> AI suggests replies &amp; hides only —
                nothing is posted or hidden on IG/FB without your click.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(summary.draftReadyCount > 0 || summary.escalatedCount > 0) && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    void runGlobalAction(
                      "social_comment_analyze",
                      { reanalyzeDrafts: true, limit: 60 },
                      "redraft_all",
                    )
                  }
                  className="rounded-full border border-primary/35 bg-background px-2.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === "redraft_all" ? "Refreshing…" : "Refresh Drafts"}
                </button>
              )}
              {canManage && summary.autoHiddenCount > 0 && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    void runGlobalAction("social_comment_revert_ai_hides", {}, "revert_ai_hides")
                  }
                  className="rounded-full bg-destructive px-2.5 py-0.5 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === "revert_ai_hides"
                    ? "Unhiding…"
                    : `Unhide ${summary.autoHiddenCount} AI-Hidden`}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Clickable KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <button
            type="button"
            onClick={() => {
              setStatusFilter("all");
              setPage(1);
            }}
            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
              statusFilter === "all"
                ? "border-primary bg-primary/5"
                : "border-border bg-muted/25 hover:border-primary/40"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Total
            </div>
            <div className="mt-0.5 text-xl font-bold text-foreground font-mono">
              {summary.total}
            </div>
            <div className="text-[10px] text-muted-foreground">
              IG {summary.instagramCount} · FB {summary.facebookCount}
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter("needs_review");
              setPage(1);
            }}
            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
              statusFilter === "needs_review"
                ? "border-amber-500 bg-amber-500/10"
                : "border-amber-500/30 bg-amber-500/5 hover:border-amber-500/60"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              Needs Review
            </div>
            <div className="mt-0.5 text-xl font-bold text-foreground font-mono">
              {summary.needsReviewCount}
            </div>
            <div className="text-[10px] text-muted-foreground">
              {summary.draftReadyCount} draft · {summary.escalatedCount} hide
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter("hidden");
              setPage(1);
            }}
            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
              statusFilter === "hidden"
                ? "border-destructive bg-destructive/10"
                : "border-destructive/30 bg-destructive/5 hover:border-destructive/60"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-destructive">
              Hidden on IG/FB
            </div>
            <div className="mt-0.5 text-xl font-bold text-foreground font-mono">
              {summary.totalHiddenCount}
            </div>
            <div className="text-[10px] text-muted-foreground">
              {summary.escalatedCount} suggested · {summary.harmfulCount} harmful
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter("replied");
              setPage(1);
            }}
            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
              statusFilter === "replied"
                ? "border-success bg-success/10"
                : "border-success/30 bg-success/5 hover:border-success/60"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-success">
              Replied / Liked
            </div>
            <div className="mt-0.5 text-xl font-bold text-foreground font-mono">
              {summary.repliedCount}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                / {summary.likedOnlyCount}
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground">{summary.ignoredCount} left be</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter("declined");
              setPage(1);
            }}
            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
              statusFilter === "declined"
                ? "border-rose-500 bg-rose-500/10"
                : "border-rose-500/30 bg-rose-500/5 hover:border-rose-500/60"
            }`}
          >
            <div className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">
              Declined Audit
            </div>
            <div className="mt-0.5 text-xl font-bold text-foreground font-mono">
              {summary.declinedCount}
            </div>
            <div className="text-[10px] text-muted-foreground">
              {isAdmin ? "Reasons visible" : "Logged for Admin"}
            </div>
          </button>

          <div className="rounded-xl border border-border bg-card p-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Sentiment Split
            </div>
            <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-muted">
              {totalAnalyzedSentiment > 0 && (
                <>
                  <div
                    className="bg-emerald-500"
                    style={{ width: `${posPct}%` }}
                    title={`Positive: ${summary.sentimentCounts.positive} (${posPct}%)`}
                  />
                  <div
                    className="bg-amber-400"
                    style={{ width: `${neuPct}%` }}
                    title={`Neutral/Mixed: ${summary.sentimentCounts.neutralMixed} (${neuPct}%)`}
                  />
                  <div
                    className="bg-destructive"
                    style={{ width: `${negPct}%` }}
                    title={`Negative: ${summary.sentimentCounts.negative} (${negPct}%)`}
                  />
                </>
              )}
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10px] font-mono text-muted-foreground">
              <span className="text-emerald-600 dark:text-emerald-400">+{posPct}%</span>
              <span>~{neuPct}%</span>
              <span className="text-destructive">-{negPct}%</span>
            </div>
          </div>
        </div>

        {/* Top Error/Notice Banners */}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError("")}
              className="rounded px-2 py-0.5 text-[11px] font-semibold hover:bg-destructive/15 cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-xs text-success"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice("")}
              className="rounded px-2 py-0.5 text-[11px] font-semibold hover:bg-success/15 cursor-pointer shrink-0"
            >
              OK
            </button>
          </div>
        )}
      </div>

      {/* AI Moderation Rules Panel (Manager/Admin) */}
      {canManage && rulesOpen && settingsDraft && (
        <section
          className="panel p-4 space-y-4 border-primary/30"
          data-testid="social-comment-rules-panel"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-foreground">
                Social Comment AI Moderation &amp; Sentiment Rules
              </h2>
              <p className="text-xs text-muted-foreground">
                Control automatic hiding of negative/abusive/malicious comments, positive comment
                liking, and public reply behavior.
              </p>
            </div>
            <button
              type="button"
              aria-label="Close moderation rules"
              onClick={() => setRulesOpen(false)}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3">
              <input
                id="rule-auto-analyze"
                type="checkbox"
                checked={settingsDraft.autoAnalyzeOnSync}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, autoAnalyzeOnSync: e.target.checked })
                }
                className="mt-0.5 accent-primary cursor-pointer"
              />
              <label htmlFor="rule-auto-analyze" className="cursor-pointer flex-1">
                <strong className="block text-foreground">Auto-Analyze on Webhook &amp; Sync</strong>
                <span className="text-muted-foreground">
                  Immediately run AI sentiment, intent, and post-referenced emoji analysis when new
                  Instagram or Facebook comments arrive.
                </span>
              </label>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 p-3">
              <input
                id="rule-auto-hide"
                type="checkbox"
                checked={settingsDraft.autoHideNegativeHarmful}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    autoHideNegativeHarmful: e.target.checked,
                  })
                }
                className="mt-0.5 accent-destructive cursor-pointer"
              />
              <label htmlFor="rule-auto-hide" className="cursor-pointer flex-1">
                <strong className="block text-foreground">
                  Auto-Hide Negative, Abusive, Malicious &amp; Harmful Comments
                </strong>
                <span className="text-muted-foreground">
                  Automatically hide harmful, profane, spam/scam, hostile-emoji, or negative public
                  comments on Instagram &amp; Facebook immediately.
                  {effectiveApprovalMode && (
                    <span className="block text-primary font-medium mt-0.5">
                      Locked to Suggest-Only by Approval Mode: ON — AI only suggests hides until
                      approved.
                    </span>
                  )}
                </span>
              </label>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3">
              <input
                id="rule-auto-like"
                type="checkbox"
                checked={settingsDraft.autoLikePositive}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, autoLikePositive: e.target.checked })
                }
                className="mt-0.5 accent-primary cursor-pointer"
              />
              <label htmlFor="rule-auto-like" className="cursor-pointer flex-1">
                <strong className="block text-foreground">
                  Auto-Like Positive Comments &amp; Leave Be
                </strong>
                <span className="text-muted-foreground">
                  Automatically like short compliments, hype emojis, and friend tags without posting
                  unnecessary replies.
                </span>
              </label>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3">
              <input
                id="rule-auto-reply"
                type="checkbox"
                checked={settingsDraft.autoReplyEnabled}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, autoReplyEnabled: e.target.checked })
                }
                className="mt-0.5 accent-primary cursor-pointer"
              />
              <label htmlFor="rule-auto-reply" className="cursor-pointer flex-1">
                <strong className="block text-foreground">Auto-Send Public AI Replies</strong>
                <span className="text-muted-foreground">
                  When OFF (recommended), AI stages replies in &ldquo;Draft Ready&rdquo; for
                  Approve / Decline review.
                </span>
              </label>
            </div>

            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
              <label
                htmlFor="comment-hide-sensitivity"
                className="block font-semibold text-foreground"
              >
                Auto-Hide Sensitivity
              </label>
              <select
                id="comment-hide-sensitivity"
                value={settingsDraft.autoHideSensitivity}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    autoHideSensitivity: e.target.value as AutoHideSensitivity,
                  })
                }
                className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="balanced">Balanced (Recommended)</option>
                <option value="strict">Strict</option>
                <option value="conservative">Conservative</option>
              </select>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3">
              <input
                id="rule-ig-heart-fallback"
                type="checkbox"
                checked={settingsDraft.igLikeFallbackHeartReply}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    igLikeFallbackHeartReply: e.target.checked,
                  })
                }
                className="mt-0.5 accent-primary cursor-pointer"
              />
              <label htmlFor="rule-ig-heart-fallback" className="cursor-pointer flex-1">
                <strong className="block text-foreground">
                  Instagram Like Fallback (Heart Reply &ldquo;❤️✨&rdquo;)
                </strong>
                <span className="text-muted-foreground">
                  Meta&rsquo;s IG Graph API lacks a comment-like endpoint; enable to post
                  &ldquo;❤️✨&rdquo; when Auto-Reply is ON.
                </span>
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="brand-comment-persona"
              className="block text-xs font-semibold text-foreground"
            >
              Brand Public Comment Persona
            </label>
            <textarea
              id="brand-comment-persona"
              rows={2}
              value={settingsDraft.brandCommentPersona}
              onChange={(e) =>
                setSettingsDraft({ ...settingsDraft, brandCommentPersona: e.target.value })
              }
              className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-ring"
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setRulesOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busyAction === "save_rules"}
              onClick={async () => {
                const ok = await runGlobalAction(
                  "social_comment_settings_update",
                  settingsDraft,
                  "save_rules",
                );
                if (ok) setRulesOpen(false);
              }}
            >
              <CheckCircle2 size={13} />
              Save Rules
            </Button>
          </div>
        </section>
      )}

      {/* Comment & Emoji Intent Simulator (Manager/Admin) */}
      {canManage && simulatorOpen && (
        <section
          className="panel p-4 space-y-3 border-purple-500/30"
          data-testid="social-comment-simulator"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-foreground">
                Comment &amp; Post-Referenced Emoji Simulator
              </h2>
              <p className="text-xs text-muted-foreground">
                Test any Instagram or Facebook post caption + comment safely in dry-run mode.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {hasSimulated && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    void runGlobalAction("social_comment_clear_simulated", {}, "clear_sim")
                  }
                  className="h-7 px-2.5 text-[11px] text-destructive"
                >
                  <Trash2 size={12} /> Clear Simulated
                </Button>
              )}
              <button
                type="button"
                aria-label="Close simulator"
                onClick={() => setSimulatorOpen(false)}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SIMULATOR_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setSimPlatform(preset.platform);
                  setSimMediaType(preset.postMediaType);
                  setSimPostCaption(preset.postCaption);
                  setSimAuthor(preset.authorUsername);
                  setSimCommentText(preset.commentText);
                }}
                className="rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-foreground hover:border-primary/40 hover:bg-primary/10 transition cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await runGlobalAction(
                "social_comment_simulate",
                {
                  platform: simPlatform,
                  postMediaType: simMediaType,
                  postCaption: simPostCaption,
                  authorName: simAuthor,
                  authorUsername: simAuthor,
                  commentText: simCommentText,
                  autoAnalyze: true,
                },
                "simulate",
              );
            }}
            className="grid grid-cols-1 md:grid-cols-12 gap-3"
          >
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="sim-platform" className="text-[11px] font-semibold text-muted-foreground">
                Platform
              </label>
              <select
                id="sim-platform"
                value={simPlatform}
                onChange={(e) => setSimPlatform(e.target.value as SocialPlatform)}
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
              >
                <option value="instagram">Instagram</option>
                <option value="facebook">Facebook</option>
              </select>
            </div>

            <div className="md:col-span-2 space-y-1">
              <label htmlFor="sim-author" className="text-[11px] font-semibold text-muted-foreground">
                Commenter
              </label>
              <input
                id="sim-author"
                type="text"
                value={simAuthor}
                onChange={(e) => setSimAuthor(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                placeholder="@handle or Name"
              />
            </div>

            <div className="md:col-span-4 space-y-1">
              <label htmlFor="sim-post-caption" className="text-[11px] font-semibold text-muted-foreground">
                Posted Caption (Reference Context)
              </label>
              <input
                id="sim-post-caption"
                type="text"
                value={simPostCaption}
                onChange={(e) => setSimPostCaption(e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                placeholder="Caption of the Instagram/Facebook post..."
              />
            </div>

            <div className="md:col-span-4 space-y-1">
              <label htmlFor="sim-comment-text" className="text-[11px] font-semibold text-muted-foreground">
                Comment Text or Emojis
              </label>
              <div className="flex gap-2">
                <input
                  id="sim-comment-text"
                  type="text"
                  required
                  value={simCommentText}
                  onChange={(e) => setSimCommentText(e.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs"
                  placeholder="Type comment or emojis e.g. 🔥😍 or 🤮💩"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busyAction === "simulate" || !simCommentText.trim()}
                  className="h-9 px-3 text-xs shrink-0"
                >
                  <Sparkles size={13} />
                  Run AI
                </Button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Streamlined Filter & Selection Bar */}
      <div className="panel p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-border bg-muted/40 p-0.5 gap-0.5">
            {(
              [
                ["all", `All (${summary.instagramCount + summary.facebookCount})`],
                ["instagram", `Instagram (${summary.instagramCount})`],
                ["facebook", `Facebook (${summary.facebookCount})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setPlatformFilter(val);
                  setPostFilter("");
                  setPage(1);
                }}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  platformFilter === val
                    ? val === "instagram"
                      ? "bg-pink-600 text-white shadow-xs"
                      : val === "facebook"
                        ? "bg-blue-600 text-white shadow-xs"
                        : "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[240px]">
            <div className="relative flex-1 max-w-xs min-w-[170px]">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search comment, author, post…"
                className="h-8 w-full rounded-lg border border-input bg-background pl-8 pr-3 text-xs text-foreground outline-none focus:border-ring"
              />
            </div>

            <select
              aria-label="Filter by sentiment"
              value={sentimentFilter}
              onChange={(e) => {
                setSentimentFilter(e.target.value);
                setPage(1);
              }}
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
            >
              <option value="all">All Sentiments</option>
              <option value="positive_group">Positive ({summary.sentimentCounts.positive})</option>
              <option value="neutral_mixed">
                Neutral / Mixed ({summary.sentimentCounts.neutralMixed})
              </option>
              <option value="negative_group">Negative ({summary.sentimentCounts.negative})</option>
              <option value="very_negative">Very Negative</option>
              <option value="pending">Pending</option>
            </select>

            {posts.length > 0 && (
              <select
                aria-label="Filter by post"
                value={postFilter}
                onChange={(e) => {
                  setPostFilter(e.target.value);
                  setPage(1);
                }}
                className="h-8 max-w-[200px] rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="">All Posts ({posts.length})</option>
                {posts.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.platform === "instagram" ? "IG" : "FB"}]{" "}
                    {(p.caption || p.externalPostId).slice(0, 38)} ({p.commentCount})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Status Pills + Compact Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", `All (${summary.total})`],
                ["needs_review", `Needs Review (${summary.needsReviewCount})`],
                ["draft_ready", `Draft Ready (${summary.draftReadyCount})`],
                ["escalated", `Hide Suggested (${summary.escalatedCount})`],
                ["hidden", `Hidden (${summary.totalHiddenCount})`],
                ["replied", `Replied (${summary.repliedCount})`],
                ["liked_only", `Liked (${summary.likedOnlyCount})`],
                ["ignored", `Left Be (${summary.ignoredCount})`],
                ["declined", `Declined (${summary.declinedCount})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setStatusFilter(val);
                  setPage(1);
                }}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition cursor-pointer ${
                  statusFilter === val
                    ? val === "hidden"
                      ? "bg-destructive text-white border-destructive"
                      : val === "escalated"
                        ? "bg-orange-600 text-white border-orange-600"
                        : val === "declined"
                          ? "bg-rose-600 text-white border-rose-600"
                          : "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-muted-foreground border-border hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setEmojiFilter((prev) =>
                  prev === "all" ? "has_emojis" : prev === "has_emojis" ? "emoji_only" : "all",
                );
                setPage(1);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition cursor-pointer ${
                emojiFilter !== "all"
                  ? "border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <Smile size={11} />
              {emojiFilter === "emoji_only"
                ? `Emoji-Only (${summary.emojiOnlyCount})`
                : emojiFilter === "has_emojis"
                  ? `Has Emojis (${summary.emojiCommentsCount})`
                  : "Emoji"}
            </button>

            <button
              type="button"
              onClick={() => {
                setHarmfulOnly((v) => !v);
                setPage(1);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition cursor-pointer ${
                harmfulOnly
                  ? "border-destructive/50 bg-destructive/15 text-destructive"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <ShieldAlert size={11} />
              Harmful ({summary.harmfulCount})
            </button>
          </div>
        </div>

        {/* Bulk Selection Toolbar */}
        {comments.length > 0 && (
          <div
            data-testid="social-comments-selection-bar"
            className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="bulk-select-all-btn"
                onClick={selectAllVisible}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-muted cursor-pointer"
              >
                {allVisibleSelected ? (
                  <CheckSquare size={13} className="text-primary" />
                ) : (
                  <Square size={13} className="text-muted-foreground" />
                )}
                {allVisibleSelected ? "Deselect All" : `Select All (${comments.length})`}
              </button>

              {visibleDraftIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(visibleDraftIds))}
                  className="rounded-lg border border-primary/30 bg-primary/5 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 cursor-pointer"
                >
                  Select Drafts ({visibleDraftIds.length})
                </button>
              )}

              {visibleHideSuggestedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(visibleHideSuggestedIds))}
                  className="rounded-lg border border-orange-500/35 bg-orange-500/5 px-2 py-1 text-[11px] font-medium text-orange-700 dark:text-orange-300 hover:bg-orange-500/15 cursor-pointer"
                >
                  Select Hide Suggested ({visibleHideSuggestedIds.length})
                </button>
              )}

              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Clear ({selectedIds.size})
                </button>
              )}
            </div>

            <span className="text-[11px] text-muted-foreground">
              {selectedIds.size > 0
                ? `${selectedIds.size} selected for bulk action`
                : `Showing ${comments.length} of ${filteredTotal} comment${filteredTotal === 1 ? "" : "s"}`}
            </span>
          </div>
        )}
      </div>

      {/* Sticky Bulk Action Bar (visible whenever 1+ comments are selected) */}
      {selectedIds.size > 0 && (
        <div
          data-testid="social-comments-bulk-bar"
          className="sticky top-2 z-30 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/45 bg-card/95 backdrop-blur px-3.5 py-2.5 shadow-md"
        >
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">
              {selectedIds.size} selected
            </span>
            <span className="text-xs text-muted-foreground hidden sm:inline">
              Choose a bulk action — updates sync immediately for Admins &amp; Support Agents
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {selectedDraftCount > 0 && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="bulk-approve-reply-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction("approve_reply")}
                className="h-7 px-2.5 text-[11px]"
              >
                <CheckCircle2 size={12} />
                {busyAction === "bulk_approve_reply"
                  ? "Sending…"
                  : `Approve & Send (${selectedDraftCount})`}
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="bulk-decline-btn"
              disabled={Boolean(busyAction)}
              onClick={() => {
                setBulkDeclineReason("");
                setBulkDeclineHide(false);
                setBulkDeclineOpen(true);
              }}
              className="h-7 px-2.5 text-[11px] border-destructive/45 text-destructive hover:bg-destructive/10"
            >
              <XCircle size={12} />
              Bulk Decline…
            </Button>

            {selectedVisibleCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="bulk-hide-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction("hide")}
                className="h-7 px-2.5 text-[11px] text-destructive hover:bg-destructive/10"
              >
                <EyeOff size={12} />
                {busyAction === "bulk_hide" ? "Hiding…" : `Hide (${selectedVisibleCount})`}
              </Button>
            )}

            {selectedHiddenCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="bulk-unhide-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction("unhide")}
                className="h-7 px-2.5 text-[11px]"
              >
                <Eye size={12} />
                {busyAction === "bulk_unhide" ? "Unhiding…" : `Unhide (${selectedHiddenCount})`}
              </Button>
            )}

            {selectedVisibleCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="bulk-like-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction("like")}
                className="h-7 px-2.5 text-[11px]"
              >
                <Heart size={12} />
                Like
              </Button>
            )}

            {selectedVisibleCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="bulk-ignore-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction("ignore")}
                className="h-7 px-2.5 text-[11px]"
              >
                Leave Be
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="bulk-analyze-btn"
              disabled={Boolean(busyAction)}
              onClick={() => void runBulkAction("analyze")}
              className="h-7 px-2.5 text-[11px]"
            >
              <Sparkles size={12} />
              {busyAction === "bulk_analyze" ? "Analyzing…" : "Re-analyze"}
            </Button>
          </div>
        </div>
      )}

      {/* Bulk Decline Modal (Mandatory Reason — Visible to Admin) */}
      {bulkDeclineOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          data-testid="bulk-decline-modal"
        >
          <div className="panel w-full max-w-md p-5 space-y-4 shadow-xl border-destructive/35">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                  <XCircle size={15} className="text-destructive" />
                  Bulk Decline {selectedIds.size} Comment{selectedIds.size === 1 ? "" : "s"}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  A reason is <strong>mandatory</strong> and will be logged permanently so
                  Administrators can review why these suggestions were declined.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkDeclineOpen(false)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted cursor-pointer"
                aria-label="Close bulk decline dialog"
              >
                <X size={15} />
              </button>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="bulk-decline-reason-input"
                className="block text-xs font-semibold text-foreground"
              >
                Reason for declining <span className="text-destructive">*</span>
              </label>
              <textarea
                ref={bulkDeclineInputRef}
                id="bulk-decline-reason-input"
                rows={3}
                required
                value={bulkDeclineReason}
                onChange={(e) => setBulkDeclineReason(e.target.value)}
                placeholder="Explain why you are declining these AI suggestions (e.g. already replied manually, wrong pricing mentioned, spam comment)…"
                className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-ring"
              />
              {bulkDeclineReason.trim().length > 0 && bulkDeclineReason.trim().length < 3 && (
                <p className="text-[11px] text-destructive">
                  Enter at least 3 characters for the decline reason.
                </p>
              )}
            </div>

            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={bulkDeclineHide}
                onChange={(e) => setBulkDeclineHide(e.target.checked)}
                className="accent-destructive cursor-pointer"
              />
              <span>Also hide these comments on Instagram / Facebook</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setBulkDeclineOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="confirm-bulk-decline-btn"
                disabled={Boolean(busyAction) || bulkDeclineReason.trim().length < 3}
                onClick={() =>
                  void runBulkAction("decline", {
                    declineReason: bulkDeclineReason.trim(),
                    hideAfterDecline: bulkDeclineHide,
                  })
                }
                className="bg-destructive hover:bg-destructive/90 text-white"
              >
                <XCircle size={13} />
                {busyAction === "bulk_decline"
                  ? "Declining…"
                  : bulkDeclineHide
                    ? `Decline & Hide (${selectedIds.size})`
                    : `Confirm Bulk Decline (${selectedIds.size})`}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Comments Feed */}
      {loading && comments.length === 0 ? (
        <div className="panel p-10 text-center text-xs text-muted-foreground">
          Loading Instagram &amp; Facebook comments…
        </div>
      ) : comments.length === 0 ? (
        <div className="panel p-10 text-center space-y-2">
          <MessageCircle size={26} className="mx-auto text-muted-foreground/60" />
          <p className="text-sm font-semibold text-foreground">No social comments match this filter</p>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Click <strong>Sync Live Status</strong> to pull the latest Instagram &amp; Facebook
            comments, replies, and hide states, or clear your filters above.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {comments.map((c) => {
            const sentMeta = SENTIMENT_META[c.sentiment] || SENTIMENT_META.pending;
            const rawStatusMeta = STATUS_META[c.moderationStatus] || STATUS_META.pending;
            const statusMeta =
              c.moderationStatus === "liked_only" && !c.isLiked && c.likeStatus === "none"
                ? { ...rawStatusMeta, label: "Like Suggested" }
                : rawStatusMeta;
            const isHideSuggested =
              !c.isHidden &&
              (c.moderationStatus === "escalated" ||
                ((c.aiRecommendedAction === "auto_hide" ||
                  c.aiRecommendedAction === "hide_and_escalate") &&
                  c.moderationStatus !== "ignored" &&
                  c.moderationStatus !== "unhidden" &&
                  c.moderationStatus !== "replied"));
            const isBusy = busyCommentId === c.id;
            const isSelected = selectedIds.has(c.id);
            const draftValue =
              replyDrafts[c.id] !== undefined ? replyDrafts[c.id] : c.aiReplyDraft;
            const showComposer =
              openComposerIds[c.id] ||
              (!c.isHidden &&
                c.replyStatus !== "sent" &&
                (c.moderationStatus === "draft_ready" ||
                  c.aiRecommendedAction === "reply" ||
                  c.aiRecommendedAction === "like_and_reply"));
            const isSimulated = c.externalCommentId.startsWith("sim_");
            const showAiDetails = Boolean(expandedDetailsIds[c.id]) || (c.hasEmojis && Boolean(c.emojiIntentAnalysis));
            const inlineErr = commentErrors[c.id] || c.lastError;

            return (
              <article
                key={c.id}
                data-testid={`social-comment-card-${c.id}`}
                className={`panel p-3.5 space-y-2.5 transition ${
                  isSelected
                    ? "ring-2 ring-primary/50 border-primary/50"
                    : c.isHidden
                      ? "border-destructive/30 bg-destructive/[0.02]"
                      : c.moderationStatus === "draft_ready"
                        ? "border-primary/35"
                        : ""
                }`}
              >
                {/* Zone 1: Clean Header Row (Checkbox, Platform, Author, Time, Status & Sentiment) */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      aria-label={`Select comment from ${c.authorName || c.authorUsername || "user"}`}
                      data-testid={`select-comment-${c.id}`}
                      onClick={() => toggleSelect(c.id)}
                      className="shrink-0 text-muted-foreground hover:text-primary cursor-pointer"
                    >
                      {isSelected ? (
                        <CheckSquare size={16} className="text-primary" />
                      ) : (
                        <Square size={16} />
                      )}
                    </button>

                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide shrink-0 ${
                        c.platform === "instagram"
                          ? "bg-pink-500/15 text-pink-700 dark:text-pink-300 border border-pink-500/30"
                          : "bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30"
                      }`}
                    >
                      {c.platform === "instagram" ? "IG" : "FB"}
                    </span>

                    <span className="text-xs font-bold text-foreground truncate">
                      {c.authorName || c.authorUsername || "User"}
                    </span>
                    {c.authorUsername && c.authorUsername !== c.authorName && (
                      <span className="text-[11px] text-muted-foreground font-mono hidden sm:inline">
                        {c.authorUsername}
                      </span>
                    )}
                    <span className="text-[11px] text-muted-foreground shrink-0">
                      · {formatCommentTime(c.commentedAt)}
                    </span>
                    {isSimulated && (
                      <span className="rounded-full border border-purple-500/35 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                        Sim
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}
                    >
                      {statusMeta.label}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${sentMeta.cls}`}
                    >
                      {sentMeta.label}
                    </span>
                    {(c.isHarmful || c.harmSeverity !== "none") && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-destructive/45 bg-destructive/15 px-2 py-0.5 text-[10px] font-bold text-destructive">
                        <AlertTriangle size={10} />
                        {c.harmSeverity.toUpperCase()}
                      </span>
                    )}
                    {c.isLiked && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-pink-500/35 bg-pink-500/10 px-2 py-0.5 text-[10px] font-semibold text-pink-700 dark:text-pink-300">
                        <Heart size={10} className="fill-current" /> Liked
                      </span>
                    )}
                  </div>
                </div>

                {/* Zone 2: Compact Post Reference + Comment Body + Collapsible AI Insights */}
                <div className="space-y-2 pl-6">
                  {c.post && (
                    <div className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1.5">
                      {c.post.mediaUrl ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={c.post.mediaUrl}
                          alt="Post preview"
                          className="size-8 shrink-0 rounded object-cover border border-border"
                        />
                      ) : (
                        <span className="flex size-8 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground border border-border">
                          <ImageIcon size={13} />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] text-foreground/80 truncate">
                          <span className="font-semibold text-muted-foreground mr-1.5">
                            {c.post.mediaType || "POST"}:
                          </span>
                          {c.post.caption || "(No caption)"}
                        </p>
                        {c.parentCommentText && (
                          <p className="text-[10px] text-muted-foreground italic truncate">
                            Replying to: &ldquo;{c.parentCommentText.slice(0, 110)}&rdquo;
                          </p>
                        )}
                      </div>
                      {c.post.permalink && /^https?:\/\//i.test(c.post.permalink) && (
                        <a
                          href={c.post.permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline shrink-0"
                        >
                          Post <ExternalLink size={10} />
                        </a>
                      )}
                    </div>
                  )}

                  {/* Comment Text */}
                  <div
                    className={`rounded-xl border border-border/70 bg-background px-3 py-2 ${
                      c.emojiOnly ? "text-xl tracking-wider" : "text-sm text-foreground"
                    }`}
                  >
                    {c.commentText || (
                      <span className="text-xs text-muted-foreground italic">
                        (Empty / media comment)
                      </span>
                    )}
                  </div>

                  {/* Compact AI Summary Line + Expandable Reasoning */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md border border-border bg-muted/40 px-2 py-0.5 font-medium text-foreground/90">
                        {INTENT_LABELS[c.intent] || c.intent.replace(/_/g, " ")}
                      </span>
                      <span className="rounded-md border border-primary/25 bg-primary/8 px-2 py-0.5 font-medium text-primary">
                        AI: {ACTION_LABELS[c.aiRecommendedAction] || c.aiRecommendedAction}
                      </span>
                      {c.hasEmojis && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-purple-500/30 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:text-purple-300">
                          {Array.from(new Set(c.emojisExtracted)).slice(0, 5).join(" ")}
                        </span>
                      )}
                      {c.likeStatus === "not_supported_by_ig_api" && (
                        <span className="rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-300">
                          IG Like N/A
                        </span>
                      )}
                    </div>

                    {(c.aiReasoning || c.emojiIntentAnalysis || c.harmFlags.length > 0) && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDetailsIds((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        AI Details
                        {showAiDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>
                    )}
                  </div>

                  {showAiDetails && (
                    <div className="rounded-xl border border-border/60 bg-muted/20 px-3 py-2 space-y-1.5 text-xs">
                      {c.hasEmojis && c.emojiIntentAnalysis && (
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300">
                            Post-Referenced Emoji Intent Analysis
                          </div>
                          <p className="text-foreground/90">{c.emojiIntentAnalysis}</p>
                        </div>
                      )}
                      {c.aiReasoning && (
                        <p className="text-muted-foreground">{c.aiReasoning}</p>
                      )}
                      {c.harmFlags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {c.harmFlags.map((flag) => (
                            <span
                              key={flag}
                              className="rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-mono text-destructive"
                            >
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Hidden Status Indicator */}
                  {c.isHidden && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-1.5 text-[11px] font-medium text-destructive">
                      <EyeOff size={12} className="shrink-0" />
                      <span>
                        <strong>{formatHiddenSourceLabel(c.hiddenBy, c.platform)}:</strong>{" "}
                        {c.hiddenReason || "Hidden from public post"}
                        {c.hiddenAt ? ` · ${formatCommentTime(c.hiddenAt)}` : ""}
                      </span>
                    </div>
                  )}

                  {/* Declined Audit Callout (Visible to Admin & Support Agents) */}
                  {c.declinedReason && (
                    <div
                      data-testid={`declined-reason-callout-${c.id}`}
                      className="rounded-xl border border-rose-500/35 bg-rose-500/8 px-3 py-2 space-y-1 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                        <span>
                          Declined by {c.declinedByName || c.declinedBy || "Team"}
                        </span>
                        {c.declinedAt && <span>{formatCommentTime(c.declinedAt)}</span>}
                      </div>
                      <p className="text-foreground">
                        <strong>Reason:</strong> {c.declinedReason}
                      </p>
                      {c.declinedDraftSnapshot && (
                        <p className="text-[11px] text-muted-foreground italic">
                          Declined AI draft: &ldquo;{c.declinedDraftSnapshot}&rdquo;
                        </p>
                      )}
                    </div>
                  )}

                  {/* Published Reply Display (Team, AI, OR Native Manual Reply on IG/FB) */}
                  {c.replyStatus === "sent" && c.replyText && (
                    <div className="rounded-xl border border-success/35 bg-success/10 px-3 py-2 space-y-0.5">
                      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-success">
                        <span>
                          Published Reply ({formatReplySourceLabel(c.repliedBy, c.platform)})
                        </span>
                        {c.repliedAt && <span>{formatCommentTime(c.repliedAt)}</span>}
                      </div>
                      <p className="text-xs text-foreground">{c.replyText}</p>
                    </div>
                  )}

                  {/* Inline Meta API / Action Error */}
                  {inlineErr && (
                    <div
                      role="alert"
                      className="flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-[11px] font-medium text-destructive"
                    >
                      <AlertTriangle size={12} className="shrink-0" />
                      <span>{inlineErr}</span>
                    </div>
                  )}

                  {/* AI Hide Suggestion Callout */}
                  {isHideSuggested && (
                    <div
                      data-testid={`hide-suggestion-banner-${c.id}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange-500/45 bg-orange-500/10 px-3 py-2"
                    >
                      <div className="text-xs">
                        <div className="flex items-center gap-1.5 font-bold text-orange-800 dark:text-orange-300">
                          <EyeOff size={13} />
                          <span>AI Suggests Hiding This Comment — Awaiting Your Approval</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          data-testid={`approve-hide-comment-${c.id}`}
                          onClick={() =>
                            void runCommentAction(c.id, "social_comment_hide", {
                              hide: true,
                              reason:
                                c.aiReasoning ||
                                `Approved AI hide suggestion (${c.intent.replace(/_/g, " ")})`,
                            })
                          }
                          className="h-7 px-2.5 text-[11px] bg-destructive hover:bg-destructive/90 text-white"
                        >
                          <EyeOff size={12} />
                          {isBusy ? "Hiding…" : "Approve & Hide"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void runCommentAction(c.id, "social_comment_ignore")}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <Eye size={12} />
                          Keep Visible
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* AI Draft Approval / Dashboard Reply Composer */}
                  {showComposer && (
                    <div className="space-y-2 rounded-xl border border-primary/25 bg-primary/[0.03] p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-primary">
                          <Sparkles size={12} />
                          {c.replyStatus === "draft" && c.aiReplyDraft
                            ? "AI Proposed Public Reply — Awaiting Your Approval"
                            : `Reply on ${c.platform === "instagram" ? "Instagram" : "Facebook"}`}
                        </span>
                        {openComposerIds[c.id] && !(c.replyStatus === "draft" && c.aiReplyDraft) && (
                          <button
                            type="button"
                            onClick={() =>
                              setOpenComposerIds((prev) => ({ ...prev, [c.id]: false }))
                            }
                            className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            Close
                          </button>
                        )}
                      </div>

                      <textarea
                        rows={2}
                        value={draftValue}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        placeholder={`Write a crisp public reply for ${c.platform === "instagram" ? "Instagram" : "Facebook"}…`}
                        className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-ring"
                      />

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isBusy || !draftValue.trim()}
                          data-testid={`approve-comment-reply-${c.id}`}
                          onClick={() =>
                            void runCommentAction(c.id, "social_comment_reply", {
                              replyText: draftValue,
                              alsoLike: false,
                            })
                          }
                          className="h-7 px-2.5 text-[11px]"
                        >
                          {c.replyStatus === "draft" && c.aiReplyDraft ? (
                            <>
                              <CheckCircle2 size={12} />
                              {isBusy ? "Sending…" : "Approve & Send"}
                            </>
                          ) : (
                            <>
                              <Send size={11} />
                              {isBusy ? "Sending…" : "Send Reply"}
                            </>
                          )}
                        </Button>

                        {c.platform === "facebook" && !c.isLiked && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy || !draftValue.trim()}
                            onClick={() =>
                              void runCommentAction(c.id, "social_comment_reply", {
                                replyText: draftValue,
                                alsoLike: true,
                              })
                            }
                            className="h-7 px-2.5 text-[11px]"
                          >
                            <ThumbsUp size={11} />
                            Like &amp; Send
                          </Button>
                        )}

                        {c.replyStatus === "draft" && c.aiReplyDraft && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            data-testid={`decline-comment-reply-${c.id}`}
                            onClick={() =>
                              setDeclineOpenIds((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                            }
                            className="h-7 px-2.5 text-[11px] border-destructive/40 text-destructive hover:bg-destructive/10"
                          >
                            <XCircle size={12} />
                            Decline
                          </Button>
                        )}
                      </div>

                      {/* Inline Decline / Rewrite Panel */}
                      {declineOpenIds[c.id] && (
                        <div
                          data-testid={`decline-comment-panel-${c.id}`}
                          className="mt-2 space-y-2 rounded-xl border border-destructive/30 bg-destructive/[0.04] p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-destructive">
                              Decline AI Draft (Reason logged for Admin)
                            </span>
                            <button
                              type="button"
                              aria-label="Close decline panel"
                              onClick={() =>
                                setDeclineOpenIds((prev) => ({ ...prev, [c.id]: false }))
                              }
                              className="rounded p-0.5 text-muted-foreground hover:bg-muted cursor-pointer"
                            >
                              <X size={12} />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={declineReasons[c.id] || ""}
                              onChange={(e) =>
                                setDeclineReasons((prev) => ({ ...prev, [c.id]: e.target.value }))
                              }
                              placeholder="Reason for declining (visible to Admin)…"
                              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                            />
                            <input
                              type="text"
                              value={declineInstructions[c.id] || ""}
                              onChange={(e) =>
                                setDeclineInstructions((prev) => ({
                                  ...prev,
                                  [c.id]: e.target.value,
                                }))
                              }
                              placeholder="Optional instruction to rewrite draft with AI…"
                              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                            />
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={
                                isBusy ||
                                (!(declineReasons[c.id] || "").trim() &&
                                  !(declineInstructions[c.id] || "").trim())
                              }
                              onClick={() =>
                                void runCommentAction(c.id, "social_comment_redraft", {
                                  declineReason: declineReasons[c.id] || "",
                                  instruction: declineInstructions[c.id] || "",
                                })
                              }
                              className="h-7 px-2 text-[11px]"
                            >
                              <Sparkles size={11} />
                              Rewrite with AI
                            </Button>

                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              data-testid={`confirm-decline-discard-${c.id}`}
                              onClick={() =>
                                void runCommentAction(c.id, "social_comment_decline", {
                                  declineReason: declineReasons[c.id] || "",
                                })
                              }
                              className="h-7 px-2 text-[11px] text-destructive border-destructive/40 hover:bg-destructive/10"
                            >
                              <XCircle size={11} />
                              Decline &amp; Discard
                            </Button>

                            {!c.isHidden && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  void runCommentAction(c.id, "social_comment_decline", {
                                    declineReason: declineReasons[c.id] || "",
                                    hideAfterDecline: true,
                                  })
                                }
                                className="h-7 px-2 text-[11px] text-destructive border-destructive/40 hover:bg-destructive/10"
                              >
                                <EyeOff size={11} />
                                Decline &amp; Hide
                              </Button>
                            )}

                            {draftValue.trim() && draftValue.trim() !== c.aiReplyDraft.trim() && (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                disabled={isBusy}
                                onClick={() =>
                                  void runCommentAction(c.id, "social_comment_decline", {
                                    declineReason: declineReasons[c.id] || "",
                                    correctedReply: draftValue.trim(),
                                  })
                                }
                                className="h-7 px-2 text-[11px]"
                              >
                                <Send size={11} />
                                Decline &amp; Send Edited
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Zone 3: Clean Action Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/50">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!showComposer && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            setOpenComposerIds((prev) => ({ ...prev, [c.id]: true }))
                          }
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <MessageCircle size={11} />
                          {c.replyStatus === "sent" ? "Reply Again" : "Reply"}
                        </Button>
                      )}

                      {!c.isLiked && !c.isHidden && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void runCommentAction(c.id, "social_comment_like")}
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <Heart size={11} />
                          Like
                        </Button>
                      )}

                      {c.isHidden ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          data-testid={`unhide-comment-${c.id}`}
                          onClick={() =>
                            void runCommentAction(c.id, "social_comment_hide", { hide: false })
                          }
                          className="h-7 px-2.5 text-[11px]"
                        >
                          <Eye size={11} />
                          {isBusy ? "Working…" : "Unhide"}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          data-testid={`hide-comment-${c.id}`}
                          onClick={() =>
                            void runCommentAction(c.id, "social_comment_hide", {
                              hide: true,
                              reason: "Hidden manually from Social Comments dashboard",
                            })
                          }
                          className="h-7 px-2.5 text-[11px] text-destructive hover:bg-destructive/10"
                        >
                          <EyeOff size={11} />
                          {isBusy ? "Hiding…" : "Hide"}
                        </Button>
                      )}

                      {c.moderationStatus !== "ignored" &&
                        !c.isHidden &&
                        c.replyStatus !== "sent" && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => void runCommentAction(c.id, "social_comment_ignore")}
                            className="h-7 px-2.5 text-[11px]"
                          >
                            Leave Be
                          </Button>
                        )}
                    </div>

                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void runCommentAction(c.id, "social_comment_analyze")}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      <Sparkles size={11} />
                      {isBusy ? "Working…" : "Re-analyze"}
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}

          {/* Pagination Footer */}
          {filteredTotal > 0 && (
            <div className="panel px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                Showing{" "}
                <strong className="text-foreground">
                  {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, filteredTotal)}
                </strong>{" "}
                of <strong className="text-foreground">{filteredTotal}</strong> comment
                {filteredTotal === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Comments per page"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="h-7 rounded-lg border border-input bg-background px-2 text-xs text-foreground"
                >
                  <option value={100}>100 / page</option>
                  <option value={250}>250 / page</option>
                  <option value={500}>500 / page</option>
                  <option value={1000}>1,000 / page</option>
                </select>
                {totalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={page <= 1 || loading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      Prev
                    </Button>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {page} / {totalPages}
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={page >= totalPages || loading}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Bottom-Right Toast so action results & Meta errors are ALWAYS visible even when scrolled */}
      {(notice || error) && (
        <div className="fixed bottom-4 right-4 z-40 max-w-md space-y-2">
          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-xl border border-destructive/45 bg-card px-3.5 py-2.5 text-xs text-destructive shadow-lg"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError("")}
                className="rounded p-0.5 hover:bg-destructive/10 cursor-pointer shrink-0"
                aria-label="Dismiss error toast"
              >
                <X size={13} />
              </button>
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="flex items-start justify-between gap-3 rounded-xl border border-success/45 bg-card px-3.5 py-2.5 text-xs text-success shadow-lg"
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice("")}
                className="rounded p-0.5 hover:bg-success/10 cursor-pointer shrink-0"
                aria-label="Dismiss notice toast"
              >
                <X size={13} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
