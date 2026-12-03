-- Additive migration 0030: Separated Instagram & Facebook Social Comments, Post Context & AI Moderation

CREATE TABLE IF NOT EXISTS support_social_posts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  external_post_id TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL DEFAULT '',
  media_url TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  posted_at TIMESTAMPTZ,
  post_context_summary TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, external_post_id)
);

CREATE INDEX IF NOT EXISTS idx_social_posts_platform_posted
  ON support_social_posts (platform, posted_at DESC NULLS LAST, updated_at DESC);

CREATE TABLE IF NOT EXISTS support_social_comments (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  external_comment_id TEXT NOT NULL,
  post_id TEXT REFERENCES support_social_posts(id) ON DELETE CASCADE,
  external_post_id TEXT NOT NULL DEFAULT '',
  parent_comment_id TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  author_username TEXT NOT NULL DEFAULT '',
  is_from_page BOOLEAN NOT NULL DEFAULT FALSE,
  comment_text TEXT NOT NULL DEFAULT '',
  has_emojis BOOLEAN NOT NULL DEFAULT FALSE,
  emoji_only BOOLEAN NOT NULL DEFAULT FALSE,
  emojis_extracted JSONB NOT NULL DEFAULT '[]'::jsonb,
  emoji_intent_analysis TEXT NOT NULL DEFAULT '',
  sentiment TEXT NOT NULL DEFAULT 'pending' CHECK (
    sentiment IN ('pending', 'very_positive', 'positive', 'neutral', 'mixed', 'negative', 'very_negative')
  ),
  sentiment_score NUMERIC(4,3),
  intent TEXT NOT NULL DEFAULT 'unclassified',
  harm_severity TEXT NOT NULL DEFAULT 'none' CHECK (
    harm_severity IN ('none', 'low', 'medium', 'high', 'critical')
  ),
  harm_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_harmful BOOLEAN NOT NULL DEFAULT FALSE,
  ai_confidence NUMERIC(4,3),
  ai_reasoning TEXT NOT NULL DEFAULT '',
  ai_recommended_action TEXT NOT NULL DEFAULT 'pending' CHECK (
    ai_recommended_action IN (
      'pending',
      'auto_hide',
      'reply',
      'like_and_reply',
      'like_only',
      'ignore_leave_be',
      'hide_and_escalate'
    )
  ),
  ai_reply_draft TEXT NOT NULL DEFAULT '',
  moderation_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    moderation_status IN (
      'pending',
      'draft_ready',
      'replied',
      'liked_only',
      'auto_hidden',
      'hidden_manual',
      'unhidden',
      'ignored',
      'escalated',
      'failed'
    )
  ),
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  hidden_at TIMESTAMPTZ,
  hidden_by TEXT NOT NULL DEFAULT '',
  hidden_reason TEXT NOT NULL DEFAULT '',
  is_liked BOOLEAN NOT NULL DEFAULT FALSE,
  like_status TEXT NOT NULL DEFAULT 'none' CHECK (
    like_status IN ('none', 'liked', 'not_supported_by_ig_api', 'failed')
  ),
  liked_at TIMESTAMPTZ,
  reply_text TEXT NOT NULL DEFAULT '',
  reply_external_id TEXT NOT NULL DEFAULT '',
  replied_at TIMESTAMPTZ,
  replied_by TEXT NOT NULL DEFAULT '',
  reply_status TEXT NOT NULL DEFAULT 'none' CHECK (
    reply_status IN ('none', 'draft', 'sent', 'failed')
  ),
  last_error TEXT NOT NULL DEFAULT '',
  commented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ai_analyzed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, external_comment_id)
);

CREATE INDEX IF NOT EXISTS idx_social_comments_platform_time
  ON support_social_comments (platform, commented_at DESC);

CREATE INDEX IF NOT EXISTS idx_social_comments_status
  ON support_social_comments (moderation_status, commented_at DESC);

CREATE INDEX IF NOT EXISTS idx_social_comments_sentiment
  ON support_social_comments (sentiment, commented_at DESC);

CREATE INDEX IF NOT EXISTS idx_social_comments_post
  ON support_social_comments (post_id, commented_at DESC);

CREATE INDEX IF NOT EXISTS idx_social_comments_hidden
  ON support_social_comments (is_hidden, commented_at DESC);

CREATE TABLE IF NOT EXISTS support_social_comment_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  auto_analyze_on_sync BOOLEAN NOT NULL DEFAULT TRUE,
  auto_hide_negative_harmful BOOLEAN NOT NULL DEFAULT TRUE,
  auto_hide_sensitivity TEXT NOT NULL DEFAULT 'balanced' CHECK (
    auto_hide_sensitivity IN ('strict', 'balanced', 'conservative')
  ),
  auto_like_positive BOOLEAN NOT NULL DEFAULT TRUE,
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ig_like_fallback_heart_reply BOOLEAN NOT NULL DEFAULT FALSE,
  brand_comment_persona TEXT NOT NULL DEFAULT 'You are Satmi''s friendly, crisp social media specialist replying publicly on Instagram and Facebook comments. Keep public replies short (1-2 sentences), warm, authentic, and strictly grounded in Satmi''s product catalog and policies. Never share private customer data publicly; for order-specific complaints, politely invite them to DM their order ID.',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO support_social_comment_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

DO $$ DECLARE t TEXT; r TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['support_social_posts','support_social_comments','support_social_comment_settings'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = r) THEN
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;
