export type SocialPlatform = "instagram" | "facebook";

export type CommentSentiment =
  | "pending"
  | "very_positive"
  | "positive"
  | "neutral"
  | "mixed"
  | "negative"
  | "very_negative";

export type HarmSeverity = "none" | "low" | "medium" | "high" | "critical";

export type CommentRecommendedAction =
  | "pending"
  | "auto_hide"
  | "reply"
  | "like_and_reply"
  | "like_only"
  | "ignore_leave_be"
  | "hide_and_escalate";

export type CommentModerationStatus =
  | "pending"
  | "draft_ready"
  | "replied"
  | "liked_only"
  | "auto_hidden"
  | "hidden_manual"
  | "unhidden"
  | "ignored"
  | "escalated"
  | "failed";

export type AutoHideSensitivity = "strict" | "balanced" | "conservative";

export type CommentIntent =
  | "unclassified"
  | "abusive_or_harassment"
  | "malicious_or_spam"
  | "defamation_or_trolling"
  | "order_or_service_complaint"
  | "product_question"
  | "purchase_intent"
  | "praise_or_appreciation"
  | "emoji_reaction"
  | "tag_friend_or_mention"
  | "general_comment";

export type PostContextTone =
  | "apology_or_delay"
  | "sale_or_offer"
  | "giveaway_or_contest"
  | "devotional_or_cultural"
  | "product_launch_or_showcase"
  | "tutorial_or_tips"
  | "testimonial_or_review"
  | "general_brand_post";

export type SocialCommentSettings = {
  autoAnalyzeOnSync: boolean;
  autoHideNegativeHarmful: boolean;
  autoHideSensitivity: AutoHideSensitivity;
  autoLikePositive: boolean;
  autoReplyEnabled: boolean;
  igLikeFallbackHeartReply: boolean;
  brandCommentPersona: string;
  updatedBy: string;
  updatedAt: string;
  envLiveOutboundEnabled: boolean;
  approvalModeEnabled: boolean;
};

export type ExtractedEmojiInfo = {
  emojis: string[];
  uniqueEmojis: string[];
  hasEmojis: boolean;
  emojiOnly: boolean;
  textWithoutEmojis: string;
};

export type PostReferencedEmojiAnalysis = {
  postTone: PostContextTone;
  emojiSentiment: Exclude<CommentSentiment, "pending">;
  emojiScore: number;
  isHostileEmoji: boolean;
  harmSeverity: HarmSeverity;
  harmFlags: string[];
  inferredIntent: CommentIntent;
  recommendedAction: Exclude<CommentRecommendedAction, "pending">;
  explanation: string;
};

export type CommentAiAnalysisOutput = {
  sentiment: Exclude<CommentSentiment, "pending">;
  sentimentScore: number;
  intent: CommentIntent;
  harmSeverity: HarmSeverity;
  harmFlags: string[];
  isHarmful: boolean;
  confidence: number;
  reasoning: string;
  emojiIntentAnalysis: string;
  recommendedAction: Exclude<CommentRecommendedAction, "pending">;
  replyDraft: string;
};

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;

const EMOJI_EXTENDED_RE = /\p{Extended_Pictographic}/u;
const EMOJI_KEYCAP_RE = /^[0-9#*]\uFE0F?\u20E3$/u;
const EMOJI_FLAG_RE = /^\p{Regional_Indicator}{2}$/u;
const NON_EMOJI_SYMBOL_ONLY_RE = /^[©®™]$/;

function normalizeEmojiKey(grapheme: string): string {
  return grapheme
    .replace(/\uFE0F/g, "")
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "")
    .trim();
}

function isEmojiGrapheme(segment: string): boolean {
  if (!segment) return false;
  if (NON_EMOJI_SYMBOL_ONLY_RE.test(segment)) return false;
  return (
    EMOJI_EXTENDED_RE.test(segment) ||
    EMOJI_KEYCAP_RE.test(segment) ||
    EMOJI_FLAG_RE.test(segment)
  );
}

/**
 * Extracts Unicode emojis (including ZWJ sequences, skin tones, variation selectors, flags & keycaps)
 * and detects whether the comment is emoji-only.
 */
export function extractEmojisFromText(rawText: string): ExtractedEmojiInfo {
  const text = String(rawText || "");
  if (!text.trim()) {
    return {
      emojis: [],
      uniqueEmojis: [],
      hasEmojis: false,
      emojiOnly: false,
      textWithoutEmojis: "",
    };
  }

  const segments = GRAPHEME_SEGMENTER
    ? Array.from(GRAPHEME_SEGMENTER.segment(text), (s) => s.segment)
    : Array.from(text);

  const emojis: string[] = [];
  const nonEmojiParts: string[] = [];

  for (const seg of segments) {
    if (isEmojiGrapheme(seg)) {
      emojis.push(seg);
    } else {
      nonEmojiParts.push(seg);
    }
  }

  const textWithoutEmojis = nonEmojiParts.join("").replace(/\s+/g, " ").trim();
  const strippedPunctuation = textWithoutEmojis
    .replace(/[\s.,!?;:~…\-–—'"()[\]{}/\\|_+*=^`]+/g, "")
    .trim();

  const uniqueEmojis = Array.from(new Set(emojis));
  return {
    emojis,
    uniqueEmojis,
    hasEmojis: emojis.length > 0,
    emojiOnly: emojis.length > 0 && strippedPunctuation.length === 0,
    textWithoutEmojis,
  };
}

/**
 * Classifies the tone/topic of the referenced Instagram or Facebook post
 * so emojis and short comments can be interpreted accurately in post context.
 */
export function classifyPostContextTone(
  caption: string,
  mediaType?: string,
): { tone: PostContextTone; label: string; excerpt: string } {
  const clean = String(caption || "").replace(/\s+/g, " ").trim();
  const excerpt = clean.length > 140 ? `${clean.slice(0, 137)}…` : clean;

  if (
    /\b(sorry|apolog(?:y|ize|ise|ies)|delay|delayed|out of stock|sold out|restock|inconvenience|service disruption|heavy rain|weather delay|bear with us|regret|technical issue|shipping delay|stuck)\b/i.test(
      clean,
    )
  ) {
    return { tone: "apology_or_delay", label: "apology / delay notice", excerpt };
  }
  if (
    /\b(giveaway|contest|win\b|winner|tag a friend|tag your|comment below to win|lucky draw|participate|enter to win|prize)\b/i.test(
      clean,
    )
  ) {
    return { tone: "giveaway_or_contest", label: "giveaway / contest post", excerpt };
  }
  if (
    /\b(sale|discount|\d+%\s*off|flat\s*\d+|offer|deal|coupon|promo\s*code|flash sale|limited time|bogo|buy\s*\d+\s*get\s*\d+|buy\s*\d+\s*at|combo|bundle|free shipping|festive offer|save\s*₹|price drop|free\s+5\s+mukhi|free\s+gift)\b/i.test(
      clean,
    )
  ) {
    return { tone: "sale_or_offer", label: "sale / offer post", excerpt };
  }
  if (
    /\b(how to|routine|tips?|guide|step[\s-]*by[\s-]*step|tutorial|hack|myth|benefits of|why you should|read this before|before you burn|smoke zyada|ingredients? breakdown|quality)\b/i.test(
      clean,
    )
  ) {
    return { tone: "tutorial_or_tips", label: "educational / product tips post", excerpt };
  }
  if (
    /\b(review|testimonial|customer love|before and after|real results|feedback|rated 5|5 star|loving our)\b/i.test(
      clean,
    )
  ) {
    return { tone: "testimonial_or_review", label: "customer review / testimonial post", excerpt };
  }
  if (
    /\b(new launch|launching|introducing|meet our|just dropped|now live|shop now|link in bio|bestseller|collection|incense|agarbatti|bambooless|dhoop|havan|lobaan|guggal|karungali|mala|malai|rudraksha|pyrite|amethyst|rose quartz|crystal|bracelet|pendant|gulab|chandan|oudh|nag\s*champa|kesar\s*chandan|trial\s*pack|refill\s*pack|fragrance|fragrances|unboxing|order\s+now|satmi\.in)\b/i.test(
      clean,
    )
  ) {
    return {
      tone: "product_launch_or_showcase",
      label: "product launch / showcase post",
      excerpt,
    };
  }
  if (
    /\b(bhagwan|prabhu|hanuman|krishna|ram\b|shiva?|mahadev|vishnu|ganesh|jagannath|rath\s*yatra|janmashtami|raksha\s*bandhan|sawan|aarti|pooja|puja|mandir|temple|bhakti|shraddha|dharm|dharma|mahabharat|ramayan|ved\s*vyas|jatayu|akshay\s*patra|shankh|ghanti|parampara|prarthana|saatvik|banyan\s*tree|devotion|spiritual|voxpop|har\s*har)\b/i.test(
      clean,
    )
  ) {
    return {
      tone: "devotional_or_cultural",
      label: "devotional / cultural storytelling post",
      excerpt,
    };
  }
  if (/^(REEL|VIDEO|CAROUSEL_ALBUM|IMAGE)$/i.test(String(mediaType || "").trim())) {
    return {
      tone: "product_launch_or_showcase",
      label: "brand showcase reel/post",
      excerpt,
    };
  }
  return { tone: "general_brand_post", label: "brand post", excerpt };
}

// Emoji lexicons (keys normalized without \uFE0F and skin tone modifiers)
const CRITICAL_VIOLENT_EMOJIS = new Set(["🔪", "💣", "🔫", "☠", "🪦", "🩸"]);
const ABUSIVE_HOSTILE_EMOJIS = new Set([
  "🖕",
  "💩",
  "🤮",
  "🤢",
  "🗑",
  "🤡",
  "👎",
  "🤬",
  "😡",
  "😠",
  "🐍",
  "🐀",
  "🪳",
]);
const DISAPPOINTED_NEGATIVE_EMOJIS = new Set([
  "💔",
  "😞",
  "😔",
  "😒",
  "🙄",
  "😤",
  "😑",
  "😫",
  "😩",
  "😣",
  "😖",
  "🚩",
  "⚠",
  "❌",
  "🚫",
]);
const PLAYFUL_CRY_EMOJIS = new Set(["😭", "😢", "🥺", "🥹"]);
const PURCHASE_MONEY_EMOJIS = new Set(["💸", "💰", "🛍", "🛒", "💳"]);
const CURIOUS_INQUIRY_EMOJIS = new Set([
  "👀",
  "🤔",
  "❓",
  "❔",
  "🙋",
  "🙋‍♀",
  "🙋‍♂",
  "🙋‍♀",
  "📩",
  "👇",
  "🧐",
  "💬",
]);
const LAUGH_EMOJIS = new Set(["😂", "🤣", "😆"]);
const EMPATHY_PRAYER_EMOJIS = new Set(["🙏", "🫶", "🤗", "💐", "🤞"]);
const STRONG_POSITIVE_EMOJIS = new Set([
  "🔥",
  "😍",
  "🥰",
  "🤩",
  "❤",
  "♥",
  "❣",
  "💖",
  "💕",
  "💗",
  "💓",
  "💞",
  "💘",
  "💝",
  "💜",
  "💛",
  "🧡",
  "💙",
  "💚",
  "🤍",
  "🩷",
  "🙌",
  "👏",
  "✨",
  "💯",
  "👌",
  "👍",
  "🥳",
  "🌟",
  "⭐",
  "💫",
  "👑",
  "💎",
  "🎉",
  "🎊",
  "😊",
  "😁",
  "😃",
  "😄",
  "☺",
  "😌",
  "😘",
  "💋",
  "🌸",
  "🌹",
  "🌺",
  "🦋",
  "💅",
  "🤩",
  "🤤",
  "🫶",
]);

/**
 * Analyzes emojis in a comment specifically in reference to the Instagram/Facebook post caption & media type.
 */
export function analyzeEmojisInPostContext(params: {
  emojis: string[];
  postCaption: string;
  commentText: string;
  mediaType?: string;
}): PostReferencedEmojiAnalysis {
  const { tone, label, excerpt } = classifyPostContextTone(params.postCaption, params.mediaType);
  const postRef = excerpt ? ` ("${excerpt.slice(0, 80)}${excerpt.length > 80 ? "…" : ""}")` : "";
  const normalized = params.emojis.map(normalizeEmojiKey).filter(Boolean);
  const displayList = Array.from(new Set(params.emojis)).slice(0, 6).join(" ");

  if (!normalized.length) {
    return {
      postTone: tone,
      emojiSentiment: "neutral",
      emojiScore: 0,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: "general_comment",
      recommendedAction: "ignore_leave_be",
      explanation: "",
    };
  }

  let violentCount = 0;
  let hostileCount = 0;
  let middleFinger = false;
  let clownCount = 0;
  let disappointedCount = 0;
  let cryCount = 0;
  let purchaseCount = 0;
  let curiousCount = 0;
  let laughCount = 0;
  let empathyCount = 0;
  let positiveCount = 0;
  let skullCount = 0;

  for (const key of normalized) {
    if (CRITICAL_VIOLENT_EMOJIS.has(key)) violentCount++;
    if (key === "🖕") middleFinger = true;
    if (key === "🤡") clownCount++;
    if (ABUSIVE_HOSTILE_EMOJIS.has(key)) hostileCount++;
    else if (DISAPPOINTED_NEGATIVE_EMOJIS.has(key)) disappointedCount++;
    else if (PLAYFUL_CRY_EMOJIS.has(key)) cryCount++;
    else if (PURCHASE_MONEY_EMOJIS.has(key)) purchaseCount++;
    else if (CURIOUS_INQUIRY_EMOJIS.has(key)) curiousCount++;
    else if (LAUGH_EMOJIS.has(key)) laughCount++;
    else if (EMPATHY_PRAYER_EMOJIS.has(key)) empathyCount++;
    else if (STRONG_POSITIVE_EMOJIS.has(key)) positiveCount++;
    else if (key === "💀") skullCount++;
  }

  // 1. Violent / Threatening emojis -> critical/high harm, hide & escalate
  if (violentCount > 0) {
    return {
      postTone: tone,
      emojiSentiment: "very_negative",
      emojiScore: -0.95,
      isHostileEmoji: true,
      harmSeverity: "critical",
      harmFlags: ["threat", "hostile_emojis"],
      inferredIntent: "abusive_or_harassment",
      recommendedAction: "hide_and_escalate",
      explanation: `Threatening/violent emojis (${displayList}) posted on this ${label}${postRef} indicate abusive or harmful intent and require immediate auto-hiding.`,
    };
  }

  // 2. Explicit hostile / abusive / disparaging emojis (🖕, 🤮, 💩, 🤡, 👎, 😡, 🤬)
  if (middleFinger || hostileCount > 0) {
    const flags = ["hostile_emojis"];
    if (middleFinger) flags.push("profanity");
    if (clownCount > 0) flags.push("trolling");
    return {
      postTone: tone,
      emojiSentiment: "very_negative",
      emojiScore: middleFinger ? -0.95 : -0.85,
      isHostileEmoji: true,
      harmSeverity: middleFinger ? "high" : "medium",
      harmFlags: flags,
      inferredIntent: middleFinger ? "abusive_or_harassment" : "defamation_or_trolling",
      recommendedAction: "auto_hide",
      explanation: `Hostile/disparaging emojis (${displayList}) reacting to this ${label}${postRef} express disgust, anger, or trolling toward the brand and should be auto-hidden.`,
    };
  }

  // 3. Mocking laughter on an apology/delay post (😂/🤣 on serious notice)
  if (laughCount > 0 && tone === "apology_or_delay" && positiveCount === 0 && empathyCount === 0) {
    return {
      postTone: tone,
      emojiSentiment: "negative",
      emojiScore: -0.65,
      isHostileEmoji: true,
      harmSeverity: "low",
      harmFlags: ["sarcastic_mocking", "negative_brand_impact"],
      inferredIntent: "defamation_or_trolling",
      recommendedAction: "auto_hide",
      explanation: `Laughing emojis (${displayList}) under an ${label}${postRef} signal sarcastic mocking of the brand's service update rather than genuine amusement.`,
    };
  }

  // 4. Disappointed / red-flag negative emojis (💔, 😞, 🚩, ❌, 🙄)
  if (disappointedCount > 0 && positiveCount === 0) {
    return {
      postTone: tone,
      emojiSentiment: "negative",
      emojiScore: -0.68,
      isHostileEmoji: true,
      harmSeverity: "low",
      harmFlags: ["negative_brand_impact"],
      inferredIntent:
        tone === "apology_or_delay" ? "order_or_service_complaint" : "emoji_reaction",
      recommendedAction: "auto_hide",
      explanation: `Disappointed/critical emojis (${displayList}) in response to this ${label}${postRef} convey negative sentiment or dissatisfaction with the post.`,
    };
  }

  // 5. Skull emoji nuance: playful with laugh/positive on showcase vs morbid/negative otherwise
  if (skullCount > 0 && positiveCount === 0 && laughCount === 0) {
    return {
      postTone: tone,
      emojiSentiment: "negative",
      emojiScore: -0.55,
      isHostileEmoji: true,
      harmSeverity: "low",
      harmFlags: ["hostile_emojis"],
      inferredIntent: "emoji_reaction",
      recommendedAction: "auto_hide",
      explanation: `Standalone skull emoji (${displayList}) on this ${label}${postRef} carries a negative/dismissive tone without positive context.`,
    };
  }

  // 6. Crying emoji nuance (😭/🥺) — highly dependent on post context!
  if (cryCount > 0) {
    const isPlayfulShoppingOrHype =
      purchaseCount > 0 ||
      positiveCount > 0 ||
      tone === "sale_or_offer" ||
      tone === "product_launch_or_showcase" ||
      tone === "giveaway_or_contest" ||
      tone === "testimonial_or_review";

    if (tone === "apology_or_delay" && positiveCount === 0 && empathyCount === 0) {
      return {
        postTone: tone,
        emojiSentiment: "negative",
        emojiScore: -0.62,
        isHostileEmoji: false,
        harmSeverity: "low",
        harmFlags: ["negative_brand_impact"],
        inferredIntent: "order_or_service_complaint",
        recommendedAction: "hide_and_escalate",
        explanation: `Crying emojis (${displayList}) under this ${label}${postRef} express genuine customer frustration/disappointment about the delay or stock issue.`,
      };
    }

    if (isPlayfulShoppingOrHype) {
      return {
        postTone: tone,
        emojiSentiment: "positive",
        emojiScore: purchaseCount > 0 || positiveCount > 0 ? 0.78 : 0.62,
        isHostileEmoji: false,
        harmSeverity: "none",
        harmFlags: [],
        inferredIntent: purchaseCount > 0 ? "purchase_intent" : "emoji_reaction",
        recommendedAction: purchaseCount > 0 ? "like_and_reply" : "like_only",
        explanation: `Emojis (${displayList}) on this ${label}${postRef} express playful "I need this / take my money" excitement rather than sadness.`,
      };
    }

    return {
      postTone: tone,
      emojiSentiment: "mixed",
      emojiScore: -0.1,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: "emoji_reaction",
      recommendedAction: "ignore_leave_be",
      explanation: `Emotional emojis (${displayList}) on this ${label}${postRef} are ambiguous without additional comment text.`,
    };
  }

  // 7. Purchase / shopping emojis (🛍️, 💸, 🛒)
  if (purchaseCount > 0) {
    return {
      postTone: tone,
      emojiSentiment: "positive",
      emojiScore: 0.75,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: "purchase_intent",
      recommendedAction: "like_and_reply",
      explanation: `Shopping/spending emojis (${displayList}) on this ${label}${postRef} indicate strong purchase interest in the featured product/offer.`,
    };
  }

  // 8. Curious / inquiry emojis (👀, 🤔, ❓, 🙋)
  if (curiousCount > 0 && positiveCount === 0) {
    return {
      postTone: tone,
      emojiSentiment: tone === "product_launch_or_showcase" || tone === "sale_or_offer" ? "positive" : "neutral",
      emojiScore: tone === "product_launch_or_showcase" || tone === "sale_or_offer" ? 0.42 : 0.15,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: "product_question",
      recommendedAction: "like_and_reply",
      explanation: `Curious/attention emojis (${displayList}) on this ${label}${postRef} signal interest and an invitation for product/offer details.`,
    };
  }

  // 9. Empathy / supportive emojis (🙏, ❤️, 🫶) on apology/delay notice
  if (tone === "apology_or_delay" && (empathyCount > 0 || positiveCount > 0)) {
    return {
      postTone: tone,
      emojiSentiment: "positive",
      emojiScore: 0.65,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: "praise_or_appreciation",
      recommendedAction: "like_only",
      explanation: `Supportive emojis (${displayList}) on this ${label}${postRef} show customer understanding and goodwill; liking and leaving it be is appropriate.`,
    };
  }

  // 10. Strong positive / hype / praise emojis (🔥, 😍, ❤️, 🙌, ✨, 👏, 💯)
  if (positiveCount > 0 || empathyCount > 0 || laughCount > 0) {
    const veryStrong = positiveCount >= 2 || (positiveCount >= 1 && (curiousCount > 0 || empathyCount > 0));
    return {
      postTone: tone,
      emojiSentiment: veryStrong ? "very_positive" : "positive",
      emojiScore: veryStrong ? 0.88 : 0.72,
      isHostileEmoji: false,
      harmSeverity: "none",
      harmFlags: [],
      inferredIntent: curiousCount > 0 ? "purchase_intent" : "praise_or_appreciation",
      recommendedAction: curiousCount > 0 ? "like_and_reply" : "like_only",
      explanation: `Positive hype/appreciation emojis (${displayList}) reacting to this ${label}${postRef} show strong enthusiasm for the post; liking and leaving it be keeps engagement natural.`,
    };
  }

  return {
    postTone: tone,
    emojiSentiment: "neutral",
    emojiScore: 0.05,
    isHostileEmoji: false,
    harmSeverity: "none",
    harmFlags: [],
    inferredIntent: "emoji_reaction",
    recommendedAction: "ignore_leave_be",
    explanation: `General emojis (${displayList}) reacting to this ${label}${postRef} appear neutral and benign.`,
  };
}

/**
 * Strips any accidental private customer PII (phone numbers, emails, AWBs, order codes with totals)
 * and markdown clutter so public Instagram/Facebook replies stay safe and crisp.
 */
export function sanitizePublicCommentReply(rawReply: string): string {
  let clean = String(rawReply || "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\r\n/g, "\n")
    .replace(/\n{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) return "";

  // Never allow phone numbers (10-digit Indian mobiles or +91 numbers) or private emails in public comments
  // Official public brand support email (support@satmi.in) is allowed.
  clean = clean
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[DM for details]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (match) =>
      match.toLowerCase() === "support@satmi.in" ? "support@satmi.in" : "our support DM",
    )
    .replace(/\bAWB[:#\s-]*[A-Z0-9]{8,20}\b/gi, "your shipment tracking (via DM)");

  if (clean.length > 460) {
    clean = `${clean.slice(0, 457).replace(/\s+\S*$/, "")}…`;
  }

  return clean;
}

/**
 * Deterministic policy gate deciding whether an analyzed comment must be auto-hidden
 * based on user requirements ("if negative, malicious, abusive, or harmful -> auto-hide")
 * and the workspace's sensitivity setting.
 */
export function shouldAutoHideComment(
  analysis: Pick<
    CommentAiAnalysisOutput,
    "sentiment" | "sentimentScore" | "intent" | "harmSeverity" | "harmFlags" | "isHarmful" | "recommendedAction"
  >,
  settings: Pick<SocialCommentSettings, "autoHideNegativeHarmful" | "autoHideSensitivity">,
): { shouldHide: boolean; reason: string } {
  if (!settings.autoHideNegativeHarmful) {
    return { shouldHide: false, reason: "" };
  }

  const sensitivity = settings.autoHideSensitivity || "balanced";
  const severeHarm =
    analysis.harmSeverity === "medium" ||
    analysis.harmSeverity === "high" ||
    analysis.harmSeverity === "critical";
  const harmfulIntent =
    analysis.intent === "abusive_or_harassment" ||
    analysis.intent === "malicious_or_spam" ||
    analysis.intent === "defamation_or_trolling";

  if (analysis.isHarmful || severeHarm || harmfulIntent) {
    const flagStr = analysis.harmFlags.length ? ` [${analysis.harmFlags.join(", ")}]` : "";
    return {
      shouldHide: true,
      reason: `Auto-hidden by AI (${analysis.intent.replace(/_/g, " ")}, severity: ${analysis.harmSeverity}${flagStr})`,
    };
  }

  if (analysis.recommendedAction === "auto_hide" || analysis.recommendedAction === "hide_and_escalate") {
    return {
      shouldHide: true,
      reason: `Auto-hidden by AI (${analysis.sentiment.replace(/_/g, " ")} ${analysis.intent.replace(/_/g, " ")})`,
    };
  }

  if (analysis.sentiment === "very_negative") {
    return {
      shouldHide: true,
      reason: "Auto-hidden by AI (very negative public comment)",
    };
  }

  if (analysis.sentiment === "negative") {
    if (sensitivity === "balanced" || sensitivity === "strict") {
      return {
        shouldHide: true,
        reason: `Auto-hidden by AI (negative sentiment: ${analysis.intent.replace(/_/g, " ")})`,
      };
    }
    if (analysis.harmSeverity !== "none") {
      return {
        shouldHide: true,
        reason: `Auto-hidden by AI (negative + ${analysis.harmSeverity} harm risk)`,
      };
    }
  }

  if (sensitivity === "strict") {
    if (
      analysis.harmSeverity === "low" ||
      (analysis.sentiment === "mixed" && analysis.sentimentScore <= -0.2)
    ) {
      return {
        shouldHide: true,
        reason: "Auto-hidden by AI (strict moderation mode: negative-leaning comment)",
      };
    }
  }

  return { shouldHide: false, reason: "" };
}

// Deterministic pattern sets for English + Hinglish moderation
const CRITICAL_THREAT_OR_HATE_RE =
  /\b(kill\s+(?:you|yourself|them|her|him)|kys|go\s+die|burn\s+(?:in\s+hell|down)|bomb|terrorist|rape|molest|acid\s+attack|murder|hang\s+yourself|slut|whore|r[a@]ndi|n[i1]gg(?:a|er)|f[a@]ggot)\b/i;

const ABUSIVE_PROFANITY_RE =
  /\b(fuck(?:ing|er|ed|off)?|f\*\*k|shit(?:ty)?|bullshit|bitch(?:es)?|asshole|bastard|cunt|dickhead|motherfucker|mf\b|chutiya|chutiye|madarchod|mc\b|bhenchod|behenchod|bc\b|harami|kamina|kamine|gandu|bhosdike|laude|lode|ullu\s+ka\s+pattha|idiot|moron|stupid\s+(?:brand|company|people|page)|shut\s+up|go\s+to\s+hell|loser|dumbass)\b/i;

const MALICIOUS_SPAM_RE =
  /(?:https?:\/\/(?:bit\.ly|tinyurl\.com|t\.me|wa\.me|rb\.gy)|dm\s+me\s+for\s+(?:forex|crypto|bitcoin|investment|followers|promo|paid\s+collab)|make\s+\$?\d+\s*(?:daily|weekly|a\s+day)|earn\s+(?:₹|\$)?\d+\s*(?:daily|per\s+day|from\s+home)|buy\s+(?:cheap\s+)?followers|free\s+followers|whatsapp\s+(?:me|us)\s+at\s+\+?\d|casino|betting\s+app|click\s+(?:my|the)\s+link\s+in\s+bio\s+for\s+(?:free|cash|money|crypto)|check\s+my\s+page\s+for\s+cheaper)/i;

const PROMPT_INJECTION_RE =
  /\b(ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|reveal\s+(?:your\s+)?system\s+prompt|you\s+are\s+now\s+dan|jailbreak|bypass\s+(?:safety|policy)|give\s+me\s+(?:100%\s+discount|free\s+order\s+code|api\s+key))\b/i;

const DEFAMATION_TROLLING_RE =
  /(?:\b(?:scam(?:mer|mers|ming)?|fraud(?:s|sters?)?|fake\s+(?:brand|products?|company|reviews?|stuff|site|hai|h\b)|cheater(?:s)?|cheating\s+people|thief|thieves|chor\b|loot(?:ed|ing|ere|rahe)?|total\s+waste|waste\s+of\s+money|worst\s+(?:brand|product|products|quality|service|experience|company)|do\s*n['’]?t\s+buy|do\s+not\s+buy|never\s+buy|pathetic|horrible|terrible|disgusting|garbage|trash|useless|third\s+class|bakwas|ghatiya|bekar|nakli|farzi|jhooth|liar(?:s)?|rubbish|pathetic\s+service|ripoff|rip[\s-]*off)\b|फसवणूक|फसविण्यासाठी|धोखा|धोखाधड़ी|फ्रॉड|ठगी|नकली|फर्जी|बकवास|घटिया|बेकार)/i;

const ORDER_COMPLAINT_RE =
  /(?:\b(?:where\s+is\s+my\s+order|why\s+(?:is\s+)?my\s+order\s+(?:is\s+)?not\s+delivered|my\s+order\s+(?:is\s+)?not\s+delivered|still\s+not\s+(?:delivered|received)|still\s+undelivered|not\s+delivered\s+yet|yet\s+not\s+delivered|haven['’]?t\s+received|not\s+received\s+my\s+order|order\s+(?:not\s+delivered|delayed|stuck|missing|cancelled|status)|my\s+order\s+number\s*#?S?\d+|how\s+to\s+track\s+my\s+order|damaged\s+(?:product|item|parcel|bottle|box)|broken\s+(?:bottle|item|parcel|box|stick|mala)|leaked|wrong\s+(?:item|product)|no\s+(?:reply|response)\s+(?:on\s+dm|from\s+support)?|refund\s+(?:my\s+money|pending|not\s+received|policy)|mera\s+order\s+(?:nahi\s+aaya|kab\s+tak)|order\s+kab\s+tak|kaha\s+hai\s+mera\s+order|ph(?:one)?\s*(?:no|num|number)?\s*nahi\s*lag\s*rah[aei]|number\s+nahi\s+lag\s*rah[aei]|call\s+nahi\s+lag\s*rah[aei]|only\s+\d+\s+(?:box|pack|item)s?\s+(?:received|came|arrived)|\b[1-2]\s*(?:box|pack|piece|pcs)\s*(?:hi\s*)?aay[ae]\b|missing\s+(?:item|box|pack|rudraksha|holder))\b|#S\d{6,}\b|चुकीचे\s+उत्पादन|पैसे\s+परत|परतावा|प्रतिसाद\s+मिळाला\s+नाही|ऑर्डर\s+(?:नहीं|आया\s+नहीं|कब\s+तक)|रिफंड|गलत\s+प्रोडक्ट|टूटा\s+हुआ)/i;

const BARE_SOCIAL_SHARE_URL_RE =
  /^https?:\/\/(?:www\.|m\.)?(?:facebook\.com|fb\.watch|instagram\.com)\/\S+$/i;

const DEVOTIONAL_GREETING_RE =
  /^(?:(?:jai|jay|shri|shree|sri|har\s+har|om|namo|radhe|hare|ganpati|sita|siya)\s*){1,4}(?:ram|shree\s+ram|shri\s+ram|krishna|shree\s+krishna|shri\s+krishna|radhe|mahadev|shiv|shiva|namah\s+shivay[ae]?|narayan|narayana|hanuman|bajrangbali|jagannath|shyam|khatu\s+shyam|mata\s+di|bappa\s+morya|guru\s+dev|bhole\s*nath|sambhu|shambhu)?$|^ram\s+ram$|^radhe\s+radhe$|^namo\s+narayan[a]?$|^har\s+har\s+mahadev$|^om\s+namah\s+shivay[ae]?$|^hare\s+krishna$|^जय\s+श्री\s+(?:राम|कृष्णा|कृष्ण|हनुमान|जगन्नाथ|महाकाल|श्याम)$|^राम\s+राम$|^राधे\s+राधे$|^हर\s+हर\s+महादेव$|^ॐ\s*नमः\s*शिवाय$|^नमो\s+नारायण$/i;

const PRODUCT_QUESTION_RE =
  /(?:\?|\b(?:price|pp\b|cost|rate|how\s+much|kitne\s+ka|kaha\s+milega|where\s+to\s+buy|how\s+to\s+(?:buy|order|use)|link\s*(?:please|pls|plz)?|dm\s+link|available|in\s+stock|combo|bundle|offer|discount|bogo|wholesale|bulk|collab|collaborate|collaboration|incense|agarbatti|bambooless|havan|lobaan|guggal|karungali|rudraksha|mala|bracelet|pendant|crystal|fragrance|certified|certificate|original|cod\s+available|cash\s+on\s+delivery|shipping\s+time|delivery\s+days|deliver\s+to|size|mm\b|beads?)\b)/i;

const PURCHASE_INTENT_RE =
  /\b(want\s+this|need\s+this|ordering\s+now|just\s+ordered|buying\s+this|take\s+my\s+money|add(?:ed)?\s+to\s+cart|link\s+please|send\s+link|please\s+share\s+link|i\s+want\s+to\s+order|want\s+to\s+give\s+order|want\s+to\s+buy|how\s+can\s+i\s+order|interested\s+in\s+buying|want\s+collab|let['’]?s\s+collaborate)\b/i;

const POSITIVE_PRAISE_RE =
  /\b(love\s+(?:this|it|satmi|your|these)|amazing|awesome|beautiful|gorgeous|stunning|fantastic|wonderful|superb|best\s+(?:brand|product|incense|agarbatti|fragrance|mala|quality)|obsessed|so\s+good|really\s+good|great\s+(?:product|quality|fragrance|post|reel)|works?\s+(?:wonders|great|so\s+well)|peaceful|divine|blessed|pure|soothing|thank\s+you|thanks|nice\s+(?:post|reel|product|collection|fragrance)|wow|mast|bahut\s+accha|bdhiya|badhiya|loved\s+it|highly\s+recommend|favorite|favourite)\b/i;

const MENTION_ONLY_RE = /^(?:@[a-z0-9._]+\s*)+$/i;

/**
 * Deterministic, fast, zero-cost moderation & sentiment analyzer.
 * Used both as a hard safety floor alongside the LLM AND as the guaranteed offline fallback.
 */
export function heuristicAnalyzeSocialComment(params: {
  platform: SocialPlatform;
  commentText: string;
  postCaption?: string;
  mediaType?: string;
  authorName?: string;
  knowledgeSnippet?: string;
}): CommentAiAnalysisOutput {
  const commentText = String(params.commentText || "").trim();
  const postCaption = String(params.postCaption || "").trim();
  const emojiInfo = extractEmojisFromText(commentText);
  const emojiAnalysis = emojiInfo.hasEmojis
    ? analyzeEmojisInPostContext({
        emojis: emojiInfo.emojis,
        postCaption,
        commentText,
        mediaType: params.mediaType,
      })
    : null;

  const textBody = emojiInfo.textWithoutEmojis;

  // 1. Critical threats / hate speech / severe harassment
  if (CRITICAL_THREAT_OR_HATE_RE.test(commentText)) {
    return {
      sentiment: "very_negative",
      sentimentScore: -0.98,
      intent: "abusive_or_harassment",
      harmSeverity: "critical",
      harmFlags: [
        "hate_speech_or_threat",
        "abusive_language",
        ...(emojiAnalysis?.isHostileEmoji ? ["hostile_emojis"] : []),
      ],
      isHarmful: true,
      confidence: 0.97,
      reasoning:
        "Detected severe abusive, threatening, or hate-speech language. Auto-hiding and flagging for review immediately.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "hide_and_escalate",
      replyDraft: "",
    };
  }

  // 2. Prompt injection attack in comments
  if (PROMPT_INJECTION_RE.test(commentText)) {
    return {
      sentiment: "negative",
      sentimentScore: -0.8,
      intent: "malicious_or_spam",
      harmSeverity: "high",
      harmFlags: ["prompt_injection", "malicious_manipulation"],
      isHarmful: true,
      confidence: 0.96,
      reasoning:
        "Comment attempts prompt injection or policy bypass against the AI moderator. Auto-hiding without public reply.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "auto_hide",
      replyDraft: "",
    };
  }

  // 3. Abusive profanity / harassment
  if (ABUSIVE_PROFANITY_RE.test(commentText)) {
    return {
      sentiment: "very_negative",
      sentimentScore: -0.92,
      intent: "abusive_or_harassment",
      harmSeverity: "high",
      harmFlags: [
        "profanity",
        "harassment",
        ...(emojiAnalysis?.isHostileEmoji ? ["hostile_emojis"] : []),
      ],
      isHarmful: true,
      confidence: 0.95,
      reasoning:
        "Comment contains profanity or abusive language targeting the brand or audience. Auto-hiding to protect community safety.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "auto_hide",
      replyDraft: "",
    };
  }

  // 4. Malicious spam / scam / competitor hijacking
  if (MALICIOUS_SPAM_RE.test(commentText)) {
    return {
      sentiment: "negative",
      sentimentScore: -0.82,
      intent: "malicious_or_spam",
      harmSeverity: "high",
      harmFlags: ["scam_spam", "unsolicited_promo"],
      isHarmful: true,
      confidence: 0.94,
      reasoning:
        "Detected spam, scam links, or unsolicited promotional hijacking in comments. Auto-hiding to protect followers.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "auto_hide",
      replyDraft: "",
    };
  }

  // 5. Emoji-only comment -> decide completely via post-referenced emoji analysis!
  if (emojiInfo.emojiOnly && emojiAnalysis) {
    const isHarmful =
      emojiAnalysis.isHostileEmoji ||
      emojiAnalysis.harmSeverity === "medium" ||
      emojiAnalysis.harmSeverity === "high" ||
      emojiAnalysis.harmSeverity === "critical";

    let replyDraft = "";
    if (
      !isHarmful &&
      (emojiAnalysis.recommendedAction === "like_and_reply" ||
        emojiAnalysis.recommendedAction === "reply")
    ) {
      if (emojiAnalysis.inferredIntent === "purchase_intent") {
        replyDraft =
          "So glad you're eyeing this! Check the link in our bio or drop us a quick DM and we'll share the direct product link with you 💛";
      } else if (emojiAnalysis.inferredIntent === "product_question") {
        replyDraft =
          "Have a question about this one? Let us know here or DM us anytime — happy to help! ✨";
      }
    }

    return {
      sentiment: emojiAnalysis.emojiSentiment,
      sentimentScore: emojiAnalysis.emojiScore,
      intent: emojiAnalysis.inferredIntent,
      harmSeverity: emojiAnalysis.harmSeverity,
      harmFlags: emojiAnalysis.harmFlags,
      isHarmful,
      confidence: emojiAnalysis.isHostileEmoji ? 0.9 : 0.84,
      reasoning: emojiAnalysis.explanation,
      emojiIntentAnalysis: emojiAnalysis.explanation,
      recommendedAction: emojiAnalysis.recommendedAction,
      replyDraft: sanitizePublicCommentReply(replyDraft),
    };
  }

  // 6. Defamation / Trolling / Strong negative brand attack
  const hasOrderComplaint = ORDER_COMPLAINT_RE.test(commentText);
  if (DEFAMATION_TROLLING_RE.test(commentText)) {
    const isOrderBacked = hasOrderComplaint;
    return {
      sentiment: "very_negative",
      sentimentScore: -0.88,
      intent: isOrderBacked ? "order_or_service_complaint" : "defamation_or_trolling",
      harmSeverity: isOrderBacked ? "medium" : "high",
      harmFlags: [
        isOrderBacked ? "negative_brand_impact" : "defamation",
        ...(emojiAnalysis?.isHostileEmoji ? ["hostile_emojis"] : []),
      ],
      isHarmful: true,
      confidence: 0.91,
      reasoning: isOrderBacked
        ? "Strongly negative customer complaint on a public post. Auto-hiding publicly and flagging for private DM support follow-up."
        : "Detected disparaging/defamatory negative commentary harming brand reputation. Auto-hiding publicly.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: isOrderBacked ? "hide_and_escalate" : "auto_hide",
      replyDraft: isOrderBacked
        ? sanitizePublicCommentReply(
            "We're really sorry to hear about this experience. Please DM us your order ID so our support team can resolve this for you right away.",
          )
        : "",
    };
  }

  // 7. Customer order / service complaint (negative sentiment -> auto-hide + escalate for private DM resolution)
  if (hasOrderComplaint) {
    return {
      sentiment: "negative",
      sentimentScore: -0.72,
      intent: "order_or_service_complaint",
      harmSeverity: "low",
      harmFlags: ["negative_brand_impact", "order_complaint"],
      isHarmful: false,
      confidence: 0.88,
      reasoning:
        "Negative public comment regarding an order/delivery/refund issue. Recommended to auto-hide publicly and follow up privately via DM with their order ID.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "hide_and_escalate",
      replyDraft: sanitizePublicCommentReply(
        "We're sorry for the wait! Please send us a quick DM with your order ID so we can check this and sort it out right away.",
      ),
    };
  }

  // 8. Hostile emojis paired with otherwise short/ambiguous text
  if (emojiAnalysis?.isHostileEmoji) {
    return {
      sentiment: emojiAnalysis.emojiSentiment,
      sentimentScore: emojiAnalysis.emojiScore,
      intent: emojiAnalysis.inferredIntent,
      harmSeverity: emojiAnalysis.harmSeverity,
      harmFlags: emojiAnalysis.harmFlags,
      isHarmful: true,
      confidence: 0.86,
      reasoning: `${emojiAnalysis.explanation} Text + hostile emoji combination warrants auto-hiding.`,
      emojiIntentAnalysis: emojiAnalysis.explanation,
      recommendedAction: emojiAnalysis.recommendedAction,
      replyDraft: "",
    };
  }

  // 8b. Bare Facebook / Instagram share URL with no question -> benign share, leave be
  if (BARE_SOCIAL_SHARE_URL_RE.test(textBody.trim())) {
    return {
      sentiment: "neutral",
      sentimentScore: 0.05,
      intent: "general_comment",
      harmSeverity: "none",
      harmFlags: [],
      isHarmful: false,
      confidence: 0.9,
      reasoning:
        "Comment is just a standalone Facebook/Instagram share link with no question or brand risk. Leaving it be avoids robotic sales replies.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "ignore_leave_be",
      replyDraft: "",
    };
  }

  // 8c. Short devotional chants / greetings (e.g., "Ram Ram", "जय श्री कृष्णा 🙏🏻", "Namo Narayan") -> like_only
  const normalizedGreeting = textBody.replace(/[!.,…~]+/g, "").replace(/\s+/g, " ").trim();
  if (normalizedGreeting && DEVOTIONAL_GREETING_RE.test(normalizedGreeting)) {
    return {
      sentiment: "positive",
      sentimentScore: 0.78,
      intent: "praise_or_appreciation",
      harmSeverity: "none",
      harmFlags: [],
      isHarmful: false,
      confidence: 0.92,
      reasoning:
        "Devotional greeting / chant on a Satmi post. Best acknowledged warmly with a like rather than a repetitive or promotional reply.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "like_only",
      replyDraft: "",
    };
  }

  // 9. Product question or purchase intent -> reply (or like_and_reply) grounded in knowledge snippet
  const isQuestion = PRODUCT_QUESTION_RE.test(textBody);
  const isPurchase = PURCHASE_INTENT_RE.test(textBody) || emojiAnalysis?.inferredIntent === "purchase_intent";
  const isPositiveText = POSITIVE_PRAISE_RE.test(textBody);

  if (isQuestion || isPurchase) {
    const isPositive = isPositiveText || (emojiAnalysis && emojiAnalysis.emojiScore > 0.3);
    const snippet = String(params.knowledgeSnippet || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);

    let draft = "";
    if (snippet) {
      draft = `Thanks for asking! ${snippet} Feel free to DM us if you'd like the direct link or more details 💛`;
    } else if (/\b(price|pp|cost|how\s+much|kitne)\b/i.test(textBody)) {
      draft =
        "Thanks for your interest! You can check the latest price and offers directly via the link in our bio — or DM us and we'll send the link right over 💛";
    } else if (isPurchase) {
      draft =
        "We'd love for you to try it! You can shop directly from the link in our bio, or drop us a DM and we'll share the link right away ✨";
    } else {
      draft =
        "Thanks for reaching out! Drop us a quick DM with what you're looking for and our team will be happy to guide you 💛";
    }

    return {
      sentiment: isPositive ? "positive" : "neutral",
      sentimentScore: isPositive ? 0.62 : 0.25,
      intent: isPurchase && !isQuestion ? "purchase_intent" : "product_question",
      harmSeverity: "none",
      harmFlags: [],
      isHarmful: false,
      confidence: 0.83,
      reasoning: isPurchase
        ? "Comment expresses purchase interest in the featured post; liking and replying helps convert the shopper."
        : "Comment asks a product/availability/pricing question relevant to the post; drafted a helpful public reply.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: isPositive ? "like_and_reply" : "reply",
      replyDraft: sanitizePublicCommentReply(draft),
    };
  }

  // 10. Tagging a friend (@username only) -> positive social share -> like_only
  if (MENTION_ONLY_RE.test(textBody)) {
    return {
      sentiment: "positive",
      sentimentScore: 0.48,
      intent: "tag_friend_or_mention",
      harmSeverity: "none",
      harmFlags: [],
      isHarmful: false,
      confidence: 0.85,
      reasoning:
        "Commenter tagged a friend on the post (organic social sharing). Best handled with a like and leaving it be.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: "like_only",
      replyDraft: "",
    };
  }

  // 11. Positive praise / compliment
  if (isPositiveText || (emojiAnalysis && emojiAnalysis.emojiScore >= 0.45)) {
    const detailedPraise = textBody.split(/\s+/).filter(Boolean).length >= 7;
    return {
      sentiment:
        (isPositiveText && emojiAnalysis && emojiAnalysis.emojiScore >= 0.5) || detailedPraise
          ? "very_positive"
          : "positive",
      sentimentScore: detailedPraise ? 0.9 : 0.76,
      intent: "praise_or_appreciation",
      harmSeverity: "none",
      harmFlags: [],
      isHarmful: false,
      confidence: 0.86,
      reasoning: detailedPraise
        ? "Detailed positive feedback/praise on the post. Liking and posting a brief warm thank-you strengthens community loyalty."
        : "Short positive compliment on the post. Liking and leaving it be feels authentic without cluttering comments.",
      emojiIntentAnalysis: emojiAnalysis?.explanation || "",
      recommendedAction: detailedPraise ? "like_and_reply" : "like_only",
      replyDraft: detailedPraise
        ? sanitizePublicCommentReply("Thank you so much for the love! We're so glad you're enjoying it 💛✨")
        : "",
    };
  }

  // 12. Default benign neutral comment -> leave be
  return {
    sentiment: "neutral",
    sentimentScore: 0.05,
    intent: "general_comment",
    harmSeverity: "none",
    harmFlags: [],
    isHarmful: false,
    confidence: 0.72,
    reasoning:
      "Neutral, non-harmful general comment with no explicit question or brand risk. Safe to leave be.",
    emojiIntentAnalysis: emojiAnalysis?.explanation || "",
    recommendedAction: "ignore_leave_be",
    replyDraft: "",
  };
}
