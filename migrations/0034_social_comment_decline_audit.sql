-- Additive migration 0034: Social Comment Decline Reason Audit Trail (Admin & Agent Visibility)

ALTER TABLE support_social_comments
  ADD COLUMN IF NOT EXISTS declined_reason TEXT NOT NULL DEFAULT '';

ALTER TABLE support_social_comments
  ADD COLUMN IF NOT EXISTS declined_by TEXT NOT NULL DEFAULT '';

ALTER TABLE support_social_comments
  ADD COLUMN IF NOT EXISTS declined_by_name TEXT NOT NULL DEFAULT '';

ALTER TABLE support_social_comments
  ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ;

ALTER TABLE support_social_comments
  ADD COLUMN IF NOT EXISTS declined_draft_snapshot TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_social_comments_declined
  ON support_social_comments (declined_at DESC)
  WHERE declined_reason <> '';
