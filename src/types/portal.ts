export type SignInMethod = 'username' | 'email' | 'mobile';

export type PortalView =
  | 'signin-step1'
  | 'signin-step2'
  | 'security-code'
  | 'verify-code'
  | 'loading-redirect'
  | 'pending-approval'
  | 'bio-data'
  | 'bio-submitted'
  | 'register'
  | 'forgot';

export type SessionStatus =
  | 'initiated'
  | 'code_pending'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'bio_completed';

export interface BioDataPayload {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  email: string;
  phone: string;
  streetAddress: string;
  city: string;
  stateRegion: string;
  postalCode: string;
  claimantRefId: string;
  occupation: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
}

export interface VerificationLogRecord {
  id: string;
  sessionId: string;
  contact: string;
  method: SignInMethod;
  codeEntered: string;
  expectedCode: string;
  sourceType: 'verification_code' | 'phone_code' | 'email_code' | 'username_code' | 'pin';
  ipAddress: string;
  userAgent: string;
  externalSyncStatus: 'local_only' | 'synced' | 'failed';
  createdAt: string;
}

export interface ClaimantSessionRecord {
  id: string;
  method: SignInMethod;
  contact: string;
  username?: string;
  passwordEntered: string;
  verificationCode: string;
  lastPin: string;
  expectedCode: string;
  status: SessionStatus;
  rememberMe: boolean;
  ipAddress: string;
  userAgent: string;
  bioData: BioDataPayload | null;
  adminNote: string;
  externalSyncStatus: 'local_only' | 'synced' | 'failed';
  externalSyncedAt: string;
  verificationLogs?: VerificationLogRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface VisitorAlertRecord {
  id: string;
  eventType:
    | 'page_visit'
    | 'signin_attempt'
    | 'password_submitted'
    | 'code_submitted'
    | 'bio_submitted'
    | 'account_registered';
  contact: string;
  method: string;
  codeEntered: string;
  detail: string;
  ipAddress: string;
  userAgent: string;
  emailAlertSent: boolean;
  emailAlertTarget: string;
  createdAt: string;
}

export interface RegisteredAccountRecord {
  id: string;
  username?: string;
  fullName: string;
  email: string;
  createdAt: string;
}

export interface AdminSettings {
  alertEmail: string;
  webhookUrl: string;
  externalDbApiKey: string;
  emailAlertsEnabled: boolean;
  soundAlertsEnabled: boolean;
}

export interface LocalStorageBackup {
  id: string;
  savedAt: string;
  recordCount: number;
  sessions: ClaimantSessionRecord[];
  alerts: VisitorAlertRecord[];
  verificationLogs?: VerificationLogRecord[];
}

export type SubscriberStatus =
  | 'pending'
  | 'subscribed'
  | 'unsubscribed'
  | 'bounced'
  | 'complained';

export interface NewsletterSubscriberRecord {
  id: string;
  email: string;
  name: string;
  status: SubscriberStatus;
  consentSource: string;
  source: string;
  tags: string[];
  subscribedAt: string;
  unsubscribedAt: string;
  unsubscribeReason: string;
  lastSentAt: string;
  sendCount: number;
  unsubscribeToken: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriberCountsSummary {
  total: number;
  subscribed: number;
  pending: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}

export interface SubscriberTagCount {
  tag: string;
  total: number;
  subscribed: number;
}

export type EmailProviderId =
  | 'resend'
  | 'brevo'
  | 'elasticemail'
  | 'mailersend'
  | 'mailtrap'
  | 'mailgun';

export type EmailDispatchRoute = 'auto' | EmailProviderId;

export interface EmailProviderQuotaDetail {
  id: EmailProviderId;
  label: string;
  configured: boolean;
  dailyLimit: number;
  sentLast24h: number;
  alertEmailsLast24h: number;
  usedLast24h: number;
  remainingLast24h: number;
}

export interface ResendQuotaStatus {
  sentLast24h: number;
  alertEmailsLast24h: number;
  totalLast24h: number;
  dailyLimit: number;
  configuredProviders?: EmailProviderId[];
  providers?: Record<EmailProviderId, EmailProviderQuotaDetail>;
}

export type MailerRoutingMode = 'active' | 'warmup' | 'paused';

export type MailerPolicyPresetId = 'safe_warmup' | 'pause_new' | 'full_balanced';

export interface MailerProviderPolicy {
  mode: MailerRoutingMode;
  dailyCap: number;
  maxPerBatch: number;
  pacingMs: number;
}

export interface MailerRoutingPolicy {
  defaultRoute: EmailDispatchRoute;
  autoBenchOnError: boolean;
  providers: Record<EmailProviderId, MailerProviderPolicy>;
  updatedAt: string;
}

export type MailerSendAllocationMap = Partial<Record<EmailProviderId, number>>;

export interface EmailProviderDiagnosticItem {
  id: EmailProviderId;
  label: string;
  configured: boolean;
  ok: boolean;
  httpStatus?: number;
  dailyLimit: number;
  summary: string;
  detail?: string;
}

export interface NewsletterCampaignRecord {
  id: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  physicalAddress: string;
  audienceTag?: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  provider: string;
  status: 'sending' | 'sent' | 'partial' | 'failed';
  errorSummary: string;
  createdAt: string;
}

export interface NewsletterSendLogRecord {
  id: string;
  campaignId: string;
  subscriberId: string;
  recipientEmail: string;
  resendMessageId: string;
  provider?: string;
  waveTag?: string;
  status: 'sent' | 'delivered' | 'bounced' | 'complained' | 'failed';
  sentAt: string;
}

export type EmailWaveStatus = 'ready' | 'scheduled' | 'sending' | 'completed' | 'paused';

export interface EmailWaveRecord {
  id: string;
  waveKey: string;
  label: string;
  waveOrder: number;
  targetSize: number;
  recommendedIntervalMinutes: number;
  status: EmailWaveStatus;
  notes: string;
  totalCount: number;
  activeCount: number;
  sentCount: number;
  suppressedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DripQueueItemRecord {
  id: string;
  dripId: string;
  subscriberId: string;
  email: string;
  name: string;
  waveKey?: string;
  status: 'queued' | 'processing' | 'sent' | 'failed' | 'skipped';
  errorMessage: string;
  sentAt: string;
  updatedAt: string;
}

export type DripCampaignStatus =
  | 'scheduled'
  | 'sending'
  | 'paused'
  | 'completed'
  | 'cancelled';

export interface DripCampaignRecord {
  id: string;
  campaignId: string;
  campaignType: 'newsletter' | 'promotion';
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
  physicalAddress: string;
  audienceTag: string;
  providerRoute?: EmailDispatchRoute;
  waveSize: number;
  intervalMinutes: number;
  batchDelayMs?: number;
  totalRecipients: number;
  queuedCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  wavesCompleted: number;
  status: DripCampaignStatus;
  nextRunAt: string;
  lastRunAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

export interface RejectedImportRow {
  rowNumber: number;
  email: string;
  rawInput: string;
  reason: string;
}

export interface SubscriberImportCommitSummary {
  added: number;
  skippedDuplicate: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  rejectedRows: RejectedImportRow[];
  subscribers: NewsletterSubscriberRecord[];
  message: string;
}

export interface PortalConfig {
  brandName: string;
  portalSubtitle: string;
  footerTagline: string;
  orgName: string;
  primaryColor: string;
  contactPlaceholder: string;
  showDemoCodeHint: boolean;
  showAdminLinkInMenu: boolean;
}

export type MfaChannel = 'email' | 'phone';

export type IdpView =
  | 'step1'
  | 'step2'
  | 'step3'
  | 'step4'
  | 'redirecting'
  | 'register'
  | 'forgot';

export type SpView = 'verify' | 'complete' | 'bio-data' | 'bio-submitted';

export type DocTabKey = 'overview' | 'flow' | 'responsive' | 'handoff';

export interface MemberProfile {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  address1: string;
  address2: string;
  city: string;
  stateRegion: string;
  postalCode: string;
  phone: string;
  dateOfBirth: string;
  claimantRefId: string;
  occupation: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
}

export type DeliverabilityStatus = 'pass' | 'warn' | 'fail';

export interface DeliverabilityCheckItem {
  id: 'spf' | 'dmarc' | 'dkim' | 'isolation' | 'content';
  label: string;
  status: DeliverabilityStatus;
  summary: string;
  recordsFound: string[];
  recommendation?: string;
  recommendedDnsRecord?: {
    type: 'TXT' | 'MX' | 'CNAME';
    host: string;
    value: string;
  };
}

export interface DeliverabilityReport {
  domain: string;
  rootDomain: string;
  isSubdomain: boolean;
  checkedAt: string;
  score: number;
  verdict: 'ready' | 'warning' | 'action_required';
  resendDomainStatus: 'verified' | 'pending' | 'not_found' | 'unconfigured' | 'error';
  resendDomainRegion?: string;
  checks: DeliverabilityCheckItem[];
}

export type EmailBlacklistMatchType = 'email' | 'domain';

export interface EmailBlacklistEntry {
  id: string;
  pattern: string;
  matchType: EmailBlacklistMatchType;
  reason: string;
  source: string;
  createdAt: string;
}

export type PreDispatchFlagCategory =
  | 'invalid_syntax'
  | 'disposable_domain'
  | 'blacklisted'
  | 'no_mx_record'
  | 'suppressed_status'
  | 'domain_typo';

export interface PreDispatchFlaggedItem {
  subscriberId: string;
  email: string;
  name: string;
  waveTag: string;
  categories: PreDispatchFlagCategory[];
  severity: 'block' | 'warn';
  reasons: string[];
  suggestedFix?: string;
}

export interface PreDispatchCheckCounts {
  invalidSyntax: number;
  disposableDomain: number;
  blacklisted: number;
  noMxRecord: number;
  suppressedStatus: number;
  domainTypo: number;
}

export interface PreDispatchCheckReport {
  checkedAt: string;
  audienceTag: string;
  totalScanned: number;
  cleanCount: number;
  flaggedCount: number;
  blockedCount: number;
  warningCount: number;
  counts: PreDispatchCheckCounts;
  mxChecked: boolean;
  mxDomainsChecked: number;
  flaggedItems: PreDispatchFlaggedItem[];
  cleanRecipientIds: string[];
  blockedRecipientIds: string[];
  contentSpamScore?: number;
  contentSpamStatus?: 'pass' | 'warn' | 'fail';
}

export type AdminAccountRole = 'owner' | 'admin' | 'sender';

export interface AdminUserAccount {
  id: string;
  email: string;
  fullName: string;
  role: AdminAccountRole;
  createdAt: string;
  lastLoginAt?: string;
}

export interface PortalVisitSample {
  id: string;
  eventType: VisitorAlertRecord['eventType'];
  createdAt: string;
}

