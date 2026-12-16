import type { BioDataPayload, MemberProfile } from '../types/portal';

const runtimeProfiles: Record<string, MemberProfile> = {};

export function createInitialMemberProfile(): MemberProfile {
  return {
    username: '',
    email: '',
    firstName: 'MEMBER',
    lastName: 'ACCOUNT',
    fullName: 'MEMBER ACCOUNT',
    address1: '420 NORTHWEST SUITE 205',
    address2: 'SALT LAKE CITY, UT 84101',
    city: 'SALT LAKE CITY',
    stateRegion: 'UT',
    postalCode: '',
    phone: '(801) 555-0194',
    dateOfBirth: '',
    claimantRefId: '',
    occupation: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  };
}

export function resolveMemberProfile(identifier: string): MemberProfile {
  const trimmed = identifier.trim();
  const key = trimmed.toLowerCase();
  if (runtimeProfiles[key]) {
    return runtimeProfiles[key];
  }

  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
  const isPhone = !isEmail && /^[+\d\s().-]+$/.test(trimmed) && trimmed.replace(/\D/g, '').length >= 7;

  const cleanBase = isEmail ? key.split('@')[0] : isPhone ? 'member' : key;
  const resolvedEmail = isEmail ? key : `${cleanBase || 'member'}@workspace.org`;
  const words = (cleanBase || 'MEMBER')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const firstName = (words[0] || 'MEMBER').toUpperCase();
  const lastName = (words.slice(1).join(' ') || 'ACCOUNT').toUpperCase();
  const fullName = words.length > 1 ? words.join(' ').toUpperCase() : firstName;

  const profile: MemberProfile = {
    username: trimmed || 'member',
    email: resolvedEmail,
    firstName,
    lastName,
    fullName,
    address1: '420 NORTHWEST SUITE 205',
    address2: 'SALT LAKE CITY, UT 84101',
    city: 'SALT LAKE CITY',
    stateRegion: 'UT',
    postalCode: '',
    phone: isPhone ? trimmed : '(801) 555-0194',
    dateOfBirth: '',
    claimantRefId: '',
    occupation: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  };

  if (key) {
    runtimeProfiles[key] = profile;
  }
  return profile;
}

export function registerMemberProfile(
  fullName: string,
  username: string,
  email: string
): MemberProfile {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const firstName = (parts[0] || 'MEMBER').toUpperCase();
  const lastName = (parts.slice(1).join(' ') || 'ACCOUNT').toUpperCase();
  const cleanEmail = email.trim().toLowerCase();
  const cleanUser = username.trim() || cleanEmail.split('@')[0];

  const profile: MemberProfile = {
    username: cleanUser,
    email: cleanEmail,
    firstName,
    lastName,
    fullName: fullName.trim().toUpperCase(),
    address1: '420 NORTHWEST SUITE 205',
    address2: 'SALT LAKE CITY, UT 84101',
    city: 'SALT LAKE CITY',
    stateRegion: 'UT',
    postalCode: '',
    phone: '(801) 555-0194',
    dateOfBirth: '',
    claimantRefId: '',
    occupation: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  };

  runtimeProfiles[cleanUser.toLowerCase()] = profile;
  runtimeProfiles[cleanEmail] = profile;
  return profile;
}

export function maskChannelEmail(email: string): string {
  const [local, domain] = (email || '').split('@');
  if (!domain) return 'us********@wo*******.***';
  const dotIdx = domain.lastIndexOf('.');
  const host = dotIdx > 0 ? domain.slice(0, dotIdx) : domain;
  const tld = dotIdx > 0 ? domain.slice(dotIdx + 1) : 'org';
  const maskedLocal = local.slice(0, 2) + '*'.repeat(Math.max(8, local.length));
  const maskedHost = host.slice(0, 2) + '*'.repeat(Math.max(3, host.length - 2));
  const maskedTld = '*'.repeat(Math.max(3, tld.length));
  return `${maskedLocal}@${maskedHost}.${maskedTld}`;
}

export function maskChannelPhone(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  const last4 = digits.slice(-4) || '0194';
  return `(***) ***-${last4}`;
}

export function createBlankBioData(signedInIdentifier = ''): BioDataPayload {
  const trimmed = signedInIdentifier.trim();
  const isRealEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
  const isRealPhone =
    !isRealEmail && /^[+\d\s().-]+$/.test(trimmed) && trimmed.replace(/\D/g, '').length >= 7;

  return {
    firstName: '',
    lastName: '',
    dateOfBirth: '',
    email: isRealEmail ? trimmed : '',
    phone: isRealPhone ? trimmed : '',
    streetAddress: '',
    city: '',
    stateRegion: '',
    postalCode: '',
    claimantRefId: '',
    occupation: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  };
}

export function userToBioData(user: MemberProfile): BioDataPayload {
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(user.email || '');
  const looksSynthesizedWorkspaceEmail = (user.email || '').endsWith('@workspace.org');
  return createBlankBioData(isEmail && !looksSynthesizedWorkspaceEmail ? user.email : '');
}
