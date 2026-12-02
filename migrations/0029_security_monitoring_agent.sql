-- Additive migration 0029: Security Monitoring Agent & Admin Approval Queue

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS security_flag_status TEXT NOT NULL DEFAULT '';

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS security_flags JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS support_security_reviews (
  id TEXT PRIMARY KEY,
  ticket_id TEXT REFERENCES support_tickets(id) ON DELETE SET NULL,
  ticket_number BIGINT,
  channel TEXT NOT NULL DEFAULT '',
  source_action TEXT NOT NULL CHECK (
    source_action IN (
      'ai_triage',
      'ai_craft_reply',
      'agent_reply',
      'ai_approve_reply',
      'ai_decline_reply',
      'ai_resolve_escalation',
      'ai_memory_command',
      'ai_knowledge_upsert',
      'ai_memory_propose'
    )
  ),
  review_kind TEXT NOT NULL CHECK (
    review_kind IN ('response_approval', 'memory_approval', 'security_alert')
  ),
  status TEXT NOT NULL DEFAULT 'pending_admin_approval' CHECK (
    status IN ('pending_admin_approval', 'approved', 'rejected', 'dismissed')
  ),
  severity TEXT NOT NULL DEFAULT 'high' CHECK (
    severity IN ('low', 'medium', 'high', 'critical')
  ),
  risk_score NUMERIC(4,3) NOT NULL DEFAULT 0.850,
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT 'system',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  customer_query TEXT NOT NULL DEFAULT '',
  agent_instruction TEXT NOT NULL DEFAULT '',
  flagged_response TEXT NOT NULL DEFAULT '',
  proposed_memory_payload JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_by_name TEXT NOT NULL DEFAULT '',
  review_notes TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_reviews_status
  ON support_security_reviews (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_reviews_ticket
  ON support_security_reviews (ticket_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_reviews_severity
  ON support_security_reviews (severity, status, created_at DESC);

ALTER TABLE public.support_security_reviews ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE r TEXT; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.support_security_reviews FROM %I', r);
    END IF;
  END LOOP;
END $$;
