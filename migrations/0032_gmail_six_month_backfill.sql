-- Migration 0032: Index reply_to_email for fast cross-thread customer history lookups
-- and schedule a one-time 180-day (6-month) Gmail history backfill (including outbound mail)
-- for any connected mailbox.

CREATE INDEX IF NOT EXISTS idx_support_tickets_reply_to_email
  ON support_tickets (LOWER(reply_to_email))
  WHERE COALESCE(reply_to_email, '') <> '';

UPDATE support_mailboxes
SET import_since = TO_CHAR((now() AT TIME ZONE 'UTC') - interval '180 days', 'YYYY/MM/DD'),
    import_cursor = '',
    import_complete = FALSE,
    last_error = ''
WHERE encrypted_refresh_token <> ''
  AND encrypted_refresh_token <> 'demo-encrypted-refresh-token';
