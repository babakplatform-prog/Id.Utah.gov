-- Migration 0004: Persist selected Sending Route (auto | resend | brevo | mailjet) on drip campaigns.
-- Note: functions/_compliance.ts also ensures this column dynamically via ensureColumnD1.
ALTER TABLE drip_campaigns ADD COLUMN provider_route TEXT NOT NULL DEFAULT 'auto';
