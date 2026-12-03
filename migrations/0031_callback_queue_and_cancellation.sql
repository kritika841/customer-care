-- 0031: AI Callback Queue (optional timing) & Agent Cancellation Reasons for Admin Review
ALTER TABLE support_scheduled_calls
  ALTER COLUMN scheduled_at DROP NOT NULL;

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS trigger_message_id TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancelled_by TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancelled_by_role TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancel_reviewed_by TEXT NOT NULL DEFAULT '';

ALTER TABLE support_scheduled_calls
  ADD COLUMN IF NOT EXISTS cancel_reviewed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_support_scheduled_calls_trigger_msg
  ON support_scheduled_calls (ticket_id, trigger_message_id)
  WHERE trigger_message_id <> '';

CREATE INDEX IF NOT EXISTS idx_support_scheduled_calls_cancelled
  ON support_scheduled_calls (status, cancelled_at DESC NULLS LAST)
  WHERE status = 'cancelled';

-- Backfill existing open callback-requested tickets that do not yet have a scheduled call entry
INSERT INTO support_scheduled_calls (
  id, ticket_id, customer_name, customer_phone, customer_email, order_code,
  scheduled_at, duration_minutes, status, reason, notes,
  assigned_agent_id, assigned_agent_name, source, created_by, trigger_message_id
)
SELECT
  'call_ai_' || md5(t.id || ':' || COALESCE(esc.trigger_message_id, '')),
  t.id,
  LEFT(COALESCE(NULLIF(t.customer_name, ''), t.external_username, t.customer_email, 'Customer'), 200),
  LEFT(COALESCE(NULLIF(t.associated_phone, ''), ord.customer_phone, ''), 60),
  LEFT(COALESCE(t.customer_email, ''), 200),
  LEFT(COALESCE(ord.channel_order_id, ''), 60),
  NULL,
  15,
  'scheduled',
  LEFT(COALESCE(NULLIF(esc.ai_question_for_admin, ''), 'AI detected customer callback request'), 500),
  '',
  t.assignee_id,
  COALESCE(a.name, ''),
  'ai_detected',
  'ai_agent',
  COALESCE(esc.trigger_message_id, '')
FROM support_tickets t
LEFT JOIN orders ord ON ord.id = t.order_id
LEFT JOIN support_agents a ON a.user_id = t.assignee_id
LEFT JOIN LATERAL (
  SELECT e.ai_question_for_admin, e.trigger_message_id, e.action_category
  FROM support_ai_escalations e
  WHERE e.ticket_id = t.id
    AND e.status = 'pending'
    AND e.action_category = 'arrange_callback'
  ORDER BY e.created_at DESC
  LIMIT 1
) esc ON TRUE
WHERE t.status <> 'resolved'
  AND (
    esc.action_category = 'arrange_callback'
    OR COALESCE(t.tags::text, '') ILIKE '%Callback Requested%'
  )
  AND NOT EXISTS (
    SELECT 1 FROM support_scheduled_calls sc
    WHERE sc.ticket_id = t.id
  )
ON CONFLICT (id) DO NOTHING;
