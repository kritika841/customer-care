-- Additive migration 0027: Restricted email domains & AI no-response domain flagging

ALTER TABLE support_ai_settings
  ADD COLUMN IF NOT EXISTS restricted_email_domains JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS support_email_domain_flags (
  domain TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'flagged' CHECK (status IN ('flagged', 'restricted', 'allowed')),
  source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('manual', 'ai', 'heuristic', 'history')),
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  signals JSONB NOT NULL DEFAULT '{}'::jsonb,
  sample_subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
  sample_senders JSONB NOT NULL DEFAULT '[]'::jsonb,
  inbound_count INTEGER NOT NULL DEFAULT 0,
  outbound_reply_count INTEGER NOT NULL DEFAULT 0,
  last_seen_at TIMESTAMPTZ,
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_domain_flags_status
  ON support_email_domain_flags (status, updated_at DESC);

ALTER TABLE support_email_domain_flags ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE r TEXT; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.support_email_domain_flags FROM %I', r);
    END IF;
  END LOOP;
END $$;
