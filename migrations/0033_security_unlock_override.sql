-- Additive migration 0033: Ticket Security Unlock Override for Admin-Verified Tickets

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS security_override_by TEXT NOT NULL DEFAULT '';

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS security_override_at TIMESTAMPTZ;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS security_override_until_message_id TEXT NOT NULL DEFAULT '';
