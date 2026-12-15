import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClaimantsCsv,
  buildResendEmailPayload,
  buildSubscribersCsv,
  buildVerificationLogsCsv,
  DEFAULT_PORTAL_CONFIG,
  evaluateDeliverabilityRecords,
  extractSubscriberEntriesFromText,
  inferContactMethod,
  maskContact,
  parseSubscriberBulkInput,
  parseTestSeedEmails,
  sanitizePortalConfig,
  validateBioData,
  validateContactInput,
  validateEmailDomainName,
  validatePublicImportUrl,
  validateUsernameOrEmail,
  validateVerificationCode,
} from './portalLogic';
import type {
  ClaimantSessionRecord,
  NewsletterSubscriberRecord,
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

test('buildResendEmailPayload escapes HTML, sets RFC-8058 unsubscribe headers, and supports promo CTA', () => {
  const payload = buildResendEmailPayload({
    fromName: 'LOVE Updates',
    fromEmail: 'news@example.com',
    replyTo: 'support@example.com',
    toEmail: 'subscriber@example.com',
    recipientName: 'Jordan',
    subject: 'Spring Release',
    previewText: 'New updates inside',
    bodyText: 'Check out <script>alert(1)</script> & latest news.',
    physicalAddress: '100 Main St, Salt Lake City, UT 84101',
    unsubscribeUrl: 'https://example.com/api/newsletter/unsubscribe?token=tok123',
    campaignType: 'promotion',
    ctaLabel: 'Claim Offer',
    ctaUrl: 'https://example.com/offer',
  });

  assert.equal(payload.from, 'LOVE Updates <news@example.com>');
  assert.equal(payload.reply_to, 'support@example.com');
  assert.equal(payload.headers['List-Unsubscribe'], '<https://example.com/api/newsletter/unsubscribe?token=tok123>');
  assert.equal(payload.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(!payload.html.includes('<script>'));
  assert.ok(payload.html.includes('&lt;script&gt;'));
  assert.ok(payload.html.includes('Special Promotion'));
  assert.ok(payload.html.includes('https://example.com/offer'));
  assert.ok(payload.text.includes('Claim Offer: https://example.com/offer'));
  assert.ok(payload.text.includes('Unsubscribe: https://example.com/api/newsletter/unsubscribe?token=tok123'));
});

test('buildSubscribersCsv exports newsletter subscriber records accurately', () => {
  const list: NewsletterSubscriberRecord[] = [
    {
      id: 'sub_1',
      email: 'alice@example.com',
      name: 'Alice',
      status: 'subscribed',
      consentSource: 'Website Signup',
      unsubscribeToken: 'tok_1',
      createdAt: '2026-12-14T10:00:00Z',
      updatedAt: '2026-12-14T10:00:00Z',
    },
  ];
  const csv = buildSubscribersCsv(list);
  assert.ok(csv.includes('Consent Source'));
  assert.ok(csv.includes('alice@example.com'));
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

