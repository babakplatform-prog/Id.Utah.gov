import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_AUTOMATION_PRESETS,
  buildClaimantsCsv,
  buildResendEmailPayload,
  buildSendLogsCsv,
  buildSubscribersCsv,
  buildVerificationLogsCsv,
  CLAIM_NOTIFICATION_PRESET,
  computeDripScheduleSummary,
  computeWavePartitionPlan,
  DEFAULT_PORTAL_CONFIG,
  EMAIL_COMPOSER_TEMPLATES,
  evaluateDeliverabilityRecords,
  extractSubscriberEntriesFromText,
  formatCountdownMs,
  inferContactMethod,
  inspectEmailSpamRisk,
  inspectEmailTemplateVariables,
  maskContact,
  normalizeWaveKey,
  parseSubscriberBulkInput,
  parseTestSeedEmails,
  sanitizePortalConfig,
  validateBioData,
  validateContactInput,
  validateEmailDomainName,
  validatePublicImportUrl,
  validateSendingSubdomainEmail,
  validateUsernameOrEmail,
  validateVerificationCode,
} from './portalLogic';
import { createBlankBioData } from './demoDirectory';
import {
  buildWaveDeliveryScoreboard,
  computeNextSetReminderState,
  createDefaultReminderConfig,
  formatPacingCountdown,
} from './waveAnalytics';
import { zipSync, strToU8 } from 'fflate';
import { parseXlsxBufferToRows } from './xlsxReader';
import {
  importUnsubscribeSigningKey,
  parseBrevoWebhookEvents,
  signUnsubscribeToken,
  verifyResendWebhookSignature,
  verifyUnsubscribeToken,
} from './unsubscribeToken';
import {
  buildRejectedImportCsv,
  buildSubscriberImportPlan,
  detectColumnMapping,
  normalizePastedListToMatrix,
  parseDelimitedMatrix,
} from './subscriberImport';
import {
  buildAdminSessionCookie,
  buildClearAdminSessionCookie,
  extractBearerToken,
  extractSessionCookieToken,
  generateAdminResetCode,
  hashAdminAccessCode,
  hashAdminResetCode,
  isSameOriginMutationAllowed,
  normalizeAdminEmail,
  signAdminSessionToken,
  validateAdminCodeFormat,
  validateAdminEmailFormat,
  validateAdminPasswordFormat,
  verifyAdminAccessCodeHash,
  verifyAdminResetCodeHash,
  verifyAdminSessionToken,
  verifyEnvAdminAccessCode,
} from './adminAuth';
import {
  approvalSessionToLiveEvent,
  verificationLogToLiveEvent,
  visitorAlertToLiveEvent,
} from './adminNotifications';
import {
  estimateImportWrites,
  estimateResetWrites,
  estimateSendWrites,
  estimateSplitWrites,
  evaluateWriteGuardSummary,
  getUtcResetInfo,
  shouldRequireHeavyWriteConfirm,
} from './writeQuotaGuard';
import {
  buildFlaggedRecipientsCsv,
  checkEmailSyntax,
  evaluateRecipientsPreDispatch,
  isDisposableDomain,
  parseBlacklistInput,
} from './preDispatchCheck';
import {
  addSentLogsToQuotaStatus,
  allocateProviderBatchCounts,
  assignWaveRotationProviders,
  buildMailerPolicyPreset,
  buildMultiProviderQuotaStatus,
  clearProviderAuthCooldown,
  computeEffectiveMailerPoolSummary,
  createDefaultMailerRoutingPolicy,
  DEFAULT_MAILER_PROVIDER_POLICIES,
  dispatchWithProviderOverflow,
  evaluateDailyQuotaThreshold,
  fetchWithRateLimitRetry,
  isProviderInAuthCooldown,
  isQuotaErrorText,
  isTransientRateLimitOrUpstreamStatus,
  normalizeMailerRoutingPolicy,
  normalizeProviderCredentials,
  parseOptionalPrimaryProvider,
  parsePreferredEmailRoute,
  parseProviderAllocations,
  parseRetryAfterMs,
  probeEmailProvidersHealth,
  sanitizeProviderCredential,
} from './emailProviders';
import type {
  ClaimantSessionRecord,
  EmailBlacklistEntry,
  NewsletterSubscriberRecord,
  SubscriberStatus,
  VerificationLogRecord,
} from '../types/portal';

test('validateContactInput handles email and mobile methods accurately', () => {
  assert.equal(validateContactInput('email', 'user@loveportal.org').valid, true);
  assert.equal(validateContactInput('email', 'invalid-email').valid, false);
  assert.equal(validateContactInput('email', '').valid, false);

  assert.equal(validateContactInput('mobile', '+1 (555) 234-5678').valid, true);
  assert.equal(validateContactInput('mobile', '123').valid, false);
  assert.equal(validateContactInput('mobile', '').valid, false);
});

test('validateUsernameOrEmail accepts usernames, usernames with @, emails, and rejects malformed domain emails', () => {
  assert.equal(validateUsernameOrEmail('alexmorgan').valid, true);
  assert.equal(validateUsernameOrEmail('Ronaldhoward820').valid, true);
  assert.equal(validateUsernameOrEmail('olowo53287@5').valid, true);
  assert.equal(validateUsernameOrEmail('alex@loveportal.org').valid, true);
  assert.equal(validateUsernameOrEmail('bad@email.').valid, false);
  assert.equal(validateUsernameOrEmail('bad name').valid, false);
  assert.equal(validateUsernameOrEmail('').valid, false);
  assert.equal(inferContactMethod('alex@loveportal.org'), 'email');
  assert.equal(inferContactMethod('Ronaldhoward820'), 'username');
  assert.equal(inferContactMethod('olowo53287@5'), 'username');
  assert.equal(inferContactMethod('+1 (555) 234-5678'), 'mobile');
});

test('validateVerificationCode enforces 4-8 alphanumeric characters', () => {
  assert.equal(validateVerificationCode('482910').valid, true);
  assert.equal(validateVerificationCode('AB12').valid, true);
  assert.equal(validateVerificationCode('12').valid, false);
  assert.equal(validateVerificationCode('123456789').valid, false);
});

test('maskContact masks emails, usernames, and phone numbers cleanly', () => {
  assert.equal(maskContact('email', 'alex@loveportal.org'), 'al**@lo********.***');
  assert.equal(maskContact('email', 'robert.johnson@gmail.com'), 'ro************@gm***.***');
  assert.equal(maskContact('username', 'alexmorgan'), 'al********');
  assert.equal(maskContact('mobile', '+1 (555) 890-1234'), '***-***-1234');
});

test('validateBioData requires core fields and valid contact values', () => {
  const validBio = {
    firstName: 'Jordan',
    lastName: 'Taylor',
    dateOfBirth: '1992-05-14',
    email: 'jordan@example.com',
    phone: '+1 555 444 9876',
    streetAddress: '450 Center St',
    city: 'Austin',
    stateRegion: 'TX',
    postalCode: '78701',
    claimantRefId: 'CLM-2026-991',
    occupation: 'Designer',
    emergencyContactName: 'Morgan Taylor',
    emergencyContactPhone: '5551112222',
  };
  assert.equal(validateBioData(validBio).valid, true);
  assert.equal(validateBioData({ ...validBio, firstName: '' }).valid, false);
  assert.equal(validateBioData({ ...validBio, email: 'bad' }).valid, false);
});

test('buildClaimantsCsv formats RFC-4180 CSV with individual columns for every data field', () => {
  const sample: ClaimantSessionRecord[] = [
    {
      id: 'sess-1',
      method: 'email',
      contact: 'jordan@example.com',
      passwordEntered: 'Pass123!',
      verificationCode: '749201',
      lastPin: '749201',
      expectedCode: '749201',
      status: 'bio_completed',
      rememberMe: true,
      ipAddress: '127.0.0.1',
      userAgent: 'Chromium',
      bioData: {
        firstName: 'Jordan',
        lastName: 'Taylor',
        dateOfBirth: '1992-05-14',
        email: 'jordan@example.com',
        phone: '5554449876',
        streetAddress: '450 Center St, Apt 2B',
        city: 'Austin',
        stateRegion: 'TX',
        postalCode: '78701',
        claimantRefId: 'CLM-2026-991',
        occupation: 'Designer',
        emergencyContactName: 'Morgan Taylor',
        emergencyContactPhone: '5551112222',
      },
      adminNote: '',
      externalSyncStatus: 'synced',
      externalSyncedAt: '2026-12-13T17:05:00Z',
      verificationLogs: [
        {
          id: 'vlog-1',
          sessionId: 'sess-1',
          contact: 'jordan@example.com',
          method: 'email',
          codeEntered: '749201',
          expectedCode: '749201',
          sourceType: 'email_code',
          ipAddress: '127.0.0.1',
          userAgent: 'Chromium',
          externalSyncStatus: 'synced',
          createdAt: '2026-12-13T17:02:00Z',
        },
      ],
      createdAt: '2026-12-13T17:00:00Z',
      updatedAt: '2026-12-13T17:05:00Z',
    },
  ];

  const csv = buildClaimantsCsv(sample);
  assert.ok(csv.includes('Username or Email'));
  assert.ok(csv.includes('Last PIN / Verification Code'));
  assert.ok(csv.includes(',SSN,'));
  assert.ok(csv.includes(',Zip Code,'));
  assert.ok(!csv.includes(',Occupation,'));
  assert.ok(!csv.includes(',Emergency Contact,'));
  assert.ok(csv.includes('"450 Center St, Apt 2B"'));
  assert.ok(csv.includes('CLM-2026-991'));
  assert.ok(csv.includes('synced'));
  assert.equal(csv.split('\r\n').length, 2);
});

test('buildVerificationLogsCsv exports logged phone and email verification codes cleanly', () => {
  const logs: VerificationLogRecord[] = [
    {
      id: 'vlog-1',
      sessionId: 'sess-1',
      contact: '+15551234567',
      method: 'mobile',
      codeEntered: '884210',
      expectedCode: '884210',
      sourceType: 'phone_code',
      ipAddress: '127.0.0.1',
      userAgent: 'Chromium',
      externalSyncStatus: 'synced',
      createdAt: '2026-12-13T17:02:00Z',
    },
  ];

  const csv = buildVerificationLogsCsv(logs);
  assert.ok(csv.includes('Code / PIN Entered'));
  assert.ok(csv.includes('+15551234567'));
  assert.ok(csv.includes('884210'));
  assert.equal(csv.split('\r\n').length, 2);
});

test('parseSubscriberBulkInput parses single, comma-separated, Name <email>, and CSV exports cleanly', () => {
  const raw = [
    '"Email","Name","Status"',
    'Alice Smith <alice@example.com>',
    'bob@example.com, Bob Jones',
    '"Carol Reed","carol@example.com","subscribed"',
    'dave@example.com',
    'ALICE@example.com',
    'not-an-email',
  ].join('\n');

  const parsed = parseSubscriberBulkInput(raw);
  assert.equal(parsed.valid.length, 4);
  assert.deepEqual(parsed.valid[0], { email: 'alice@example.com', name: 'Alice Smith' });
  assert.deepEqual(parsed.valid[1], { email: 'bob@example.com', name: 'Bob Jones' });
  assert.deepEqual(parsed.valid[2], { email: 'carol@example.com', name: 'Carol Reed' });
  assert.equal(parsed.invalid.length, 1);
  assert.equal(parsed.invalid[0], 'not-an-email');
});

test('validatePublicImportUrl normalizes Google Drive/Sheets URLs and blocks private hosts', () => {
  const sheet = validatePublicImportUrl('https://docs.google.com/spreadsheets/d/abc123XYZ/edit?gid=42#gid=42');
  assert.equal(sheet.ok, true);
  assert.equal(sheet.normalizedUrl, 'https://docs.google.com/spreadsheets/d/abc123XYZ/export?format=csv&gid=42');

  const drive = validatePublicImportUrl('https://drive.google.com/file/d/file999/view?usp=sharing');
  assert.equal(drive.ok, true);
  assert.equal(drive.normalizedUrl, 'https://drive.google.com/uc?export=download&id=file999');

  assert.equal(validatePublicImportUrl('http://example.com/list.csv').ok, false);
  assert.equal(validatePublicImportUrl('https://127.0.0.1/secret').ok, false);
  assert.equal(validatePublicImportUrl('https://169.254.169.254/latest/meta-data').ok, false);
});

test('extractSubscriberEntriesFromText parses JSON contacts and skips unsubscribed entries', () => {
  const jsonText = JSON.stringify({
    contacts: [
      { email: 'active@example.com', first_name: 'Sam', last_name: 'Lee', unsubscribed: false },
      { email: 'optedout@example.com', first_name: 'Pat', unsubscribed: true },
    ],
  });
  const res = extractSubscriberEntriesFromText(jsonText);
  assert.equal(res.valid.length, 1);
  assert.deepEqual(res.valid[0], { email: 'active@example.com', name: 'Sam Lee' });
  assert.equal(res.unsubscribedSkipped, 1);
});

test('buildResendEmailPayload escapes HTML, sets RFC-8058 unsubscribe headers, palette, and Manage Preferences', () => {
  const payload = buildResendEmailPayload({
    fromName: 'Department of Workforce Services',
    fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
    replyTo: 'hello@departmentofworkforceservices.com.ng',
    toEmail: 'subscriber@example.com',
    recipientName: 'Jordan',
    subject: 'Spring Release',
    previewText: 'New updates inside',
    bodyText: 'Check out <script>alert(1)</script> & latest news.',
    physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
    unsubscribeUrl: 'https://departmentofworkforceservices.com.ng/unsubscribe?token=tok123',
    campaignType: 'promotion',
    ctaLabel: 'Claim Offer',
    ctaUrl: 'https://departmentofworkforceservices.com.ng/offer',
  });

  assert.equal(
    payload.from,
    'Department of Workforce Services <news@mail.departmentofworkforceservices.com.ng>'
  );
  assert.equal(payload.reply_to, 'hello@departmentofworkforceservices.com.ng');
  assert.equal(
    payload.headers['List-Unsubscribe'],
    '<https://departmentofworkforceservices.com.ng/unsubscribe?token=tok123>'
  );
  assert.equal(payload.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(!payload.html.includes('<script>'));
  assert.ok(payload.html.includes('&lt;script&gt;'));
  assert.ok(payload.html.includes('Announcement'));
  assert.ok(payload.html.includes('#0F2A44'));
  assert.ok(payload.html.includes('#C8A24A'));
  assert.ok(payload.html.includes('color-scheme'));
  assert.ok(payload.html.includes('Manage Preferences'));
  assert.ok(payload.html.includes('https://departmentofworkforceservices.com.ng/offer'));
  assert.ok(payload.text.includes('Claim Offer: https://departmentofworkforceservices.com.ng/offer'));
  assert.ok(
    payload.text.includes('Unsubscribe: https://departmentofworkforceservices.com.ng/unsubscribe?token=tok123')
  );
});

test('validateSendingSubdomainEmail rejects bare root domain and enforces mail. subdomain', () => {
  assert.equal(
    validateSendingSubdomainEmail('news@mail.departmentofworkforceservices.com.ng').ok,
    true
  );
  assert.equal(
    validateSendingSubdomainEmail('news@departmentofworkforceservices.com.ng').ok,
    false
  );
  assert.equal(
    validateSendingSubdomainEmail('hello@departmentofworkforceservices.com.ng').ok,
    false
  );
  assert.equal(validateSendingSubdomainEmail('not-an-email').ok, false);
});

test('buildSubscribersCsv exports newsletter subscriber records with extended compliance columns', () => {
  const list: NewsletterSubscriberRecord[] = [
    {
      id: 'sub_1',
      email: 'alice@example.com',
      name: 'Alice',
      status: 'subscribed',
      consentSource: 'Website Signup',
      source: 'Website Signup',
      tags: ['claimants', 'spring-2026'],
      subscribedAt: '2026-12-14T10:00:00Z',
      unsubscribedAt: '',
      unsubscribeReason: '',
      lastSentAt: '2026-12-15T09:00:00Z',
      sendCount: 2,
      unsubscribeToken: 'tok_1',
      createdAt: '2026-12-14T10:00:00Z',
      updatedAt: '2026-12-15T09:00:00Z',
    },
  ];
  const csv = buildSubscribersCsv(list);
  assert.ok(csv.includes('Source'));
  assert.ok(csv.includes('Tags'));
  assert.ok(csv.includes('Send Count'));
  assert.ok(csv.includes('alice@example.com'));
  assert.ok(csv.includes('claimants; spring-2026'));
  assert.equal(csv.split('\r\n').length, 2);
});

test('sanitizePortalConfig validates hex colors, trims strings, and defaults to clean client-ready flags', () => {
  assert.equal(DEFAULT_PORTAL_CONFIG.showDemoCodeHint, false);
  assert.equal(DEFAULT_PORTAL_CONFIG.showAdminLinkInMenu, false);

  const sanitized = sanitizePortalConfig({
    brandName: '  Acme  ',
    primaryColor: 'not-a-hex',
    orgName: 'Acme Corp',
    showDemoCodeHint: true,
  });
  assert.equal(sanitized.brandName, 'Acme');
  assert.equal(sanitized.primaryColor, '#0066CC');
  assert.equal(sanitized.orgName, 'Acme Corp');
  assert.equal(sanitized.showDemoCodeHint, true);
  assert.equal(sanitized.showAdminLinkInMenu, false);

  const validColor = sanitizePortalConfig({ primaryColor: '#047857' });
  assert.equal(validColor.primaryColor, '#047857');
});

test('validateEmailDomainName handles emails, multi-label ccSLDs like .com.ng, subdomains, and rejects invalid hosts', () => {
  const sub = validateEmailDomainName('updates@mail.departmentofworkforceservices.com.ng');
  assert.equal(sub.ok, true);
  assert.equal(sub.domain, 'mail.departmentofworkforceservices.com.ng');
  assert.equal(sub.rootDomain, 'departmentofworkforceservices.com.ng');
  assert.equal(sub.isSubdomain, true);

  const root = validateEmailDomainName('departmentofworkforceservices.com.ng');
  assert.equal(root.ok, true);
  assert.equal(root.rootDomain, 'departmentofworkforceservices.com.ng');
  assert.equal(root.isSubdomain, false);

  assert.equal(validateEmailDomainName('127.0.0.1').ok, false);
  assert.equal(validateEmailDomainName('localhost').ok, false);
  assert.equal(validateEmailDomainName('bad domain!').ok, false);
});

test('parseTestSeedEmails parses up to 5 deduplicated seed inbox addresses', () => {
  const parsed = parseTestSeedEmails(
    'one@gmail.com, TWO@outlook.com; one@gmail.com\nthree@departmentofworkforceservices.com.ng, bad-email'
  );
  assert.deepEqual(parsed.valid, [
    'one@gmail.com',
    'two@outlook.com',
    'three@departmentofworkforceservices.com.ng',
  ]);
  assert.deepEqual(parsed.invalid, ['bad-email']);
});

test('evaluateDeliverabilityRecords scores passing subdomain, flags duplicate SPF, and checks DMARC/content', () => {
  const readyReport = evaluateDeliverabilityRecords({
    domain: 'mail.departmentofworkforceservices.com.ng',
    rootDomain: 'departmentofworkforceservices.com.ng',
    isSubdomain: true,
    fromEmail: 'updates@mail.departmentofworkforceservices.com.ng',
    subject: 'Claimant portal status update',
    bodyText: 'Review your pending verification documents inside the portal.',
    physicalAddress: '100 Main St, Salt Lake City, UT 84101',
    dns: {
      domainTxt: [],
      sendSubdomainTxt: ['v=spf1 include:amazonses.com ~all'],
      sendSubdomainMx: ['10 feedback-smtp.us-east-1.amazonses.com'],
      domainMx: [],
      dmarcDomainTxt: ['v=DMARC1; p=quarantine; pct=100;'],
      dmarcRootTxt: [],
      dkimTxt: ['p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCvalidKey123456'],
    },
    resendDomain: {
      configured: true,
      found: true,
      status: 'verified',
      region: 'us-east-1',
    },
  });

  assert.equal(readyReport.score, 100);
  assert.equal(readyReport.verdict, 'ready');
  assert.ok(readyReport.checks.every((c) => c.status === 'pass'));

  const brokenSpfReport = evaluateDeliverabilityRecords({
    domain: 'departmentofworkforceservices.com.ng',
    rootDomain: 'departmentofworkforceservices.com.ng',
    isSubdomain: false,
    fromEmail: 'alerts@gmail.com',
    subject: 'ACT NOW WINNER!!!',
    bodyText: 'Click here: https://bit.ly/demo',
    physicalAddress: '',
    dns: {
      domainTxt: ['v=spf1 include:_spf.hostinger.com ~all', 'v=spf1 include:amazonses.com ~all'],
      sendSubdomainTxt: [],
      sendSubdomainMx: [],
      domainMx: ['10 mx1.hostinger.com'],
      dmarcDomainTxt: [],
      dmarcRootTxt: [],
      dkimTxt: [],
    },
    resendDomain: { configured: true, found: true, status: 'pending' },
  });

  assert.equal(brokenSpfReport.verdict, 'action_required');
  assert.equal(brokenSpfReport.checks.find((c) => c.id === 'spf')?.status, 'fail');
  assert.equal(brokenSpfReport.checks.find((c) => c.id === 'dmarc')?.status, 'fail');
  assert.equal(brokenSpfReport.checks.find((c) => c.id === 'dkim')?.status, 'fail');
  assert.equal(brokenSpfReport.checks.find((c) => c.id === 'isolation')?.status, 'fail');
  assert.equal(brokenSpfReport.checks.find((c) => c.id === 'content')?.status, 'warn');
});

test('signUnsubscribeToken and verifyUnsubscribeToken support roundtrip and reject tampering', async () => {
  const secret = 'test-hmac-secret-32-chars-minimum';
  const token = await signUnsubscribeToken('sub_abc123', 'Claimant@Example.com', secret);
  assert.ok(!token.includes('Claimant@Example.com'));
  assert.ok(!token.includes('sub_abc123'));

  const ok = await verifyUnsubscribeToken(token, secret);
  assert.equal(ok.valid, true);
  assert.equal(ok.subscriberId, 'sub_abc123');
  assert.equal(ok.email, 'claimant@example.com');

  const tampered = `${token.slice(0, -4)}XXXX`;
  const badSig = await verifyUnsubscribeToken(tampered, secret);
  assert.equal(badSig.valid, false);

  const wrongSecret = await verifyUnsubscribeToken(token, 'other-secret');
  assert.equal(wrongSecret.valid, false);

  const keyA = await importUnsubscribeSigningKey(secret);
  const keyB = await importUnsubscribeSigningKey(secret);
  assert.equal(keyA, keyB);
  const tokenWithPreKey = await signUnsubscribeToken('sub_fast99', 'fast@example.com', secret, keyA);
  const verifiedFast = await verifyUnsubscribeToken(tokenWithPreKey, secret);
  assert.equal(verifiedFast.valid, true);
  assert.equal(verifiedFast.subscriberId, 'sub_fast99');
  assert.equal(verifiedFast.email, 'fast@example.com');
});

test('verifyResendWebhookSignature validates Svix HMAC-SHA256 signatures and rejects replay/invalid signatures', async () => {
  const rawSecret = Buffer.from('super-secret-resend-webhook-key').toString('base64');
  const webhookSecret = `whsec_${rawSecret}`;
  const svixId = 'msg_test123';
  const nowSec = 1765800000;
  const svixTimestamp = String(nowSec);
  const rawBody = JSON.stringify({
    type: 'email.bounced',
    data: { email_id: 're_123', to: ['bounce@example.com'] },
  });

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    Buffer.from(rawSecret, 'base64'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    new TextEncoder().encode(`${svixId}.${svixTimestamp}.${rawBody}`)
  );
  const validHeader = `v1,${Buffer.from(sigBuf).toString('base64')}`;

  const validRes = await verifyResendWebhookSignature(
    { svixId, svixTimestamp, svixSignature: validHeader },
    rawBody,
    webhookSecret,
    nowSec * 1000
  );
  assert.equal(validRes.valid, true);

  const invalidRes = await verifyResendWebhookSignature(
    { svixId, svixTimestamp, svixSignature: 'v1,aW52YWxpZA==' },
    rawBody,
    webhookSecret,
    nowSec * 1000
  );
  assert.equal(invalidRes.valid, false);

  const expiredRes = await verifyResendWebhookSignature(
    { svixId, svixTimestamp: String(nowSec - 600), svixSignature: validHeader },
    rawBody,
    webhookSecret,
    nowSec * 1000
  );
  assert.equal(expiredRes.valid, false);
});

test('parseDelimitedMatrix and detectColumnMapping handle BOM, CRLF, embedded commas, and TSV', () => {
  const csvWithBom = '\uFEFF"Email Address","Full Name","Tags"\r\n"jane@example.com","Doe, Jane","claims,vip"\r\n"john@example.com","John Smith","general"';
  const parsedCsv = parseDelimitedMatrix(csvWithBom);
  assert.equal(parsedCsv.delimiter, ',');
  assert.equal(parsedCsv.rows.length, 3);
  assert.equal(parsedCsv.rows[1][1], 'Doe, Jane');

  const mapping = detectColumnMapping(parsedCsv.rows);
  assert.equal(mapping.hasHeader, true);
  assert.equal(mapping.emailCol, 0);
  assert.equal(mapping.nameCol, 1);
  assert.equal(mapping.tagsCol, 2);

  const tsvText = 'First Name\tE-mail\tLabels\nAlice\talice@example.com\twaitlist';
  const parsedTsv = parseDelimitedMatrix(tsvText);
  assert.equal(parsedTsv.delimiter, '\t');
  const tsvMap = detectColumnMapping(parsedTsv.rows);
  assert.equal(tsvMap.emailCol, 1);
  assert.equal(tsvMap.nameCol, 0);
  assert.equal(tsvMap.tagsCol, 2);
});

test('normalizePastedListToMatrix and buildSubscriberImportPlan dedupe, validate, preserve suppressed statuses, and export rejected CSV', () => {
  const pasted = [
    'Ada Lovelace <ada@example.com>',
    'bob@example.com; optedout@example.com, bounced@example.com',
    'ADA@example.com bad-email@',
  ].join('\n');

  const normalized = normalizePastedListToMatrix(pasted);
  const existing = new Map<string, SubscriberStatus>([
    ['optedout@example.com', 'unsubscribed'],
    ['bounced@example.com', 'bounced'],
    ['bob@example.com', 'subscribed'],
  ]);

  const plan = buildSubscriberImportPlan({
    rows: normalized.rows,
    mapping: normalized.mapping,
    batchTags: ['May Campaign'],
    existingStatusByEmail: existing,
  });

  assert.equal(plan.counts.ready, 1);
  assert.equal(plan.validEntries[0].email, 'ada@example.com');
  assert.equal(plan.validEntries[0].name, 'Ada Lovelace');
  assert.deepEqual(plan.validEntries[0].tags, ['may-campaign']);
  assert.equal(plan.counts.duplicateInBatch, 1);
  assert.equal(plan.counts.alreadySubscribed, 1);
  assert.equal(plan.counts.suppressed, 2);
  assert.equal(plan.counts.invalid, 1);

  const rejectedCsv = buildRejectedImportCsv(plan.rejectedRows);
  assert.ok(rejectedCsv.includes('bad-email@'));
  assert.ok(rejectedCsv.includes('Invalid email address syntax'));
});

test('parseXlsxBufferToRows extracts sharedStrings and inlineStr rows from OpenXML .xlsx archives', () => {
  const zipped = zipSync({
    'xl/sharedStrings.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><sst><si><t>Email</t></si><si><t>Name</t></si><si><t>jane@example.com</t></si><si><t>Jane Doe</t></si></sst>'
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>mark@example.com</t></is></c><c r="B3" t="inlineStr"><is><t>Mark Lee</t></is></c></row>' +
      '</sheetData></worksheet>'
    ),
  });
  const ab = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
  const rows = parseXlsxBufferToRows(ab as ArrayBuffer);
  assert.deepEqual(rows, [
    ['Email', 'Name'],
    ['jane@example.com', 'Jane Doe'],
    ['mark@example.com', 'Mark Lee'],
  ]);
});

test('evaluateDeliverabilityRecords reports passing Sending Access Active status for restricted_api_key', () => {
  const report = evaluateDeliverabilityRecords({
    domain: 'mail.departmentofworkforceservices.com.ng',
    rootDomain: 'departmentofworkforceservices.com.ng',
    isSubdomain: true,
    fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
    subject: 'Workforce Services Notice',
    bodyText: 'Check your claimant dashboard for status updates.',
    physicalAddress: '100 Main St, Salt Lake City, UT 84101',
    dns: {
      domainTxt: [],
      sendSubdomainTxt: ['v=spf1 include:amazonses.com ~all'],
      sendSubdomainMx: ['10 feedback-smtp.us-east-1.amazonses.com'],
      domainMx: [],
      dmarcDomainTxt: ['v=DMARC1; p=quarantine; pct=100;'],
      dmarcRootTxt: [],
      dkimTxt: ['p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCvalidKey123456'],
    },
    resendDomain: {
      configured: true,
      found: false,
      error: 'restricted_api_key',
    },
  });

  const isolationCheck = report.checks.find((c) => c.id === 'isolation');
  assert.equal(report.resendDomainStatus, 'verified');
  assert.equal(isolationCheck?.status, 'pass');
  assert.ok(isolationCheck?.summary.includes('Sending-only access'));
});

test('validateAdminCodeFormat and PBKDF2 hash/verify protect admin secret codes cleanly', async () => {
  assert.equal(validateAdminCodeFormat('12345').ok, false);
  assert.equal(validateAdminCodeFormat('secret99').ok, true);

  const hash = await hashAdminAccessCode('  MySecret99  ');
  assert.ok(hash.startsWith('pbkdf2_sha256$50000$'));
  assert.equal(await verifyAdminAccessCodeHash('MySecret99', hash), true);
  assert.equal(await verifyAdminAccessCodeHash('WrongCode99', hash), false);

  // Verify 6-digit password reset OTP generation and salted constant-time hash verification
  const resetCode = generateAdminResetCode();
  assert.match(resetCode, /^\d{6}$/);
  const resetHash = await hashAdminResetCode(resetCode);
  assert.ok(resetHash.startsWith('reset_sha256$'));
  assert.equal(await verifyAdminResetCodeHash(resetCode, resetHash), true);
  assert.equal(
    await verifyAdminResetCodeHash(resetCode === '000000' ? '111111' : '000000', resetHash),
    false
  );

  assert.equal(await verifyEnvAdminAccessCode('OpsSecret!1', 'OpsSecret!1'), true);
  assert.equal(await verifyEnvAdminAccessCode('OpsSecret!2', 'OpsSecret!1'), false);
  assert.equal(extractBearerToken('Bearer tok_abc.123'), 'tok_abc.123');
  assert.equal(extractBearerToken('Basic abc'), '');
});

test('signAdminSessionToken and verifyAdminSessionToken enforce signatures, versions, and expiry', async () => {
  const secret = 'admin-session-signing-secret-32-chars';
  const { token } = await signAdminSessionToken(secret, 3, 3600);

  const valid = await verifyAdminSessionToken(token, secret, 3);
  assert.equal(valid.valid, true);

  const wrongVersion = await verifyAdminSessionToken(token, secret, 4);
  assert.equal(wrongVersion.valid, false);

  const tampered = `${token.slice(0, -3)}XYZ`;
  const badSig = await verifyAdminSessionToken(tampered, secret, 3);
  assert.equal(badSig.valid, false);

  const expired = await verifyAdminSessionToken(token, secret, 3, Date.now() + 7200 * 1000);
  assert.equal(expired.valid, false);
});

test('inspectEmailSpamRisk passes clean benefit notice preset and flags spam triggers/shorteners', () => {
  const clean = inspectEmailSpamRisk({
    ...CLAIM_NOTIFICATION_PRESET,
    physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
    fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
    replyTo: 'hello@departmentofworkforceservices.com.ng',
  });
  assert.equal(clean.status, 'pass');
  assert.equal(clean.score, 100);
  assert.equal(clean.warnings.length, 0);

  const risky = inspectEmailSpamRisk({
    subject: 'CLAIM YOUR PRIZE NOW!!!',
    bodyText: 'Act now 100% free via https://bit.ly/claim-now',
    ctaLabel: 'Open',
    ctaUrl: 'https://bit.ly/claim-now',
    physicalAddress: '',
    fromEmail: 'alerts@gmail.com',
  });
  assert.equal(risky.status, 'fail');
  assert.ok(risky.warnings.some((w) => w.code === 'from_domain'));
  assert.ok(risky.warnings.some((w) => w.code === 'url_shortener'));
  assert.ok(risky.warnings.some((w) => w.code === 'spam_phrases'));
  assert.ok(risky.warnings.some((w) => w.code === 'all_caps_subject'));
});

test('computeDripScheduleSummary calculates waves, duration, and completion time accurately', () => {
  const baseMs = Date.UTC(2026, 0, 1, 12, 0, 0);
  const summary = computeDripScheduleSummary(10000, 100, 60, 15, baseMs);
  assert.equal(summary.waveCount, 100);
  assert.equal(summary.effectiveWaveSize, 100);
  assert.equal(summary.totalDurationMinutes, 15 + 99 * 60);
  assert.equal(summary.dailyRateEstimate, 2400);
  assert.equal(
    summary.estimatedCompletionIso,
    new Date(baseMs + (15 + 99 * 60) * 60_000).toISOString()
  );

  const empty = computeDripScheduleSummary(0, 50, 60, 0, baseMs);
  assert.equal(empty.waveCount, 0);
  assert.equal(empty.totalDurationMinutes, 0);
});

test('createBlankBioData preserves real signed-in email/phone without fabricated names', () => {
  const fromEmail = createBlankBioData('claimant@gmail.com');
  assert.equal(fromEmail.firstName, '');
  assert.equal(fromEmail.lastName, '');
  assert.equal(fromEmail.email, 'claimant@gmail.com');
  assert.equal(fromEmail.phone, '');

  const fromUsername = createBlankBioData('john_claimant');
  assert.equal(fromUsername.firstName, '');
  assert.equal(fromUsername.lastName, '');
  assert.equal(fromUsername.email, '');
  assert.equal(fromUsername.phone, '');
});

test('buildResendEmailPayload substitutes template variables, escapes HTML in substituted values, and avoids duplicate greeting', () => {
  const payload = buildResendEmailPayload({
    fromName: 'Department of Workforce Services',
    fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
    replyTo: 'hello@departmentofworkforceservices.com.ng',
    toEmail: 'jordan@example.com',
    recipientName: 'Jordan <script>alert(1)</script> Rivera',
    subject: 'Hello {{first_name}} — {{wave}} Update',
    previewText: 'Sent to {{email}} on {{date}}',
    bodyText: 'Hi {{first_name}},\n\nWelcome to {{organization}} cohort {{wave}}.',
    physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
    unsubscribeUrl: 'https://departmentofworkforceservices.com.ng/unsubscribe?token=abc',
    campaignType: 'newsletter',
    ctaLabel: 'Open Portal for {{first_name}}',
    ctaUrl: 'https://departmentofworkforceservices.com.ng',
    waveTag: 'wave-2',
    currentDateLabel: 'December 16, 2026',
  });

  assert.equal(payload.subject, 'Hello Jordan — wave-2 Update');
  assert.ok(!payload.html.includes('<script>'));
  assert.ok(payload.html.includes('Hi Jordan,'));
  assert.ok(payload.html.includes('Welcome to Department of Workforce Services cohort wave-2.'));
  assert.ok(!payload.html.includes('Hello Jordan &lt;script&gt;'));
  assert.ok(payload.text.includes('Hi Jordan,'));
  assert.ok(payload.text.includes('Open Portal for Jordan: https://departmentofworkforceservices.com.ng'));
});

test('inspectEmailTemplateVariables detects resolved values, fallbacks, and unknown tokens', () => {
  const entries = inspectEmailTemplateVariables(
    {
      subject: 'Notice for {{first_name}}',
      preheader: 'Cohort {{wave}}',
      body: 'Hello {{name}}, your email is {{email}}. Typo: {{bad_token}}',
      ctaLabel: 'Continue',
    },
    {
      recipientName: '',
      toEmail: 'member@example.com',
      organization: 'Department of Workforce Services',
      portalUrl: 'https://departmentofworkforceservices.com.ng',
      unsubscribeUrl: 'https://departmentofworkforceservices.com.ng/unsubscribe?token=x',
      waveTag: '',
    }
  );

  const unknownTokens = entries.filter((e) => !e.known).map((e) => e.key);
  assert.deepEqual(unknownTokens, ['bad_token']);
  const firstNameEntry = entries.find((e) => e.key === 'first_name');
  assert.ok(firstNameEntry);
  assert.equal(firstNameEntry.usedFallback, true);
  assert.equal(firstNameEntry.resolvedValue, 'Subscriber');
  assert.deepEqual(firstNameEntry.locations, ['subject']);

  const emailEntry = entries.find((e) => e.key === 'email');
  assert.ok(emailEntry);
  assert.equal(emailEntry.usedFallback, false);
  assert.equal(emailEntry.resolvedValue, 'member@example.com');
});

test('computeWavePartitionPlan partitions subscribers with progressive_warmup and fixed_size strategies', () => {
  const progressive = computeWavePartitionPlan(400, 'progressive_warmup');
  assert.equal(progressive.length, 4);
  assert.deepEqual(
    progressive.map((w) => [w.waveKey, w.assignedCount]),
    [
      ['wave-1', 50],
      ['wave-2', 100],
      ['wave-3', 200],
      ['wave-4', 50],
    ]
  );

  const fixed = computeWavePartitionPlan(120, 'fixed_size', 50);
  assert.equal(fixed.length, 3);
  assert.deepEqual(
    fixed.map((w) => [w.waveKey, w.assignedCount]),
    [
      ['wave-1', 50],
      ['wave-2', 50],
      ['wave-3', 20],
    ]
  );

  assert.equal(normalizeWaveKey('Wave 03 — Priority!'), 'wave-03-priority');
  assert.ok(
    BATCH_AUTOMATION_PRESETS.some(
      (p) => p.id === 'balanced' && p.waveSize === 50 && p.intervalMinutes === 45
    )
  );
});

test('buildSendLogsCsv exports delivery logs including Wave Tag column', () => {
  const csv = buildSendLogsCsv([
    {
      id: 'slog_1',
      campaignId: 'cmp_1',
      subscriberId: 'sub_1',
      recipientEmail: 'alice@example.com',
      resendMessageId: 're_123',
      status: 'delivered',
      waveTag: 'wave-1',
      sentAt: '2026-12-16T10:00:00Z',
    },
  ]);
  assert.ok(csv.includes('Wave Tag'));
  assert.ok(csv.includes('wave-1'));
  assert.ok(csv.includes('alice@example.com'));
  assert.equal(csv.split('\r\n').length, 2);
});

test('computeWavePartitionPlan cleanly partitions 10,000 emails across progressive warm-up and fixed waves', () => {
  const progressive10k = computeWavePartitionPlan(10000, 'progressive_warmup');
  assert.equal(progressive10k.length, 23);
  assert.equal(
    progressive10k.reduce((sum, w) => sum + w.assignedCount, 0),
    10000
  );
  assert.equal(progressive10k[0].assignedCount, 50);
  assert.equal(progressive10k[1].assignedCount, 100);
  assert.equal(progressive10k[2].assignedCount, 200);
  assert.equal(progressive10k[3].assignedCount, 400);
  assert.equal(progressive10k[4].assignedCount, 500);
  assert.equal(progressive10k[22].assignedCount, 250);

  const fixed500 = computeWavePartitionPlan(10000, 'fixed_size', 500);
  assert.equal(fixed500.length, 20);
  assert.equal(
    fixed500.reduce((sum, w) => sum + w.assignedCount, 0),
    10000
  );
  assert.equal(fixed500[0].assignedCount, 500);
  assert.equal(fixed500[19].assignedCount, 500);
});

test('formatCountdownMs formats live batch countdown strings accurately', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);
  assert.equal(formatCountdownMs(new Date(now - 5_000).toISOString(), now), 'Dispatching now...');
  assert.equal(formatCountdownMs(new Date(now + 42_000).toISOString(), now), '42s');
  assert.equal(formatCountdownMs(new Date(now + (14 * 60 + 5) * 1000).toISOString(), now), '14m 5s');
  assert.equal(
    formatCountdownMs(new Date(now + (2 * 3600 + 3 * 60 + 9) * 1000).toISOString(), now),
    '2h 3m 9s'
  );
});

test('checkEmailSyntax catches malformed syntax and explains specific issues', () => {
  assert.equal(checkEmailSyntax('valid.user+tag@departmentofworkforceservices.com.ng').valid, true);
  assert.equal(checkEmailSyntax('missing-at-symbol.com').valid, false);
  assert.equal(checkEmailSyntax('double..dot@gmail.com').valid, false);
  assert.equal(checkEmailSyntax('.leadingdot@gmail.com').valid, false);
  assert.equal(checkEmailSyntax('user@no-tld').valid, false);
  assert.equal(checkEmailSyntax('user@bad-domain.123').valid, false);
  assert.equal(checkEmailSyntax('user name@gmail.com').valid, false);
  assert.equal(checkEmailSyntax('user@-badlabel.com').valid, false);
  assert.equal(checkEmailSyntax('user@something.invalid').valid, false);
});

test('isDisposableDomain detects known disposable providers and subdomains', () => {
  assert.equal(isDisposableDomain('burner@mailinator.com').isDisposable, true);
  assert.equal(isDisposableDomain('temp@sub.mailinator.com').isDisposable, true);
  assert.equal(isDisposableDomain('guerrillamail.com').isDisposable, true);
  assert.equal(isDisposableDomain('yopmail.com').isDisposable, true);
  assert.equal(isDisposableDomain('10minutemail.com').isDisposable, true);
  assert.equal(isDisposableDomain('person@gmail.com').isDisposable, false);
  assert.equal(isDisposableDomain('person@departmentofworkforceservices.com.ng').isDisposable, false);
});

test('parseBlacklistInput normalizes emails, @domains, bare domains, and rejects invalid tokens', () => {
  const parsed = parseBlacklistInput(
    'SPAM@BadCorp.org, @Blocked-Domain.com\nbounce-zone.net\nspam@badcorp.org\nnot_valid'
  );
  assert.deepEqual(parsed.valid, [
    { pattern: 'spam@badcorp.org', matchType: 'email' },
    { pattern: 'blocked-domain.com', matchType: 'domain' },
    { pattern: 'bounce-zone.net', matchType: 'domain' },
  ]);
  assert.equal(parsed.invalid.length, 1);
  assert.equal(parsed.invalid[0].raw, 'not_valid');
});

test('evaluateRecipientsPreDispatch flags invalid syntax, disposable domains, blacklisted emails/domains, missing MX, and typos', () => {
  const blacklist: EmailBlacklistEntry[] = [
    {
      id: 'blk_1',
      pattern: 'blocked.user@gmail.com',
      matchType: 'email',
      reason: 'Known complaint source',
      source: 'Admin Blacklist',
      createdAt: '2026-12-16T00:00:00Z',
    },
    {
      id: 'blk_2',
      pattern: 'spamtrap.org',
      matchType: 'domain',
      reason: 'Trap domain',
      source: 'Admin Blacklist',
      createdAt: '2026-12-16T00:00:00Z',
    },
  ];

  const mxMap = new Map([
    ['no-mx-company.xyz', { domain: 'no-mx-company.xyz', hasMx: false }],
    ['real-company.org', { domain: 'real-company.org', hasMx: true, records: ['10 mx.real-company.org'] }],
  ]);

  const report = evaluateRecipientsPreDispatch({
    recipients: [
      { id: 's1', email: 'clean@real-company.org', name: 'Clean User', tags: ['wave-1'] },
      { id: 's2', email: 'bad..syntax@gmail.com', name: 'Bad Syntax', tags: ['wave-1'] },
      { id: 's3', email: 'burner@yopmail.com', name: 'Temp User', tags: ['wave-1'] },
      { id: 's4', email: 'blocked.user@gmail.com', name: 'Blacklisted Email', tags: ['wave-1'] },
      { id: 's5', email: 'anyone@sub.spamtrap.org', name: 'Blacklisted Domain', tags: ['wave-1'] },
      { id: 's6', email: 'ghost@no-mx-company.xyz', name: 'No MX', tags: ['wave-1'] },
      { id: 's7', email: 'alex@gmial.com', name: 'Typo Warning', tags: ['wave-1'] },
    ],
    blacklist,
    audienceTag: 'wave-1',
    mxResults: mxMap,
    mxChecked: true,
  });

  assert.equal(report.totalScanned, 7);
  assert.equal(report.blockedCount, 5);
  assert.equal(report.warningCount, 1);
  assert.equal(report.cleanCount, 2); // s1 (clean) + s7 (warn-only typo)
  assert.equal(report.counts.invalidSyntax, 1);
  assert.equal(report.counts.disposableDomain, 1);
  assert.equal(report.counts.blacklisted, 2);
  assert.equal(report.counts.noMxRecord, 1);
  assert.equal(report.counts.domainTypo, 1);
  assert.deepEqual(report.blockedRecipientIds, ['s2', 's3', 's4', 's5', 's6']);

  const typoItem = report.flaggedItems.find((i) => i.subscriberId === 's7');
  assert.equal(typoItem?.severity, 'warn');
  assert.equal(typoItem?.suggestedFix, 'alex@gmail.com');

  const csv = buildFlaggedRecipientsCsv(report.flaggedItems);
  assert.ok(csv.includes('bad..syntax@gmail.com'));
  assert.ok(csv.includes('burner@yopmail.com'));
  assert.ok(csv.includes('alex@gmail.com'));
  assert.equal(csv.split('\r\n').length, 7);
});

test('Email & Password auth validation and signed session token user claims work end-to-end', async () => {
  assert.equal(normalizeAdminEmail('  Admin@Example.COM '), 'admin@example.com');
  assert.equal(validateAdminEmailFormat('owner@workforce.org').ok, true);
  assert.equal(validateAdminEmailFormat('not-an-email').ok, false);
  assert.equal(validateAdminPasswordFormat('short').ok, false);
  assert.equal(validateAdminPasswordFormat('StrongPass2026!').ok, true);

  const hash = await hashAdminAccessCode('StrongPass2026!');
  assert.equal(await verifyAdminAccessCodeHash('StrongPass2026!', hash), true);
  assert.equal(await verifyAdminAccessCodeHash('WrongPass2026!', hash), false);

  const secret = 'test-signing-secret-2026';
  const signed = await signAdminSessionToken(secret, 2, undefined, {
    id: 'usr_123',
    email: 'owner@workforce.org',
    fullName: 'Workspace Owner',
    role: 'owner',
  });
  const verified = await verifyAdminSessionToken(signed.token, secret, 2);
  assert.equal(verified.valid, true);
  assert.equal(verified.user?.id, 'usr_123');
  assert.equal(verified.user?.email, 'owner@workforce.org');
  assert.equal(verified.user?.role, 'owner');

  const revoked = await verifyAdminSessionToken(signed.token, secret, 3);
  assert.equal(revoked.valid, false);
});

test('Live notification adapters categorize site traffic, verification codes, and approval events cleanly', () => {
  const traffic = visitorAlertToLiveEvent({
    id: 'al_1',
    eventType: 'page_visit',
    contact: '',
    method: 'portal',
    codeEntered: '',
    detail: 'Opened claimant sign-in portal',
    ipAddress: '203.0.113.10',
    userAgent: 'Mozilla/5.0',
    emailAlertSent: false,
    emailAlertTarget: '',
    createdAt: '2026-12-16T18:00:00Z',
  });
  assert.equal(traffic.category, 'traffic');
  assert.equal(traffic.targetTab, 'alerts');

  const codeEv = verificationLogToLiveEvent({
    id: 'vl_1',
    sessionId: 'sess_1',
    contact: 'claimant@example.com',
    method: 'email',
    sourceType: 'phone_code',
    codeEntered: '734910',
    expectedCode: '734910',
    ipAddress: '203.0.113.10',
    userAgent: 'Mozilla/5.0',
    externalSyncStatus: 'local_only',
    createdAt: '2026-12-16T18:01:00Z',
  });
  assert.equal(codeEv.category, 'verification');
  assert.equal(codeEv.codeEntered, '734910');
  assert.equal(codeEv.targetTab, 'codes');

  const approvalEv = approvalSessionToLiveEvent({
    id: 'sess_1',
    contact: 'claimant@example.com',
    method: 'email',
    rememberMe: false,
    passwordEntered: 'secret',
    expectedCode: '734910',
    verificationCode: '734910',
    lastPin: '734910',
    status: 'awaiting_approval',
    bioData: null,
    adminNote: '',
    externalSyncStatus: 'local_only',
    externalSyncedAt: '',
    ipAddress: '203.0.113.10',
    userAgent: 'Mozilla/5.0',
    createdAt: '2026-12-16T18:00:00Z',
    updatedAt: '2026-12-16T18:01:10Z',
  });
  assert.equal(approvalEv.category, 'approval');
  assert.equal(approvalEv.targetTab, 'submissions');
});

test('EMAIL_COMPOSER_TEMPLATES includes verification and alert layouts that all pass spam inspection', () => {
  const categories = new Set(EMAIL_COMPOSER_TEMPLATES.map((t) => t.category));
  assert.equal(categories.has('verification'), true);
  assert.equal(categories.has('alert'), true);
  assert.ok(EMAIL_COMPOSER_TEMPLATES.length >= 4);

  for (const tpl of EMAIL_COMPOSER_TEMPLATES) {
    const spamReport = inspectEmailSpamRisk({
      subject: tpl.subject,
      previewText: tpl.previewText,
      bodyText: tpl.bodyText,
      ctaLabel: tpl.ctaLabel,
      ctaUrl: tpl.ctaUrl,
      physicalAddress: 'Department of Workforce Services, Claimant Communications Office, P.O. Box 1400',
    });
    assert.equal(
      spamReport.status,
      'pass',
      `Template "${tpl.id}" should pass spam risk inspection (warnings: ${spamReport.warnings.map((w) => w.message).join('; ')})`
    );
  }
});

test('HttpOnly admin session cookie parsing, clearing, and same-origin mutation guard work securely', () => {
  const httpsCookie = buildAdminSessionCookie('tok_abc.sig_123', { secure: true, maxAgeSeconds: 3600 });
  assert.ok(httpsCookie.includes('utah_admin_session=tok_abc.sig_123'));
  assert.ok(httpsCookie.includes('HttpOnly'));
  assert.ok(httpsCookie.includes('Secure'));
  assert.ok(httpsCookie.includes('SameSite=None'));
  assert.ok(httpsCookie.includes('Partitioned'));

  const cleared = buildClearAdminSessionCookie({ secure: true });
  assert.ok(cleared.includes('Max-Age=0'));

  assert.equal(
    extractSessionCookieToken('theme=dark; utah_admin_session=tok_abc.sig_123; foo=bar'),
    'tok_abc.sig_123'
  );
  assert.equal(extractSessionCookieToken('theme=dark'), '');

  assert.equal(
    isSameOriginMutationAllowed('GET', { origin: 'https://evil.example', host: 'portal.example' }),
    true
  );
  assert.equal(
    isSameOriginMutationAllowed('POST', { origin: 'https://evil.example', host: 'portal.example' }),
    false
  );
  assert.equal(
    isSameOriginMutationAllowed('POST', { origin: 'https://portal.example', host: 'portal.example' }),
    true
  );
  assert.equal(
    isSameOriginMutationAllowed('POST', { requestedWith: 'XMLHttpRequest', host: 'portal.example' }),
    true
  );
});

test('parseRetryAfterMs parses numeric seconds, x-ratelimit-reset, and HTTP dates within safe bounds', () => {
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '1' }), 600), 1000);
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '0' }), 600, 250, 4000), 250);
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '30' }), 600, 250, 4000), 4000);
  assert.equal(parseRetryAfterMs(new Headers({ 'x-ratelimit-reset': '2' }), 600), 2000);
  assert.equal(parseRetryAfterMs(new Headers(), 750), 750);
});

test('isQuotaErrorText and isTransientRateLimitOrUpstreamStatus separate per-second 429s from daily quotas', () => {
  assert.equal(
    isQuotaErrorText(429, '{"name":"rate_limit_exceeded","message":"Too many requests. You can only make 2 requests per second."}'),
    false
  );
  assert.equal(
    isTransientRateLimitOrUpstreamStatus(429, '{"name":"rate_limit_exceeded","message":"Too many requests."}'),
    true
  );
  assert.equal(
    isQuotaErrorText(429, '{"name":"daily_quota_exceeded","message":"You have reached your daily email sending quota."}'),
    true
  );
  assert.equal(
    isTransientRateLimitOrUpstreamStatus(429, '{"name":"daily_quota_exceeded","message":"Daily quota"}'),
    false
  );
  assert.equal(isTransientRateLimitOrUpstreamStatus(503, 'Service temporarily unavailable'), true);
});

test('fetchWithRateLimitRetry retries transient 429 responses and fails fast on daily quota 429', async () => {
  let transientAttempts = 0;
  const okResult = await fetchWithRateLimitRetry(
    async () => {
      transientAttempts += 1;
      if (transientAttempts === 1) {
        return new Response(JSON.stringify({ name: 'rate_limit_exceeded', message: 'Slow down' }), {
          status: 429,
          headers: { 'retry-after': '0.3' },
        });
      }
      return new Response(JSON.stringify({ id: 'msg_123' }), { status: 200 });
    },
    { providerLabel: 'Resend', maxRetries: 2, baseDelayMs: 250 }
  );
  assert.equal(okResult.resp?.ok, true);
  assert.equal(okResult.attempts, 2);
  assert.equal(okResult.isDailyQuota, false);

  let quotaAttempts = 0;
  const quotaResult = await fetchWithRateLimitRetry(
    async () => {
      quotaAttempts += 1;
      return new Response(
        JSON.stringify({ name: 'daily_quota_exceeded', message: 'Daily limit reached' }),
        { status: 429 }
      );
    },
    { providerLabel: 'Resend', maxRetries: 2, baseDelayMs: 250 }
  );
  assert.equal(quotaAttempts, 1);
  assert.equal(quotaResult.isDailyQuota, true);
});

test('dispatchWithProviderOverflow exits immediately before CPU work when combined quota is zero', async () => {
  const env = {
    resendApiKey: 're_test_1',
    brevoApiKey: 'xkeysib_test_1',
    elasticemailApiKey: 'ee_key_1',
    mailersendApiKey: 'mlsn_test_1',
    mailtrapApiKey: 'mt_1',
    mailgunApiKey: 'mg_1',
  };
  const exhaustedQuota = buildMultiProviderQuotaStatus(
    {
      resend: 100,
      brevo: 300,
      elasticemail: 100,
      mailersend: 100,
      mailtrap: 150,
      mailgun: 100,
    },
    0,
    env
  );
  assert.equal(exhaustedQuota.dailyLimit, 850);
  const res = await dispatchWithProviderOverflow({
    env,
    quotaStatus: exhaustedQuota,
    preferredRoute: 'auto',
    unsubSecret: 'unit_test_secret_value_123',
    campaignId: 'cmp_test',
    recipients: [
      { id: 'sub_1', email: 'a@example.com', name: 'A' },
      { id: 'sub_2', email: 'b@example.com', name: 'B' },
    ],
    fromName: 'Utah Department of Workforce Services',
    fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
    replyTo: 'support@departmentofworkforceservices.com.ng',
    subject: 'Update',
    previewText: 'Preview',
    bodyText: 'Notice body',
    physicalAddress: '140 E 300 S, Salt Lake City, UT',
    campaignType: 'newsletter',
    ctaLabel: 'Open',
    ctaUrl: 'https://departmentofworkforceservices.com.ng',
    isTest: false,
    delayMs: 600,
  });
  assert.equal(res.sentCount, 0);
  assert.equal(res.failedCount, 2);
  assert.equal(res.dailyQuotaExceeded, true);
  assert.equal(res.logs.length, 0);
  assert.equal(res.providersUsed.length, 0);
});

test('addSentLogsToQuotaStatus updates remaining capacity across providers accurately', () => {
  const env = { resendApiKey: 're_1', brevoApiKey: 'br_1' };
  const initial = buildMultiProviderQuotaStatus({ resend: 95, brevo: 10 }, 2, env);
  assert.equal(initial.providers?.resend.remainingLast24h, 3);
  assert.equal(initial.providers?.brevo.remainingLast24h, 290);

  const updated = addSentLogsToQuotaStatus(initial, [
    { provider: 'resend', status: 'sent' },
    { provider: 'resend', status: 'sent' },
    { provider: 'resend', status: 'sent' },
    { provider: 'brevo', status: 'sent' },
    { provider: 'brevo', status: 'failed' },
  ]);
  assert.equal(updated.providers?.resend.remainingLast24h, 0);
  assert.equal(updated.providers?.brevo.remainingLast24h, 289);
});

test('evaluateDailyQuotaThreshold classifies healthy, 75% warning, 90% critical, 100% exhausted, and route-specific usage', () => {
  const env = {
    resendApiKey: 're_1',
    brevoApiKey: 'br_1',
    mailersendApiKey: 'mlsn_1',
  };

  // Healthy combined capacity (<75%) — 100 + 300 + 100 = 500
  const healthyQuota = buildMultiProviderQuotaStatus({ resend: 20, brevo: 100, mailersend: 0 }, 0, env);
  const healthy = evaluateDailyQuotaThreshold(healthyQuota, 'auto', 50);
  assert.equal(healthy.severity, 'healthy');
  assert.equal(healthy.dailyLimit, 500);
  assert.equal(healthy.usedLast24h, 120);
  assert.equal(healthy.remainingLast24h, 380);
  assert.equal(healthy.percentUsed, 24);
  assert.equal(healthy.exceedsPlannedDispatch, false);

  // Healthy percentage, but planned batch exceeds remaining capacity -> escalates to warning
  const overPlanned = evaluateDailyQuotaThreshold(healthyQuota, 'auto', 420);
  assert.equal(overPlanned.severity, 'warning');
  assert.equal(overPlanned.exceedsPlannedDispatch, true);

  // 75%+ warning threshold (380 / 500 = 76%)
  const warningQuota = buildMultiProviderQuotaStatus({ resend: 80, brevo: 250, mailersend: 45 }, 5, env);
  const warning = evaluateDailyQuotaThreshold(warningQuota, 'auto', 45);
  assert.equal(warning.severity, 'warning');
  assert.equal(warning.percentUsed, 76);
  assert.equal(warning.alertEmailsLast24h, 5);

  // 90%+ critical threshold + route-specific Resend check (92 / 100 = 92%, alerts included)
  const criticalResend = evaluateDailyQuotaThreshold(
    buildMultiProviderQuotaStatus({ resend: 88, brevo: 10 }, 4, env),
    'resend',
    5
  );
  assert.equal(criticalResend.severity, 'critical');
  assert.equal(criticalResend.percentUsed, 92);
  assert.equal(criticalResend.remainingLast24h, 8);
  assert.equal(criticalResend.alertEmailsLast24h, 4);

  // Brevo route stays healthy and excludes Resend alert count
  const brevoSingle = evaluateDailyQuotaThreshold(
    buildMultiProviderQuotaStatus({ resend: 95, brevo: 60 }, 5, env),
    'brevo',
    50
  );
  assert.equal(brevoSingle.severity, 'healthy');
  assert.equal(brevoSingle.dailyLimit, 300);
  assert.equal(brevoSingle.usedLast24h, 60);
  assert.equal(brevoSingle.alertEmailsLast24h, 0);

  // 100% exhausted threshold
  const exhausted = evaluateDailyQuotaThreshold(
    buildMultiProviderQuotaStatus({ resend: 95, brevo: 300, mailersend: 100 }, 5, env),
    'auto',
    10
  );
  assert.equal(exhausted.severity, 'exhausted');
  assert.equal(exhausted.percentUsed, 100);
  assert.equal(exhausted.remainingLast24h, 0);
  assert.equal(exhausted.exceedsPlannedDispatch, true);
});

test('parsePreferredEmailRoute normalizes balanced auto and explicit mailer routes safely', () => {
  assert.equal(parsePreferredEmailRoute('auto'), 'auto');
  assert.equal(parsePreferredEmailRoute('BREVO'), 'brevo');
  assert.equal(parsePreferredEmailRoute(' elasticemail '), 'elasticemail');
  assert.equal(parsePreferredEmailRoute('MAILERSEND'), 'mailersend');
  assert.equal(parsePreferredEmailRoute('SMTP2GO'), 'auto');
  assert.equal(parsePreferredEmailRoute('mailtrap'), 'mailtrap');
  assert.equal(parsePreferredEmailRoute('sendpulse'), 'auto');
  assert.equal(parsePreferredEmailRoute('mailgun'), 'mailgun');
  assert.equal(parsePreferredEmailRoute('resend'), 'resend');
  assert.equal(parsePreferredEmailRoute('mailjet'), 'auto');
  assert.equal(parsePreferredEmailRoute('unknown'), 'auto');
  assert.equal(parsePreferredEmailRoute(undefined), 'auto');
});

test('allocateProviderBatchCounts proportionally balances sends across active mailers by remaining quota', () => {
  const full50 = allocateProviderBatchCounts(50, {
    resend: 100,
    brevo: 300,
    mailersend: 100,
  });
  const map50 = Object.fromEntries(full50.map((item) => [item.provider, item.count]));
  assert.equal(map50.resend + map50.brevo + map50.mailersend, 50);
  // Proportionally distributed 10/30/10 instead of draining Resend alone
  assert.equal(map50.resend, 10);
  assert.equal(map50.brevo, 30);
  assert.equal(map50.mailersend, 10);

  // When Resend is exhausted, remainder redistributes cleanly across Brevo and MailerSend
  const noResend = allocateProviderBatchCounts(40, {
    resend: 0,
    brevo: 300,
    mailersend: 100,
  });
  const mapNoResend = Object.fromEntries(noResend.map((item) => [item.provider, item.count]));
  assert.equal(mapNoResend.resend ?? 0, 0);
  assert.equal(mapNoResend.brevo, 30);
  assert.equal(mapNoResend.mailersend, 10);

  // Total requested higher than combined remaining headroom caps accurately without over-allocating
  const capped = allocateProviderBatchCounts(100, {
    resend: 5,
    brevo: 20,
    mailersend: 10,
  });
  const mapCapped = Object.fromEntries(capped.map((item) => [item.provider, item.count]));
  assert.equal(mapCapped.resend, 5);
  assert.equal(mapCapped.brevo, 20);
  assert.equal(mapCapped.mailersend, 10);
});

test('parseBrevoWebhookEvents normalizes delivered, hard_bounce, spam, and unsubscribed payloads', () => {
  const events = parseBrevoWebhookEvents([
    { event: 'delivered', email: 'Alice@Example.com', 'message-id': '<br-123@brevo.com>' },
    { event: 'hard_bounce', email: 'bad@example.com', 'message-id': '<br-124@brevo.com>' },
    { event: 'spam', email: 'complainer@example.com', 'message-id': '<br-125@brevo.com>' },
    { event: 'unsubscribed', email: 'optout@example.com', 'message-id': '<br-126@brevo.com>' },
    { event: 'opened', email: 'reader@example.com', 'message-id': '<br-127@brevo.com>' },
  ]);

  assert.equal(events.length, 5);
  assert.equal(events[0].provider, 'brevo');
  assert.equal(events[0].normalizedType, 'email.delivered');
  assert.deepEqual(events[0].recipientEmails, ['alice@example.com']);
  assert.equal(events[0].messageId, '<br-123@brevo.com>');

  assert.equal(events[1].normalizedType, 'email.bounced');
  assert.equal(events[1].bounceType, 'permanent');
  assert.equal(events[2].normalizedType, 'email.complained');
  assert.equal(events[3].normalizedType, 'email.unsubscribed');
  assert.equal(events[4].normalizedType, 'ignored');
});

test('sanitizeProviderCredential and normalizeProviderCredentials strip quotes, whitespace, and newlines', () => {
  assert.equal(sanitizeProviderCredential('  "sp_id_123"\r\n '), 'sp_id_123');
  assert.equal(sanitizeProviderCredential("  'mlsn.456'  "), 'mlsn.456');
  assert.equal(sanitizeProviderCredential('`xkeysib-789`'), 'xkeysib-789');

  const creds = normalizeProviderCredentials({
    resendApiKey: ' "re_abc123" ',
    brevoApiKey: "'xkeysib-def456'\n",
    elasticemailApiKey: '  "ee_key_123"\r\n ',
    mailersendApiKey: ' Bearer mlsn.test ',
    mailtrapApiKey: ' Bearer mt_tok_123 ',
    mailgunApiKey: ' key-mg ',
    mailgunRegion: ' EU ',
  });
  assert.equal(creds.resendApiKey, 're_abc123');
  assert.equal(creds.brevoApiKey, 'xkeysib-def456');
  assert.equal(creds.elasticemailApiKey, 'ee_key_123');
  assert.equal(creds.mailersendApiKey, 'mlsn.test');
  assert.equal(creds.mailtrapApiKey, 'mt_tok_123');
  assert.equal(creds.mailgunApiKey, 'key-mg');
  assert.equal(creds.mailgunRegion, 'eu');
});

test('dispatchWithProviderOverflow automatically fails over Mailgun HTTP 401 recipients to Resend & Brevo with zero failed sends', async () => {
  const originalFetch = globalThis.fetch;
  let mailgunCalls = 0;
  let resendCalls = 0;
  let brevoCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const rawBody = typeof init?.body === 'string' ? init.body : '';

    if (url.includes('mailgun.net')) {
      mailgunCalls += 1;
      return new Response(
        JSON.stringify({ message: 'Forbidden' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('api.resend.com')) {
      resendCalls += 1;
      const payload = JSON.parse(rawBody);
      if (Array.isArray(payload)) {
        return new Response(
          JSON.stringify({
            data: payload.map((_, i) => ({ id: `re_msg_${resendCalls}_${i}` })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ id: `re_single_${resendCalls}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('api.brevo.com')) {
      brevoCalls += 1;
      const payload = JSON.parse(rawBody);
      const count = Array.isArray(payload.messageVersions) ? payload.messageVersions.length : 1;
      return new Response(
        JSON.stringify({
          messageIds: Array.from({ length: count }, (_, i) => `<br_${brevoCalls}_${i}@brevo>`),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const env = {
      resendApiKey: 're_test_key',
      brevoApiKey: 'xkeysib-test-key',
      mailgunApiKey: 'mg_bad_key',
    };
    const quotaStatus = buildMultiProviderQuotaStatus({}, 0, env);
    const recipients = Array.from({ length: 12 }, (_, idx) => ({
      id: `sub_${idx + 1}`,
      email: `user${idx + 1}@example.com`,
      name: `User ${idx + 1}`,
      waveTag: 'wave-1',
    }));

    const result = await dispatchWithProviderOverflow({
      env,
      quotaStatus,
      preferredRoute: 'auto',
      unsubSecret: 'test-unsub-secret-key',
      campaignId: 'cmp_failover_test',
      recipients,
      fromName: 'Department of Workforce Services',
      fromEmail: 'alerts@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Portal Update',
      previewText: 'Review your update',
      bodyText: 'Hello,\n\nPlease review your account.',
      physicalAddress: '140 East 300 South, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      waveTag: 'wave-1',
      isTest: false,
      delayMs: 0,
    });

    assert.equal(mailgunCalls, 1, 'Mailgun should be disabled after first 401');
    assert.ok(resendCalls >= 1, 'Resend should participate in parallel dispatch');
    assert.ok(brevoCalls >= 1, 'Brevo should participate in parallel dispatch and failover');
    assert.equal(result.sentCount, 12);
    assert.equal(result.failedCount, 0);
    assert.equal(result.providerCounts?.mailgun ?? 0, 0);
    assert.equal(
      (result.providerCounts?.resend ?? 0) + (result.providerCounts?.brevo ?? 0),
      12
    );
    assert.ok(result.errors.some((e) => e.includes('Mailgun') && e.includes('401')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('parseOptionalPrimaryProvider and assignWaveRotationProviders rotate across all active mailers and skip exhausted ones', () => {
  assert.equal(parseOptionalPrimaryProvider('resend'), 'resend');
  assert.equal(parseOptionalPrimaryProvider(' ELASTICEMAIL '), 'elasticemail');
  assert.equal(parseOptionalPrimaryProvider('mailersend'), 'mailersend');
  assert.equal(parseOptionalPrimaryProvider('sendpulse'), undefined);
  assert.equal(parseOptionalPrimaryProvider('smtp2go'), undefined);
  assert.equal(parseOptionalPrimaryProvider('mailgun'), 'mailgun');
  assert.equal(parseOptionalPrimaryProvider('mailjet'), undefined);
  assert.equal(parseOptionalPrimaryProvider('auto'), undefined);

  const env = {
    resendApiKey: 're_1',
    brevoApiKey: 'br_1',
    elasticemailApiKey: 'ee_1',
    mailersendApiKey: 'mlsn_1',
  };
  const freshQuota = buildMultiProviderQuotaStatus({}, 0, env);
  assert.deepEqual(
    assignWaveRotationProviders(5, ['resend', 'brevo', 'elasticemail', 'mailersend'], freshQuota),
    ['resend', 'brevo', 'elasticemail', 'mailersend', 'resend']
  );

  // When Resend is exhausted for the day, rotation skips Resend
  const noResendQuota = buildMultiProviderQuotaStatus(
    { resend: 100, brevo: 10, elasticemail: 20, mailersend: 0 },
    0,
    env
  );
  assert.deepEqual(
    assignWaveRotationProviders(3, ['resend', 'brevo', 'elasticemail', 'mailersend'], noResendQuota),
    ['brevo', 'elasticemail', 'mailersend']
  );
});

test('dispatchWithProviderOverflow routes dedicated primaryProvider waves cleanly and batches Mailgun recipient-variables', async () => {
  const originalFetch = globalThis.fetch;
  let resendCalls = 0;
  let mailgunCalls = 0;
  let lastMailgunBody = '';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const rawBody = typeof init?.body === 'string' ? init.body : '';

    if (url.includes('api.resend.com')) {
      resendCalls += 1;
      const payload = JSON.parse(rawBody);
      return new Response(
        JSON.stringify({ data: payload.map((_: unknown, i: number) => ({ id: `re_wave_${i}` })) }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('mailgun.net')) {
      mailgunCalls += 1;
      lastMailgunBody = rawBody;
      return new Response(JSON.stringify({ id: '<mg-batch-1@mail.domain>' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unexpected fetch URL in primaryProvider test: ${url}`);
  }) as typeof fetch;

  try {
    const env = {
      resendApiKey: 're_key',
      mailgunApiKey: 'mg_key',
      mailgunDomain: 'mail.departmentofworkforceservices.com.ng',
    };
    const quotaStatus = buildMultiProviderQuotaStatus({}, 0, env);
    const makeRecipients = (prefix: string) =>
      Array.from({ length: 5 }, (_, i) => ({
        id: `${prefix}_${i + 1}`,
        email: `${prefix}${i + 1}@example.com`,
        name: '',
        waveTag: 'wave-1',
      }));

    const resendWave = await dispatchWithProviderOverflow({
      env,
      quotaStatus,
      preferredRoute: 'auto',
      primaryProvider: 'resend',
      unsubSecret: 'unit-test-secret-1234',
      campaignId: 'cmp_wave_resend',
      recipients: makeRecipients('r'),
      fromName: 'Department of Workforce Services',
      fromEmail: 'alerts@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Portal Update',
      previewText: 'Update ready',
      bodyText: 'Please review your status.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      waveTag: 'wave-1',
      isTest: false,
      delayMs: 0,
    });
    assert.equal(resendWave.sentCount, 5);
    assert.equal(resendWave.providerCounts?.resend, 5);
    assert.equal(mailgunCalls, 0);

    const mailgunWave = await dispatchWithProviderOverflow({
      env,
      quotaStatus,
      preferredRoute: 'auto',
      primaryProvider: 'mailgun',
      unsubSecret: 'unit-test-secret-1234',
      campaignId: 'cmp_wave_mailgun',
      recipients: makeRecipients('m'),
      fromName: 'Department of Workforce Services',
      fromEmail: 'alerts@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Portal Update',
      previewText: 'Update ready',
      bodyText: 'Please review your status.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      waveTag: 'wave-2',
      isTest: false,
      delayMs: 0,
    });
    assert.equal(mailgunCalls, 1, 'Identical HTML templates with unique unsub tokens should batch into 1 HTTP request');
    assert.ok(lastMailgunBody.includes('recipient-variables'));
    assert.equal(mailgunWave.sentCount, 5);
    assert.equal(mailgunWave.failedCount, 0);
    assert.equal(mailgunWave.providerCounts?.mailgun, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('probeEmailProvidersHealth recognizes Brevo 403 permission_denied on /v3/account as an active sending-only key', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('api.brevo.com/v3/account') || url.includes('api.brevo.com/v3/senders')) {
      return new Response(
        JSON.stringify({
          code: 'permission_denied',
          message: 'api key is not authorized for resource "account"',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 401 });
  }) as typeof fetch;

  try {
    const results = await probeEmailProvidersHealth({ brevoApiKey: 'xkeysib-sending-only-key' });
    assert.equal(results.length, 6);
    const brevo = results.find((p) => p.id === 'brevo');
    assert.ok(brevo);
    assert.equal(brevo.configured, true);
    assert.equal(brevo.ok, true);
    assert.ok(brevo.summary.includes('Connected'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('buildWaveDeliveryScoreboard pairs wave acceptance with portal visits within 3h without double-counting', () => {
  const nowMs = Date.parse('2026-12-21T18:00:00.000Z');
  const campaigns = [
    {
      id: 'cmp_wave_1',
      fromName: 'Department of Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'hello@departmentofworkforceservices.com.ng',
      subject: 'Benefit Status Update',
      previewText: '',
      bodyText: '',
      physicalAddress: '',
      audienceTag: 'wave-1',
      recipientCount: 50,
      sentCount: 50,
      failedCount: 0,
      provider: 'resend',
      status: 'sent' as const,
      errorSummary: '',
      createdAt: '2026-12-21T12:00:00.000Z',
    },
    {
      id: 'cmp_wave_2',
      fromName: 'Department of Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'hello@departmentofworkforceservices.com.ng',
      subject: 'Benefit Status Update',
      previewText: '',
      bodyText: '',
      physicalAddress: '',
      audienceTag: 'wave-2',
      recipientCount: 50,
      sentCount: 48,
      failedCount: 2,
      provider: 'brevo',
      status: 'partial' as const,
      errorSummary: '',
      createdAt: '2026-12-21T14:00:00.000Z',
    },
  ];
  const visits = [
    // 30m after wave-1 -> attributed to wave-1
    { id: 'v1', eventType: 'page_visit' as const, createdAt: '2026-12-21T12:30:00.000Z' },
    // 15m after wave-2 (also within 3h of wave-1, must attribute ONLY to most recent wave-2)
    { id: 'v2', eventType: 'page_visit' as const, createdAt: '2026-12-21T14:15:00.000Z' },
    { id: 'v3', eventType: 'signin_attempt' as const, createdAt: '2026-12-21T14:20:00.000Z' },
    // 4h after wave-2 -> outside 3h wave attribution window, still counted in 24h portal visits
    { id: 'v4', eventType: 'page_visit' as const, createdAt: '2026-12-21T17:55:00.000Z' },
  ];

  const board = buildWaveDeliveryScoreboard(
    campaigns,
    visits,
    {
      sentLast24h: 150,
      alertEmailsLast24h: 2,
      totalLast24h: 152,
      dailyLimit: 600,
    },
    nowMs
  );

  assert.equal(board.sentLast24h, 150);
  assert.equal(board.setsOf150CompletedToday, 1);
  assert.equal(board.portalVisitsLast24h, 4);
  assert.equal(board.signInsLast24h, 1);
  assert.equal(board.rows.length, 2);

  // Newest first: wave-2 then wave-1
  assert.equal(board.rows[0].waveTag, 'wave-2');
  assert.equal(board.rows[0].portalVisitsAfterWave, 2);
  assert.equal(board.rows[0].signInsAfterWave, 1);
  assert.equal(board.rows[0].providerSummary, 'Brevo');

  assert.equal(board.rows[1].waveTag, 'wave-1');
  assert.equal(board.rows[1].portalVisitsAfterWave, 1);
  assert.equal(board.rows[1].signInsAfterWave, 0);
  assert.equal(board.rows[1].providerSummary, 'Resend');
});

test('computeNextSetReminderState handles idle, cooling countdown, and ready-to-fire transitions accurately', () => {
  const idle = computeNextSetReminderState(createDefaultReminderConfig(), Date.now());
  assert.equal(idle.phase, 'idle');
  assert.equal(idle.shouldFireAlert, false);

  const nowMs = Date.parse('2026-12-21T15:00:00.000Z');
  const readyIso = '2026-12-21T16:30:00.000Z';
  const cooling = computeNextSetReminderState(
    {
      nextReadyAtIso: readyIso,
      cooldownHours: 3,
      alertEnabled: true,
      lastSetSentCount: 150,
      lastSetCompletedAtIso: '2026-12-21T13:30:00.000Z',
      firedForIso: null,
    },
    nowMs
  );
  assert.equal(cooling.phase, 'cooling');
  assert.equal(cooling.countdownLabel, '1h 30m');
  assert.equal(cooling.progressPercent, 50);
  assert.equal(cooling.shouldFireAlert, false);

  const readyFirstCheck = computeNextSetReminderState(
    {
      nextReadyAtIso: readyIso,
      cooldownHours: 3,
      alertEnabled: true,
      lastSetSentCount: 150,
      lastSetCompletedAtIso: '2026-12-21T13:30:00.000Z',
      firedForIso: null,
    },
    Date.parse('2026-12-21T16:31:00.000Z')
  );
  assert.equal(readyFirstCheck.phase, 'ready');
  assert.equal(readyFirstCheck.shouldFireAlert, true);

  const readyAfterFired = computeNextSetReminderState(
    {
      nextReadyAtIso: readyIso,
      cooldownHours: 3,
      alertEnabled: true,
      lastSetSentCount: 150,
      lastSetCompletedAtIso: '2026-12-21T13:30:00.000Z',
      firedForIso: readyIso,
    },
    Date.parse('2026-12-21T16:32:00.000Z')
  );
  assert.equal(readyAfterFired.phase, 'ready');
  assert.equal(readyAfterFired.shouldFireAlert, false);
  assert.equal(formatPacingCountdown(45_000), '45s');
  assert.equal(formatPacingCountdown(125_000), '2m 05s');
});

test('writeQuotaGuard estimates writes, computes UTC reset countdown, and classifies thresholds accurately', () => {
  assert.equal(estimateSplitWrites(10_000), 30_000);
  assert.equal(estimateImportWrites(10_000), 40_000);
  assert.equal(estimateResetWrites(10_000, 1_000), 32_000);
  assert.equal(estimateSendWrites(50), 150);

  const now = new Date('2026-12-23T18:30:00.000Z');
  const reset = getUtcResetInfo(now);
  assert.equal(reset.nextResetIso, '2026-12-24T00:00:00.000Z');
  assert.equal(reset.resetCountdown, '5h 30m');

  assert.equal(
    evaluateWriteGuardSummary({ utcDate: '2026-12-23', estimatedRowsWritten: 10_000, events: [] }, false, now).severity,
    'healthy'
  );
  assert.equal(
    evaluateWriteGuardSummary({ utcDate: '2026-12-23', estimatedRowsWritten: 65_000, events: [] }, false, now).severity,
    'warning'
  );
  assert.equal(
    evaluateWriteGuardSummary({ utcDate: '2026-12-23', estimatedRowsWritten: 89_000, events: [] }, false, now).severity,
    'critical'
  );
  assert.equal(
    evaluateWriteGuardSummary({ utcDate: '2026-12-23', estimatedRowsWritten: 10_000, events: [] }, true, now).severity,
    'exhausted'
  );

  assert.equal(shouldRequireHeavyWriteConfirm(150, 10_000, false), false);
  assert.equal(shouldRequireHeavyWriteConfirm(30_000, 0, false), true);
  assert.equal(shouldRequireHeavyWriteConfirm(500, 74_800, false), true);
  assert.equal(shouldRequireHeavyWriteConfirm(100, 0, true), true);
});

test('dispatchWithProviderOverflow caps Elastic Email slice under Worker subrequest limit and fails over mid-batch 429 to Brevo with zero failures', async () => {
  const originalFetch = globalThis.fetch;
  let elasticEmailCalls = 0;
  let brevoBatchCalls = 0;
  let firstElasticFrom = '';
  let elasticSentCustomHeaders = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.elasticemail.com/v4/emails/transactional')) {
      elasticEmailCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        Content?: { From?: string; Headers?: unknown };
      };
      if (!firstElasticFrom) firstElasticFrom = String(body.Content?.From ?? '');
      if (body.Content?.Headers) elasticSentCustomHeaders = true;
      // Simulate Elastic Email succeeding for first 5 emails, then hitting HTTP 429 burst limit
      if (elasticEmailCalls <= 5) {
        return new Response(JSON.stringify({ MessageID: `ee_${elasticEmailCalls}` }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'Rate limit exceeded' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'retry-after': '0' },
      });
    }
    if (url.includes('api.brevo.com/v3/smtp/email')) {
      brevoBatchCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { messageVersions?: unknown[] };
      const count = Array.isArray(body.messageVersions) ? body.messageVersions.length : 1;
      return new Response(
        JSON.stringify({ messageIds: Array.from({ length: count }, (_, i) => `brevo_${i + 1}`) }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const env = {
      elasticemailApiKey: 'ee_api_key_test',
      brevoApiKey: 'xkeysib-brevo-test-key',
    };
    const quota = buildMultiProviderQuotaStatus({}, 0, env);
    const recipients = Array.from({ length: 50 }, (_, i) => ({
      id: `sub_${i + 1}`,
      email: `claimant${i + 1}@example.com`,
      name: `Claimant ${i + 1}`,
      waveTag: 'wave-3',
    }));

    const result = await dispatchWithProviderOverflow({
      env,
      quotaStatus: quota,
      preferredRoute: 'auto',
      primaryProvider: 'elasticemail',
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_wave3_failover',
      recipients,
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Claimant Portal Update',
      previewText: 'Review your status',
      bodyText: 'Please review your benefit status in the portal.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      waveTag: 'wave-3',
      isTest: false,
      delayMs: 0,
    });

    assert.equal(result.sentCount, 50);
    assert.equal(result.failedCount, 0);
    assert.equal(brevoBatchCalls, 1);
    assert.ok(elasticEmailCalls < 25, `Expected <25 Elastic Email subrequests, got ${elasticEmailCalls}`);
    assert.equal(firstElasticFrom, 'Utah Workforce Services <news@departmentofworkforceservices.com.ng>');
    assert.equal(elasticSentCustomHeaders, false);
    assert.equal(result.providerCounts?.elasticemail, 5);
    assert.equal(result.providerCounts?.brevo, 45);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('MailerRoutingPolicy protects warm-up mailers from bulk blasts, skips paused mailers, and enforces dynamic route pins', async () => {
  const def = createDefaultMailerRoutingPolicy();
  assert.equal(def.providers.elasticemail.mode, 'warmup');
  assert.equal(def.providers.elasticemail.dailyCap, 15);
  assert.equal(def.providers.elasticemail.maxPerBatch, 10);

  const pauseNew = buildMailerPolicyPreset('pause_new');
  assert.equal(pauseNew.providers.elasticemail.mode, 'paused');
  assert.equal(pauseNew.providers.elasticemail.dailyCap, 0);

  const env = {
    resendApiKey: 're_test_123',
    brevoApiKey: 'xkeysib-test-123',
    elasticemailApiKey: 'ee_test_123',
  };
  const quota = buildMultiProviderQuotaStatus({}, 0, env);
  const summary = computeEffectiveMailerPoolSummary(quota, pauseNew);
  assert.equal(summary.pausedCount, 1);
  assert.equal(summary.activeCount, 2);
  assert.equal(summary.totalSafeDailyCap, 75 + 225);

  // Wave rotation must skip paused Elastic Email
  const waveAssignments = assignWaveRotationProviders(
    4,
    ['resend', 'brevo', 'elasticemail'],
    quota,
    pauseNew
  );
  assert.equal(waveAssignments.includes('elasticemail'), false);

  // Dispatch with Elastic Email in warmup (max 5/batch) + Resend paused + Brevo active
  const originalFetch = globalThis.fetch;
  let resendCalls = 0;
  let elasticCalls = 0;
  let brevoCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.resend.com')) {
      resendCalls += 1;
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (url.includes('api.elasticemail.com/v4/emails/transactional')) {
      elasticCalls += 1;
      return new Response(JSON.stringify({ MessageID: `ee_${elasticCalls}` }), { status: 201 });
    }
    if (url.includes('api.brevo.com/v3/smtp/email')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messageVersions?: unknown[] };
      const count = Array.isArray(body.messageVersions) ? body.messageVersions.length : 1;
      brevoCount += count;
      return new Response(
        JSON.stringify({ messageIds: Array.from({ length: count }, (_, i) => `b_${i + 1}`) }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const customPolicy = normalizeMailerRoutingPolicy({
      defaultRoute: 'auto',
      autoBenchOnError: true,
      providers: {
        resend: { mode: 'paused', dailyCap: 0, maxPerBatch: 50, pacingMs: 0 },
        brevo: { mode: 'active', dailyCap: 200, maxPerBatch: 50, pacingMs: 0 },
        elasticemail: { mode: 'warmup', dailyCap: 10, maxPerBatch: 5, pacingMs: 0 },
      },
    });
    const recipients = Array.from({ length: 20 }, (_, i) => ({
      id: `sub_${i + 1}`,
      email: `user${i + 1}@example.com`,
      name: `User ${i + 1}`,
      waveTag: 'wave-1',
    }));

    // Smart Auto run: paused Resend gets 0, warm-up Elastic Email gets <= 5, Brevo handles the rest
    const autoRes = await dispatchWithProviderOverflow({
      env,
      quotaStatus: quota,
      preferredRoute: 'auto',
      primaryProvider: 'elasticemail',
      mailerPolicy: customPolicy,
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_policy_auto',
      recipients,
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });

    assert.equal(resendCalls, 0);
    assert.equal(elasticCalls, 5);
    assert.equal(brevoCount, 15);
    assert.equal(autoRes.sentCount, 20);
    assert.equal(autoRes.failedCount, 0);

    // Pinned Warm-Up run: holds back excess above maxPerBatch (5) so new mailer cannot blast bulk
    elasticCalls = 0;
    const pinnedWarmupPolicy = normalizeMailerRoutingPolicy({
      ...customPolicy,
      defaultRoute: 'elasticemail',
    });
    const pinnedRes = await dispatchWithProviderOverflow({
      env,
      quotaStatus: quota,
      preferredRoute: 'auto',
      mailerPolicy: pinnedWarmupPolicy,
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_policy_pinned',
      recipients,
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });

    assert.equal(elasticCalls, 5);
    assert.equal(pinnedRes.sentCount, 5);
    assert.equal(pinnedRes.failedCount, 15);
    assert.ok(pinnedRes.errors.some((e) => e.includes('Warm-Up mode')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('MailerSend defaults to paused and parseProviderAllocations sanitizes exact counts while preserving 0 exclusions', () => {
  assert.equal(DEFAULT_MAILER_PROVIDER_POLICIES.mailersend.mode, 'paused');
  assert.equal(DEFAULT_MAILER_PROVIDER_POLICIES.mailersend.dailyCap, 0);

  const defaults = createDefaultMailerRoutingPolicy();
  assert.equal(defaults.providers.mailersend.mode, 'paused');
  assert.equal(defaults.providers.mailersend.dailyCap, 0);

  assert.equal(parseProviderAllocations(null), undefined);
  assert.equal(parseProviderAllocations({}), undefined);
  assert.deepEqual(
    parseProviderAllocations({
      resend: 40,
      brevo: 80.9,
      elasticemail: -5,
      mailersend: 0,
      unknown: 99,
    }),
    {
      resend: 40,
      brevo: 80,
      elasticemail: 0,
      mailersend: 0,
    }
  );
});

test('dispatchWithProviderOverflow honors exact per-mailer allocations, strictly skips 0-set mailers, and auto-overflows remainder', async () => {
  const env = {
    resendApiKey: 're_alloc_test',
    brevoApiKey: 'xkeysib-alloc-test',
    elasticemailApiKey: 'ee_alloc_test',
    mailersendApiKey: 'mlsn_alloc_test',
  };
  const quota = buildMultiProviderQuotaStatus({}, 0, env);
  const originalFetch = globalThis.fetch;

  let resendSent = 0;
  let brevoSent = 0;
  let elasticSent = 0;
  let mailersendCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (url.includes('api.resend.com')) {
      const batch = Array.isArray(body) ? body : [body];
      resendSent += batch.length;
      return new Response(
        JSON.stringify({ data: batch.map((_, idx) => ({ id: `re_a_${resendSent}_${idx}` })) }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('api.brevo.com')) {
      const count = Array.isArray(body.messageVersions) ? body.messageVersions.length : 1;
      brevoSent += count;
      return new Response(
        JSON.stringify({
          messageIds: Array.from({ length: count }, (_, idx) => `<br_a_${brevoSent}_${idx}@brevo>`),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('api.elasticemail.com')) {
      elasticSent += 1;
      return new Response(JSON.stringify({ MessageID: `ee_a_${elasticSent}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('api.mailersend.com')) {
      mailersendCalls += 1;
      return new Response(JSON.stringify({ message: 'Unauthenticated.' }), { status: 401 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const activeAllPolicy = buildMailerPolicyPreset('full_balanced');
    const recipients = Array.from({ length: 35 }, (_, i) => ({
      id: `sub_alloc_${i + 1}`,
      email: `alloc${i + 1}@example.com`,
      name: `Alloc ${i + 1}`,
      waveTag: 'wave-1',
    }));

    const res = await dispatchWithProviderOverflow({
      env,
      quotaStatus: quota,
      preferredRoute: 'auto',
      mailerPolicy: activeAllPolicy,
      providerAllocations: {
        resend: 10,
        brevo: 15,
        elasticemail: 5,
        mailersend: 0,
      },
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_alloc_exact',
      recipients,
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });

    assert.equal(res.sentCount, 35);
    assert.equal(res.failedCount, 0);
    assert.equal(mailersendCalls, 0, '0-allocated MailerSend must never be called even for overflow');
    assert.equal(res.providerCounts?.mailersend ?? 0, 0);
    assert.ok((res.providerCounts?.resend ?? 0) >= 10, 'Resend should send at least its allocated 10');
    assert.ok((res.providerCounts?.brevo ?? 0) >= 15, 'Brevo should send at least its allocated 15');
    assert.ok(
      (res.providerCounts?.elasticemail ?? 0) >= 5,
      'Elastic Email should send at least its allocated 5'
    );
    assert.equal(resendSent + brevoSent + elasticSent, 35);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('401 auth failure puts mailer into credential-scoped cooldown and auto-skips it on subsequent runs until key changes', async () => {
  const envBadKey = {
    resendApiKey: 're_cooldown_ok',
    mailersendApiKey: 'mlsn_revoked_key_v1',
  };
  const envFreshKey = {
    resendApiKey: 're_cooldown_ok',
    mailersendApiKey: 'mlsn_fresh_key_v2',
  };
  clearProviderAuthCooldown('mailersend', envBadKey);
  clearProviderAuthCooldown('mailersend', envFreshKey);

  const originalFetch = globalThis.fetch;
  let mailersendCalls = 0;
  let resendSent = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (url.includes('api.mailersend.com')) {
      mailersendCalls += 1;
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      if (auth.includes('mlsn_fresh_key_v2')) {
        return new Response('', {
          status: 202,
          headers: { 'x-message-id': `ms_ok_${mailersendCalls}` },
        });
      }
      return new Response(JSON.stringify({ message: 'Unauthenticated.' }), { status: 401 });
    }
    if (url.includes('api.resend.com')) {
      const batch = Array.isArray(body) ? body : [body];
      resendSent += batch.length;
      return new Response(
        JSON.stringify({ data: batch.map((_, idx) => ({ id: `re_cd_${resendSent}_${idx}` })) }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const activeAllPolicy = buildMailerPolicyPreset('full_balanced');
    const makeRecips = (prefix: string) =>
      Array.from({ length: 4 }, (_, i) => ({
        id: `${prefix}_${i + 1}`,
        email: `${prefix}${i + 1}@example.com`,
        name: `User ${i + 1}`,
        waveTag: 'wave-1',
      }));

    // Run 1: MailerSend hits 401 once, fails over cleanly to Resend, and enters cooldown
    const run1 = await dispatchWithProviderOverflow({
      env: envBadKey,
      quotaStatus: buildMultiProviderQuotaStatus({}, 0, envBadKey),
      preferredRoute: 'auto',
      primaryProvider: 'mailersend',
      mailerPolicy: activeAllPolicy,
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_cd_1',
      recipients: makeRecips('cd1'),
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });
    assert.equal(run1.sentCount, 4);
    assert.equal(run1.failedCount, 0);
    assert.equal(mailersendCalls, 1);
    assert.equal(isProviderInAuthCooldown('mailersend', envBadKey), true);
    assert.equal(isProviderInAuthCooldown('mailersend', envFreshKey), false);

    // Run 2 with same broken key: MailerSend is auto-skipped with ZERO HTTP calls!
    const run2 = await dispatchWithProviderOverflow({
      env: envBadKey,
      quotaStatus: buildMultiProviderQuotaStatus({}, 0, envBadKey),
      preferredRoute: 'auto',
      primaryProvider: 'mailersend',
      mailerPolicy: activeAllPolicy,
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_cd_2',
      recipients: makeRecips('cd2'),
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });
    assert.equal(run2.sentCount, 4);
    assert.equal(run2.failedCount, 0);
    assert.equal(mailersendCalls, 1, 'Cooled-down MailerSend must receive 0 calls on Run 2');

    // Run 3 with a fresh replacement API key: immediately resumes sending without waiting 30 min
    const run3 = await dispatchWithProviderOverflow({
      env: envFreshKey,
      quotaStatus: buildMultiProviderQuotaStatus({}, 0, envFreshKey),
      preferredRoute: 'auto',
      primaryProvider: 'mailersend',
      mailerPolicy: activeAllPolicy,
      unsubSecret: 'test-unsub-secret-12345',
      campaignId: 'cmp_cd_3',
      recipients: makeRecips('cd3'),
      fromName: 'Utah Workforce Services',
      fromEmail: 'news@mail.departmentofworkforceservices.com.ng',
      replyTo: 'support@departmentofworkforceservices.com.ng',
      subject: 'Update',
      previewText: 'Notice',
      bodyText: 'Please review your account.',
      physicalAddress: '140 E 300 S, Salt Lake City, UT 84111',
      campaignType: 'newsletter',
      ctaLabel: 'Open Portal',
      ctaUrl: 'https://departmentofworkforceservices.com.ng',
      isTest: false,
      delayMs: 0,
    });
    assert.equal(run3.sentCount, 4);
    assert.equal(run3.providerCounts?.mailersend, 4);
    assert.ok(mailersendCalls > 1);
  } finally {
    globalThis.fetch = originalFetch;
    clearProviderAuthCooldown('mailersend', envBadKey);
    clearProviderAuthCooldown('mailersend', envFreshKey);
  }
});
















