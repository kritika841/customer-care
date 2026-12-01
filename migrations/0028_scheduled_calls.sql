-- 0028: Scheduled Calls & Callback Timings
CREATE TABLE IF NOT EXISTS support_scheduled_calls (
  id TEXT PRIMARY KEY,
  ticket_id TEXT REFERENCES support_tickets(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  order_code TEXT NOT NULL DEFAULT '',
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 15,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','completed','missed','cancelled')),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  assigned_agent_id TEXT REFERENCES support_agents(user_id) ON DELETE SET NULL,
  assigned_agent_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','ai_detected')),
  created_by TEXT NOT NULL DEFAULT '',
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_scheduled_calls_status_time
  ON support_scheduled_calls(status, scheduled_at ASC);

CREATE INDEX IF NOT EXISTS idx_support_scheduled_calls_ticket
  ON support_scheduled_calls(ticket_id, scheduled_at DESC);

ALTER TABLE public.support_scheduled_calls ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE r TEXT; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.support_scheduled_calls FROM %I', r);
    END IF;
  END LOOP;
END $$;
