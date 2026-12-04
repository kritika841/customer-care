"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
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
  ThumbsUp,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "./ui/button";
import { readJson, requestErrorMessage } from "../lib/http";
import type {
  AutoHideSensitivity,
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
    label: "Pending Analysis",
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
    label: "Auto-Hidden by AI",
    cls: "border-destructive/50 bg-destructive/15 text-destructive",
  },
  hidden_manual: {
    label: "Hidden Manually",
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
  auto_hide: "Auto-Hide",
  hide_and_escalate: "Auto-Hide & Escalate",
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
    postCaption: "Start your morning pooja with Satmi Bambooless Incense Sticks ✨ Pure Gulab, Chandan & Oudh fragrances. Shop at satmi.in!",
    authorUsername: "@ananya_bhakti",
    commentText: "🔥🔥😍😍🙏✨",
  },
  {
    label: "IG Post + Hostile Emojis (Auto-Hide)",
    platform: "instagram",
    postMediaType: "REEL",
    postCaption: "Govt. Lab Certified Original Karungali Malai ✨ Buy any 2 Karungali items at ₹999 on satmi.in!",
    authorUsername: "@troll_acc99",
    commentText: "🤮💩🤡👎",
  },
  {
    label: "FB Bundle Offer + Playful 💸😭 (Post-Context Positive)",
    platform: "facebook",
    postMediaType: "POST",
    postCaption: "Satmi Bambooless Incense Bundle Offer is LIVE! Pick any 3 fragrances (300 sticks) at ₹999 + Free 5 Mukhi Rudraksha on every order.",
    authorUsername: "Riya Sharma",
    commentText: "💸😭🛍️",
  },
  {
    label: "IG Apology + Sarcastic 😂😂 (Auto-Hide)",
    platform: "instagram",
    postMediaType: "IMAGE",
    postCaption: "We sincerely apologize for the shipping delay caused by heavy rains this week. Our logistics team is expediting every parcel.",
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
    postCaption: "Bring home pure bambooless incense sticks for your daily pooja — 6 divine fragrances on satmi.in ✨",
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

export default function SocialCommentsView({
  canManage,
  approvalModeEnabled,
  onRefreshDashboard,
}: {
  canManage: boolean;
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

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openComposerIds, setOpenComposerIds] = useState<Record<string, boolean>>({});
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

  const loadComments = useCallback(async () => {
    setLoading(true);
    setError("");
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

      setComments(res.comments || []);
      setPosts(res.posts || []);
      setFilteredTotal(Number(res.filteredTotal ?? res.comments?.length ?? 0));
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
    } catch (e) {
      setError(requestErrorMessage(e, "Failed to load social comments"));
    } finally {
      setLoading(false);
    }
  }, [platformFilter, statusFilter, sentimentFilter, postFilter, emojiFilter, harmfulOnly, search, page, pageSize]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadComments();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadComments]);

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
      await loadComments();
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
    try {
      const res = await readJson<{ ok: boolean; notice?: string; replyDraft?: string }>(
        await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, commentId, ...payload }),
        }),
      );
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
      if (action === "social_comment_reply") {
        setDeclineOpenIds((prev) => ({ ...prev, [commentId]: false }));
        setOpenComposerIds((prev) => ({ ...prev, [commentId]: false }));
      }
      await loadComments();
      onRefreshDashboard();
      return true;
    } catch (e) {
      setError(requestErrorMessage(e, "Comment moderation action failed"));
      return false;
    } finally {
      setBusyCommentId("");
    }
  }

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
  const negPct = totalAnalyzedSentiment
    ? Math.max(0, 100 - posPct - neuPct)
    : 0;

  const hasSimulated = comments.some((c) => c.externalCommentId.startsWith("sim_"));
  const igConn = connections.find((c) => c.channel === "instagram");
  const fbConn = connections.find((c) => c.channel === "facebook");
  const effectiveApprovalMode =
    typeof approvalModeEnabled === "boolean"
      ? approvalModeEnabled
      : settings?.approvalModeEnabled !== false;

  return (
    <div className="space-y-4" data-testid="social-comments-view">
      {/* Header + Summary KPIs */}
      <div className="panel p-4 space-y-4">
        {effectiveApprovalMode && (
          <div
            data-testid="comments-approval-mode-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/35 bg-primary/10 px-3.5 py-2 text-xs text-primary"
          >
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} className="shrink-0" />
              <span>
                <strong>Approval Mode is ON (Suggest-Only):</strong> AI only{" "}
                <strong>suggests replies</strong> and <strong>suggests which comments to hide</strong>{" "}
                — it will <strong>never</strong> hide, reply to, or like any comment on Instagram or
                Facebook on its own.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {summary.escalatedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("escalated");
                    setPage(1);
                  }}
                  className="rounded-full bg-orange-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:opacity-90 cursor-pointer"
                >
                  Review {summary.escalatedCount} Hide Suggestion
                  {summary.escalatedCount === 1 ? "" : "s"}
                </button>
              )}
              {summary.draftReadyCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("draft_ready");
                    setPage(1);
                  }}
                  className="rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                >
                  Review {summary.draftReadyCount} Pending Draft
                  {summary.draftReadyCount === 1 ? "" : "s"}
                </button>
              )}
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
                  className="rounded-full border border-primary/40 bg-background px-2.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10 disabled:opacity-50 cursor-pointer"
                  title="Re-run AI moderation on all pending drafts & hide suggestions using live store prices and rules"
                >
                  {busyAction === "redraft_all" ? "Refreshing…" : "Refresh Drafts with Live Prices"}
                </button>
              )}
              {summary.autoHiddenCount > 0 && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() =>
                    void runGlobalAction("social_comment_revert_ai_hides", {}, "revert_ai_hides")
                  }
                  className="rounded-full border border-destructive/50 bg-destructive px-2.5 py-0.5 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  title="Unhide all comments previously hidden by AI on Instagram & Facebook"
                >
                  {busyAction === "revert_ai_hides"
                    ? "Unhiding…"
                    : `Unhide ${summary.autoHiddenCount} AI-Hidden`}
                </button>
              )}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-pink-500/15 text-pink-600 dark:text-pink-300 border border-pink-500/30">
              <MessageCircle size={20} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold text-foreground">
                  Social Comments &amp; AI Moderation
                </h1>
                <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold text-primary">
                  Separated from DMs &amp; Tickets
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Instagram &amp; Facebook post comments with AI intent classification, post-referenced
                emoji analysis, sentiment triage, auto-hiding for negative/abusive/harmful comments,
                and smart reply or like-and-leave-be actions.
              </p>
              <div className="flex flex-wrap items-center gap-3 mt-1.5 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`size-2 rounded-full ${igConn?.connected ? "bg-success" : "bg-amber-500"}`}
                  />
                  Instagram: {igConn?.connected ? igConn.username || igConn.accountName : "Not connected"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`size-2 rounded-full ${fbConn?.connected ? "bg-success" : "bg-amber-500"}`}
                  />
                  Facebook: {fbConn?.connected ? fbConn.accountName : "Not connected"}
                </span>
                {settings && (
                  <span className="inline-flex items-center gap-1 text-foreground/80 font-medium">
                    {effectiveApprovalMode ? (
                      <>
                        <ShieldCheck size={12} className="text-primary" />
                        Suggest-Only Mode (Approval ON — no auto-hide or auto-reply)
                      </>
                    ) : settings.autoHideNegativeHarmful ? (
                      <>
                        <ShieldCheck size={12} className="text-success" />
                        Auto-Hide ON ({settings.autoHideSensitivity})
                      </>
                    ) : (
                      <>
                        <ShieldAlert size={12} className="text-amber-600" />
                        Auto-Hide OFF
                      </>
                    )}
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
              title="Sync all-time comments across all Instagram & Facebook posts"
              onClick={() => void runGlobalAction("social_comments_sync", { lookbackDays: 0 }, "sync")}
              className="h-8 px-3 text-xs"
            >
              <RefreshCw size={13} className={busyAction === "sync" ? "spin" : ""} />
              Sync All Comments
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
              Analyze Pending{summary.pendingCount > 0 ? ` (${summary.pendingCount})` : ""}
            </Button>

            {canManage && (
              <>
                <Button
                  type="button"
                  variant={simulatorOpen ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => setSimulatorOpen((v) => !v)}
                  className="h-8 px-3 text-xs"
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
                  className="h-8 px-3 text-xs"
                  data-testid="toggle-comment-rules"
                >
                  <SlidersHorizontal size={13} />
                  AI Rules
                </Button>
              </>
            )}
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-xl border border-border bg-muted/30 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Total Comments
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.total}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              IG {summary.instagramCount} · FB {summary.facebookCount}
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              Needs Review
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.needsReviewCount}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {summary.draftReadyCount} draft · {summary.escalatedCount} hide · {summary.pendingCount} pending
            </div>
          </div>

          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-destructive">
              {effectiveApprovalMode ? "Hide Suggested" : "Auto-Hidden"}
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {effectiveApprovalMode ? summary.escalatedCount : summary.autoHiddenCount}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {summary.totalHiddenCount} hidden on IG/FB · {summary.harmfulCount} harmful
            </div>
          </div>

          <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300">
              Emoji Comments
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.emojiCommentsCount}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {summary.emojiOnlyCount} emoji-only analyzed
            </div>
          </div>

          <div className="rounded-xl border border-success/30 bg-success/5 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-success">
              Replied / Liked
            </div>
            <div className="mt-1 text-2xl font-bold text-foreground font-mono">
              {summary.repliedCount}
              <span className="text-sm font-normal text-muted-foreground">
                {" "}
                / {summary.likedOnlyCount}
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {summary.ignoredCount} left be
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Sentiment Split
            </div>
            <div className="mt-1.5 flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
              {totalAnalyzedSentiment > 0 && (
                <>
                  <div
                    className="bg-emerald-500 transition-all"
                    style={{ width: `${posPct}%` }}
                    title={`Positive: ${summary.sentimentCounts.positive} (${posPct}%)`}
                  />
                  <div
                    className="bg-amber-400 transition-all"
                    style={{ width: `${neuPct}%` }}
                    title={`Neutral/Mixed: ${summary.sentimentCounts.neutralMixed} (${neuPct}%)`}
                  />
                  <div
                    className="bg-destructive transition-all"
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

        {/* Banners */}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-xs text-destructive"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError("")}
              className="rounded px-2 py-0.5 text-[11px] font-semibold hover:bg-destructive/15 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/10 px-3.5 py-2 text-xs text-success"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice("")}
              className="rounded px-2 py-0.5 text-[11px] font-semibold hover:bg-success/15 cursor-pointer"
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
                      Locked to Suggest-Only by Approval Mode: ON (top bar) — AI will only suggest
                      which comments to hide until you click Approve &amp; Hide.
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
                  {effectiveApprovalMode && (
                    <span className="block text-primary font-medium mt-0.5">
                      Locked to Suggest-Only by Approval Mode: ON (top bar) — AI will not auto-like
                      comments on Instagram/Facebook without your click.
                    </span>
                  )}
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
                  {effectiveApprovalMode && (
                    <span className="block text-primary font-medium mt-0.5">
                      Locked by Approval Mode: ON (top bar) — no comment reply will auto-send until
                      you Approve &amp; Send.
                    </span>
                  )}
                  {settings && !settings.envLiveOutboundEnabled && (
                    <span className="block text-amber-700 dark:text-amber-300 mt-0.5">
                      Note: AI_LIVE_OUTBOUND_ENABLED is currently false, so live Meta auto-replies
                      stay safely staged as drafts.
                    </span>
                  )}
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
                <option value="balanced">
                  Balanced (Recommended — hides negative, abusive, malicious &amp; hostile emojis)
                </option>
                <option value="strict">
                  Strict (Also hides negative-leaning mixed or mildly skeptical comments)
                </option>
                <option value="conservative">
                  Conservative (Hides abusive, malicious, spam &amp; very negative only)
                </option>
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
                  Meta&rsquo;s Instagram Graph API does not expose a comment-like endpoint. Enable
                  this to post a crisp &ldquo;❤️✨&rdquo; reply instead when Auto-Reply is ON.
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
                Test any Instagram or Facebook post caption + comment (including emoji-only
                comments) through the live AI intent, sentiment, and auto-hide pipeline safely in
                dry-run mode.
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

          {/* Preset pills */}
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

      {/* Filter Bar */}
      <div className="panel p-3 space-y-3">
        {/* Top Row: Platform Separation Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex rounded-xl border border-border bg-muted/40 p-1 gap-1">
            {(
              [
                ["all", `All Comments (${summary.instagramCount + summary.facebookCount})`],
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
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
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
            <div className="relative flex-1 max-w-xs min-w-[180px]">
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
                placeholder="Search comment, author, post, emoji analysis…"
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
              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
            >
              <option value="all">All Sentiments</option>
              <option value="positive_group">Positive ({summary.sentimentCounts.positive})</option>
              <option value="neutral_mixed">
                Neutral / Mixed ({summary.sentimentCounts.neutralMixed})
              </option>
              <option value="negative_group">Negative ({summary.sentimentCounts.negative})</option>
              <option value="very_negative">Very Negative Only</option>
              <option value="pending">Pending Analysis</option>
            </select>

            {posts.length > 0 && (
              <select
                aria-label="Filter by post"
                value={postFilter}
                onChange={(e) => {
                  setPostFilter(e.target.value);
                  setPage(1);
                }}
                className="h-8 max-w-[220px] rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
              >
                <option value="">All Posts ({posts.length})</option>
                {posts.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.platform === "instagram" ? "IG" : "FB"}]{" "}
                    {(p.caption || p.externalPostId).slice(0, 42)} ({p.commentCount})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Bottom Row: Status Pills + Emoji / Harmful Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", `All (${summary.total})`],
                ["needs_review", `Needs Review (${summary.needsReviewCount})`],
                ["draft_ready", `Draft Ready (${summary.draftReadyCount})`],
                ["escalated", `Hide Suggested (${summary.escalatedCount})`],
                ["hidden", `Hidden (${summary.totalHiddenCount})`],
                ...(summary.autoHiddenCount > 0
                  ? ([["auto_hidden", `AI-Hidden (${summary.autoHiddenCount})`]] as const)
                  : []),
                ["replied", `Replied (${summary.repliedCount})`],
                ["liked_only", `Like & Leave Be (${summary.likedOnlyCount})`],
                ["ignored", `Left Be (${summary.ignoredCount})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setStatusFilter(val);
                  setPage(1);
                }}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${
                  statusFilter === val
                    ? val === "auto_hidden" || val === "hidden"
                      ? "bg-destructive text-white border-destructive"
                      : val === "escalated"
                        ? "bg-orange-600 text-white border-orange-600"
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
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${
                emojiFilter !== "all"
                  ? "border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <Smile size={12} />
              {emojiFilter === "emoji_only"
                ? `Emoji-Only (${summary.emojiOnlyCount})`
                : emojiFilter === "has_emojis"
                  ? `Has Emojis (${summary.emojiCommentsCount})`
                  : "Emoji Filter"}
            </button>

            <button
              type="button"
              onClick={() => {
                setHarmfulOnly((v) => !v);
                setPage(1);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold border transition cursor-pointer ${
                harmfulOnly
                  ? "border-destructive/50 bg-destructive/15 text-destructive"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <ShieldAlert size={12} />
              Harmful / Abusive ({summary.harmfulCount})
            </button>
          </div>
        </div>
      </div>

      {/* Comments Feed */}
      {loading && comments.length === 0 ? (
        <div className="panel p-10 text-center text-xs text-muted-foreground">
          Loading Instagram &amp; Facebook comments…
        </div>
      ) : comments.length === 0 ? (
        <div className="panel p-10 text-center space-y-2">
          <MessageCircle size={28} className="mx-auto text-muted-foreground/60" />
          <p className="text-sm font-semibold text-foreground">No social comments found</p>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Click <strong>Sync Comments</strong> to pull recent Instagram &amp; Facebook post
            comments, or use <strong>Test Comment / Emoji</strong> to try the AI sentiment,
            post-referenced emoji intent, and auto-hide workflow right away.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {comments.map((c) => {
            const sentMeta = SENTIMENT_META[c.sentiment] || SENTIMENT_META.pending;
            const rawStatusMeta = STATUS_META[c.moderationStatus] || STATUS_META.pending;
            const statusMeta =
              c.moderationStatus === "liked_only" && !c.isLiked && c.likeStatus === "none"
                ? {
                    ...rawStatusMeta,
                    label: "Suggested: Like & Leave Be",
                  }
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

            return (
              <article
                key={c.id}
                data-testid={`social-comment-card-${c.id}`}
                className={`panel p-4 space-y-3 transition ${
                  c.isHidden
                    ? "border-destructive/35 bg-destructive/[0.02]"
                    : c.moderationStatus === "draft_ready"
                      ? "border-primary/35"
                      : ""
                }`}
              >
                {/* Row 1: Platform, Author, Timestamp & Status Badges */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        c.platform === "instagram"
                          ? "bg-pink-500/15 text-pink-700 dark:text-pink-300 border border-pink-500/30"
                          : "bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30"
                      }`}
                    >
                      {c.platform === "instagram" ? "Instagram" : "Facebook"}
                    </span>
                    <span className="text-xs font-bold text-foreground truncate">
                      {c.authorName || c.authorUsername || "User"}
                    </span>
                    {c.authorUsername && c.authorUsername !== c.authorName && (
                      <span className="text-[11px] text-muted-foreground font-mono">
                        {c.authorUsername}
                      </span>
                    )}
                    <span className="text-[11px] text-muted-foreground">
                      · {formatCommentTime(c.commentedAt)}
                    </span>
                    {isSimulated && (
                      <span className="rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                        Simulated
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}
                    >
                      {statusMeta.label}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${sentMeta.cls}`}
                    >
                      {sentMeta.label}
                      {c.sentimentScore !== null && c.sentiment !== "pending"
                        ? ` (${c.sentimentScore >= 0 ? "+" : ""}${c.sentimentScore.toFixed(2)})`
                        : ""}
                    </span>
                  </div>
                </div>

                {/* Row 2: Referenced Post Context Card */}
                {c.post && (
                  <div className="flex items-start gap-3 rounded-xl border border-border/80 bg-muted/30 p-2.5">
                    {c.post.mediaUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={c.post.mediaUrl}
                        alt="Post preview"
                        className="size-12 shrink-0 rounded-lg object-cover border border-border"
                      />
                    ) : (
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground border border-border">
                        <ImageIcon size={16} />
                      </span>
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                          Referenced {c.platform === "instagram" ? "IG" : "FB"}{" "}
                          {c.post.mediaType || "POST"}
                        </span>
                        {c.post.permalink && /^https?:\/\//i.test(c.post.permalink) && (
                          <a
                            href={c.post.permalink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline"
                          >
                            View Post <ExternalLink size={10} />
                          </a>
                        )}
                      </div>
                      <p className="text-xs text-foreground/85 line-clamp-2">
                        {c.post.caption || "(Post caption unavailable)"}
                      </p>
                      {c.parentCommentText && (
                        <p className="text-[11px] text-muted-foreground italic">
                          Replying to comment: &ldquo;{c.parentCommentText.slice(0, 140)}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Row 3: Comment Content + Emoji Badges */}
                <div className="space-y-2">
                  <div
                    className={`rounded-xl border border-border/70 bg-background px-3.5 py-2.5 ${
                      c.emojiOnly ? "text-2xl tracking-wider" : "text-sm text-foreground"
                    }`}
                  >
                    {c.commentText || <span className="text-xs text-muted-foreground italic">(Empty / media comment)</span>}
                  </div>

                  {c.hasEmojis && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:text-purple-300">
                        <Smile size={11} />
                        {c.emojiOnly ? "Emoji-Only Comment" : "Contains Emojis"}
                      </span>
                      {Array.from(new Set(c.emojisExtracted))
                        .slice(0, 8)
                        .map((em, idx) => (
                          <span
                            key={`${em}-${idx}`}
                            className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-sm leading-none"
                          >
                            {em}
                          </span>
                        ))}
                    </div>
                  )}

                  {/* Post-Referenced Emoji Intent Callout */}
                  {c.hasEmojis && c.emojiIntentAnalysis && (
                    <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 px-3 py-2 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-purple-700 dark:text-purple-300 text-[11px]">
                        <Sparkles size={12} />
                        Post-Referenced Emoji Intent Analysis
                      </div>
                      <p className="mt-0.5 text-foreground/90">{c.emojiIntentAnalysis}</p>
                    </div>
                  )}
                </div>

                {/* Row 4: AI Intent, Harm Flags, Recommended Action & Reasoning */}
                <div className="rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-md border border-border bg-card px-2 py-0.5 font-semibold text-foreground">
                      Intent: {INTENT_LABELS[c.intent] || c.intent.replace(/_/g, " ")}
                    </span>
                    <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-semibold text-primary">
                      AI Action: {ACTION_LABELS[c.aiRecommendedAction] || c.aiRecommendedAction}
                    </span>
                    {c.aiConfidence !== null && (
                      <span className="text-[10px] font-mono text-muted-foreground">
                        {Math.round(c.aiConfidence * 100)}% conf.
                      </span>
                    )}
                    {(c.isHarmful || c.harmSeverity !== "none") && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-destructive/45 bg-destructive/15 px-2 py-0.5 font-bold text-destructive">
                        <AlertTriangle size={11} />
                        Harm: {c.harmSeverity.toUpperCase()}
                      </span>
                    )}
                    {c.harmFlags.map((flag) => (
                      <span
                        key={flag}
                        className="rounded-md border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-mono text-destructive"
                      >
                        {flag}
                      </span>
                    ))}
                    {c.isLiked && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-pink-500/35 bg-pink-500/10 px-2 py-0.5 text-[10px] font-semibold text-pink-700 dark:text-pink-300">
                        <Heart size={10} className="fill-current" /> Liked
                      </span>
                    )}
                    {c.likeStatus === "not_supported_by_ig_api" && (
                      <span
                        title="Meta's Instagram Graph API does not expose a comment-like endpoint; acknowledged in dashboard."
                        className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300"
                      >
                        IG Like API N/A (Acknowledged)
                      </span>
                    )}
                  </div>

                  {c.aiReasoning && (
                    <p className="text-xs text-muted-foreground">{c.aiReasoning}</p>
                  )}

                  {c.isHidden && (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-destructive pt-0.5">
                      <EyeOff size={12} />
                      <span>
                        Hidden ({c.hiddenBy === "ai_moderator" ? "AI Auto-Hide" : "Manual"}):{" "}
                        {c.hiddenReason || "Hidden from public post"}
                      </span>
                    </div>
                  )}

                  {c.lastError && (
                    <div className="text-[11px] text-destructive font-medium">
                      Last Meta API notice: {c.lastError}
                    </div>
                  )}
                </div>

                {/* Row 5: Published Reply Display */}
                {c.replyStatus === "sent" && c.replyText && (
                  <div className="rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-success">
                      <span>
                        Published Reply ({c.repliedBy === "ai_moderator" ? "AI" : "Team"})
                      </span>
                      {c.repliedAt && <span>{formatCommentTime(c.repliedAt)}</span>}
                    </div>
                    <p className="text-xs text-foreground">{c.replyText}</p>
                  </div>
                )}

                {/* Row 5b: AI Hide Suggestion Callout — Awaiting Explicit Approval */}
                {isHideSuggested && (
                  <div
                    data-testid={`hide-suggestion-banner-${c.id}`}
                    className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-orange-500/45 bg-orange-500/10 px-3.5 py-2.5"
                  >
                    <div className="space-y-0.5 text-xs">
                      <div className="flex items-center gap-1.5 font-bold text-orange-800 dark:text-orange-300">
                        <EyeOff size={13} />
                        <span>AI Suggests Hiding This Comment — Awaiting Your Approval</span>
                      </div>
                      <p className="text-[11px] text-foreground/85">
                        Still visible publicly on{" "}
                        {c.platform === "instagram" ? "Instagram" : "Facebook"}. Review and click{" "}
                        <strong>Approve &amp; Hide</strong> to hide it, or{" "}
                        <strong>Keep Visible</strong> to dismiss.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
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
                        className="h-8 px-3 text-xs bg-destructive hover:bg-destructive/90 text-white"
                      >
                        <EyeOff size={12} />
                        Approve &amp; Hide on {c.platform === "instagram" ? "Instagram" : "Facebook"}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void runCommentAction(c.id, "social_comment_ignore")}
                        className="h-8 px-3 text-xs"
                      >
                        <Eye size={12} />
                        Keep Visible (Dismiss)
                      </Button>
                    </div>
                  </div>
                )}

                {/* Row 6: AI Draft Approval / Dashboard Reply Composer */}
                {showComposer && (
                  <div className="space-y-2.5 rounded-xl border border-primary/25 bg-primary/[0.03] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-primary">
                        <Sparkles size={12} />
                        {c.replyStatus === "draft" && c.aiReplyDraft
                          ? "AI Proposed Public Reply — Awaiting Your Approval"
                          : `Respond to ${c.platform === "instagram" ? "Instagram" : "Facebook"} Comment from Dashboard`}
                      </span>
                      {c.replyStatus === "draft" && c.aiReplyDraft && (
                        <span className="text-[10px] text-muted-foreground">
                          Edit inline before approving, or click Decline
                        </span>
                      )}
                    </div>

                    <textarea
                      rows={2}
                      value={draftValue}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                      }
                      placeholder={`Write a crisp public reply for ${c.platform === "instagram" ? "Instagram" : "Facebook"}…`}
                      className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-ring"
                    />

                    <div className="flex flex-wrap items-center gap-2">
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
                        className="h-8 px-3 text-xs"
                      >
                        {c.replyStatus === "draft" && c.aiReplyDraft ? (
                          <>
                            <CheckCircle2 size={13} />
                            Approve &amp; Send
                          </>
                        ) : (
                          <>
                            <Send size={12} />
                            Send Reply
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
                          className="h-8 px-3 text-xs"
                        >
                          <ThumbsUp size={12} />
                          {c.replyStatus === "draft" && c.aiReplyDraft
                            ? "Approve, Like & Send"
                            : "Like & Send"}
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
                          className="h-8 px-3 text-xs border-destructive/40 text-destructive hover:bg-destructive/10"
                        >
                          <XCircle size={13} />
                          Decline
                        </Button>
                      )}
                    </div>

                    {/* Inline Decline / Rewrite Panel */}
                    {declineOpenIds[c.id] && (
                      <div
                        data-testid={`decline-comment-panel-${c.id}`}
                        className="mt-2 space-y-2.5 rounded-xl border border-destructive/30 bg-destructive/[0.04] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-destructive">
                            Decline AI Draft — Discard, Rewrite, or Replace
                          </span>
                          <button
                            type="button"
                            aria-label="Close decline panel"
                            onClick={() =>
                              setDeclineOpenIds((prev) => ({ ...prev, [c.id]: false }))
                            }
                            className="rounded p-1 text-muted-foreground hover:bg-muted cursor-pointer"
                          >
                            <X size={13} />
                          </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={declineReasons[c.id] || ""}
                            onChange={(e) =>
                              setDeclineReasons((prev) => ({ ...prev, [c.id]: e.target.value }))
                            }
                            placeholder="Why decline? (e.g. wrong tone, don't reply, mention offer)"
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

                        <div className="flex flex-wrap items-center gap-2">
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
                            className="h-7 px-2.5 text-[11px]"
                          >
                            <Sparkles size={12} />
                            Rewrite Draft with AI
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
                            className="h-7 px-2.5 text-[11px] text-destructive border-destructive/40 hover:bg-destructive/10"
                          >
                            <XCircle size={12} />
                            Decline &amp; Discard (Don&rsquo;t Reply)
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
                              className="h-7 px-2.5 text-[11px] text-destructive border-destructive/40 hover:bg-destructive/10"
                            >
                              <EyeOff size={12} />
                              Decline &amp; Hide Comment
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
                              className="h-7 px-2.5 text-[11px]"
                            >
                              <Send size={12} />
                              Decline &amp; Send Edited Reply
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Row 7: Moderation Action Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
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
                        <MessageCircle size={12} />
                        {c.replyStatus === "sent" ? "Reply Again" : "Respond from Dashboard"}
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
                        <Heart size={12} />
                        Like &amp; Leave Be
                      </Button>
                    )}

                    {c.isHidden ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() =>
                          void runCommentAction(c.id, "social_comment_hide", { hide: false })
                        }
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <Eye size={12} />
                        Unhide
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() =>
                          void runCommentAction(c.id, "social_comment_hide", {
                            hide: true,
                            reason: "Hidden manually from Social Comments dashboard",
                          })
                        }
                        className="h-7 px-2.5 text-[11px] text-destructive hover:bg-destructive/10"
                      >
                        <EyeOff size={12} />
                        Hide Comment
                      </Button>
                    )}

                    {c.moderationStatus !== "ignored" && !c.isHidden && c.replyStatus !== "sent" && (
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
                    <Sparkles size={12} />
                    {isBusy ? "Working…" : "Re-analyze AI"}
                  </Button>
                </div>
              </article>
            );
          })}

          {/* Pagination & Page Size Footer */}
          {filteredTotal > 0 && (
            <div className="panel px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                Showing{" "}
                <strong className="text-foreground">
                  {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, filteredTotal)}
                </strong>{" "}
                of <strong className="text-foreground">{filteredTotal}</strong> matching comment
                {filteredTotal === 1 ? "" : "s"} (all-time)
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
    </div>
  );
}
