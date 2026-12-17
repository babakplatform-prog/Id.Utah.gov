-- Migration 0002: Complete idempotent D1 schema for all tables queried by Cloudflare Pages Functions.
-- Safe to run on top of 0001_subscribers_compliance.sql (production) or on a blank preview database.
-- Uses CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS throughout.
--
-- Apply to Production (id-utah-portal-db / f56210ed-d136-44c0-9e5a-62c5a5dd1c71):
--   npx wrangler d1 execute id-utah-portal-db --remote --file=migrations/0002_complete_d1_schema.sql
--
-- Apply to Preview (id-utah-portal-db-preview / 6f9c4adf-8b61-4387-85ba-a0efcf46afc7):
--   npx wrangler d1 execute id-utah-portal-db-preview --remote --file=migrations/0002_complete_d1_schema.sql

CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'subscribed', 'unsubscribed', 'bounced', 'complained')),
  source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
  tags TEXT NOT NULL DEFAULT '[]',
  verification_token TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  subscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribe_reason TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT NOT NULL DEFAULT '',
  send_count INTEGER NOT NULL DEFAULT 0,
  bounce_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_subscribers_status ON subscribers (status);
CREATE INDEX IF NOT EXISTS idx_subscribers_email ON subscribers (email);
CREATE INDEX IF NOT EXISTS idx_subscribers_verification_token ON subscribers (verification_token);

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'subscribed'
    CHECK (status IN ('pending', 'subscribed', 'unsubscribed', 'bounced', 'complained')),
  consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
  source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
  tags TEXT NOT NULL DEFAULT '[]',
  verification_token TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  subscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribe_reason TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT NOT NULL DEFAULT '',
  send_count INTEGER NOT NULL DEFAULT 0,
  bounce_count INTEGER NOT NULL DEFAULT 0,
  unsubscribe_token TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status ON newsletter_subscribers (status);
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_email ON newsletter_subscribers (email);
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_verification_token ON newsletter_subscribers (verification_token);

CREATE TABLE IF NOT EXISTS newsletter_campaigns (
  id TEXT PRIMARY KEY,
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  preview_text TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL,
  physical_address TEXT NOT NULL DEFAULT '',
  audience_tag TEXT NOT NULL DEFAULT '',
  recipient_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT 'resend',
  status TEXT NOT NULL DEFAULT 'sent',
  error_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_campaigns_created_at ON newsletter_campaigns (created_at);

CREATE TABLE IF NOT EXISTS newsletter_send_logs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  subscriber_id TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  resend_message_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  wave_tag TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_campaign ON newsletter_send_logs (campaign_id);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_resend_id ON newsletter_send_logs (resend_message_id);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_email ON newsletter_send_logs (recipient_email);

CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  resend_message_id TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL DEFAULT '',
  bounce_type TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_events_type ON email_events (event_type);
CREATE INDEX IF NOT EXISTS idx_email_events_email ON email_events (recipient_email);
CREATE INDEX IF NOT EXISTS idx_email_events_resend_id ON email_events (resend_message_id);

CREATE TABLE IF NOT EXISTS email_waves (
  id TEXT PRIMARY KEY,
  wave_key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  wave_order INTEGER NOT NULL DEFAULT 1,
  target_size INTEGER NOT NULL DEFAULT 50,
  recommended_interval_minutes INTEGER NOT NULL DEFAULT 45,
  status TEXT NOT NULL DEFAULT 'planned',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drip_campaigns (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  preview_text TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT '',
  cta_url TEXT NOT NULL DEFAULT '',
  physical_address TEXT NOT NULL DEFAULT '',
  campaign_type TEXT NOT NULL DEFAULT 'newsletter',
  audience_tag TEXT NOT NULL DEFAULT '',
  wave_size INTEGER NOT NULL DEFAULT 50,
  interval_minutes INTEGER NOT NULL DEFAULT 45,
  total_recipients INTEGER NOT NULL DEFAULT 0,
  queued_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  waves_completed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'scheduled',
  next_run_at TEXT NOT NULL DEFAULT '',
  last_run_at TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drip_campaigns_status_next_run ON drip_campaigns (status, next_run_at);

CREATE TABLE IF NOT EXISTS drip_queue_items (
  id TEXT PRIMARY KEY,
  drip_id TEXT NOT NULL,
  subscriber_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  wave_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_status ON drip_queue_items (drip_id, status);

CREATE TABLE IF NOT EXISTS email_blacklist (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL UNIQUE,
  match_type TEXT NOT NULL DEFAULT 'email',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Admin Blacklist',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  contact TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  expected_code TEXT NOT NULL,
  last_entered_code TEXT NOT NULL DEFAULT '',
  last_pin TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  remember_me INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  bio_data TEXT,
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  external_sync_status TEXT NOT NULL DEFAULT 'local_only',
  external_synced_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions (updated_at);

CREATE TABLE IF NOT EXISTS verification_logs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  contact TEXT NOT NULL,
  method TEXT NOT NULL,
  code_entered TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'verification_code',
  ip_address TEXT NOT NULL DEFAULT '',
  external_sync_status TEXT NOT NULL DEFAULT 'local_only',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verification_logs_session ON verification_logs (session_id);

CREATE TABLE IF NOT EXISTS visitor_alerts (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  code_entered TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registered_accounts (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'sender')),
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_admin_users_email ON admin_users(email);

