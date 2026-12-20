-- Migration 0003: Add indexes for all high-frequency queries in functions/api/[[path]].ts and functions/_compliance.ts.
-- Prioritizes /api/admin/dashboard, /api/admin/newsletter, and supporting lookups to eliminate full table scans.
-- Safe and idempotent to run once D1 quota resets at 00:00 UTC:
--   npx wrangler d1 execute id-utah-portal-db --remote --file=migrations/0003_add_query_indexes.sql
--   npx wrangler d1 execute id-utah-portal-db-preview --remote --file=migrations/0003_add_query_indexes.sql

-- 1. /api/admin/dashboard: sessions, verification_logs, visitor_alerts, registered_accounts
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_logs_created_at ON verification_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_logs_session_created ON verification_logs (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_alerts_created_at ON visitor_alerts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_alerts_email_created ON visitor_alerts (email_alert_sent, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_registered_accounts_created_at ON registered_accounts (created_at DESC);

-- 2. /api/admin/dashboard & /api/admin/newsletter: subscribers, campaigns, send_logs, drip, waves, blacklist
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_created_at ON newsletter_subscribers (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status_created ON newsletter_subscribers (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_unsubscribe_token ON newsletter_subscribers (unsubscribe_token);
CREATE INDEX IF NOT EXISTS idx_newsletter_campaigns_created_at ON newsletter_campaigns (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_sent_at ON newsletter_send_logs (sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_sent_status ON newsletter_send_logs (sent_at DESC, status, provider);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_resend_msg_id ON newsletter_send_logs (resend_message_id);
CREATE INDEX IF NOT EXISTS idx_drip_campaigns_created_at ON drip_campaigns (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drip_campaigns_status_next_run ON drip_campaigns (status, next_run_at ASC);
CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_status ON drip_queue_items (drip_id, status);
CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_sub ON drip_queue_items (drip_id, subscriber_id);
CREATE INDEX IF NOT EXISTS idx_email_waves_order_created ON email_waves (wave_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_email_blacklist_created_at ON email_blacklist (created_at DESC);

-- 3. Auth & admin user lookups
CREATE INDEX IF NOT EXISTS idx_admin_users_email ON admin_users (email);
CREATE INDEX IF NOT EXISTS idx_admin_users_created_at ON admin_users (created_at ASC);
CREATE INDEX IF NOT EXISTS idx_admin_users_role ON admin_users (role);


