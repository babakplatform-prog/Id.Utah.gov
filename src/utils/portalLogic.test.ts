import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClaimantsCsv,
  buildResendEmailPayload,
  buildSubscribersCsv,
  buildVerificationLogsCsv,
  DEFAULT_PORTAL_CONFIG,
  inferContactMethod,
  maskContact,
  parseSubscriberBulkInput,
  sanitizePortalConfig,
  validateBioData,
  validateContactInput,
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

test('parseSubscriberBulkInput parses single, comma-separated, and Name <email> lines cleanly', () => {
  const raw = [
    'Alice Smith <alice@example.com>',
    'bob@example.com, Bob Jones',
    'carol@example.com, dave@example.com',
    'ALICE@example.com',
    'not-an-email',
  ].join('\n');

  const parsed = parseSubscriberBulkInput(raw);
  assert.equal(parsed.valid.length, 4);
  assert.deepEqual(parsed.valid[0], { email: 'alice@example.com', name: 'Alice Smith' });
  assert.deepEqual(parsed.valid[1], { email: 'bob@example.com', name: 'Bob Jones' });
  assert.equal(parsed.invalid.length, 1);
  assert.equal(parsed.invalid[0], 'not-an-email');
});

test('buildResendEmailPayload escapes HTML, sets RFC-8058 unsubscribe headers, and includes text fallback', () => {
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
  });

  assert.equal(payload.from, 'LOVE Updates <news@example.com>');
  assert.equal(payload.reply_to, 'support@example.com');
  assert.equal(payload.headers['List-Unsubscribe'], '<https://example.com/api/newsletter/unsubscribe?token=tok123>');
  assert.equal(payload.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(!payload.html.includes('<script>'));
  assert.ok(payload.html.includes('&lt;script&gt;'));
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

