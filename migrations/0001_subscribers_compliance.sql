-- Migration: Extend newsletter_subscribers for full compliance, suppression, tagging, and audit logging.
-- Safe to run against Cloudflare D1 (`wrangler d1 execute ... --file=migrations/0001_subscribers_compliance.sql`)
-- or SQLite; existing runtime code also performs idempotent column checks at startup.

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'subscribed',
  consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
  source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
  tags TEXT NOT NULL DEFAULT '[]',
  subscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribed_at TEXT NOT NULL DEFAULT '',
  unsubscribe_reason TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT NOT NULL DEFAULT '',
  send_count INTEGER NOT NULL DEFAULT 0,
  unsubscribe_token TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status ON newsletter_subscribers (status);
CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_email ON newsletter_subscribers (email);

CREATE TABLE IF NOT EXISTS newsletter_send_logs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  subscriber_id TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  resend_message_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_campaign ON newsletter_send_logs (campaign_id);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_resend_id ON newsletter_send_logs (resend_message_id);
CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_email ON newsletter_send_logs (recipient_email);
