import type {
  EmailBlacklistEntry,
  EmailBlacklistMatchType,
  NewsletterSubscriberRecord,
  PreDispatchCheckCounts,
  PreDispatchCheckReport,
  PreDispatchFlagCategory,
  PreDispatchFlaggedItem,
} from '../types/portal';

/**
 * Curated list of disposable, temporary, and burner email providers.
 * Matched against both exact domain and parent domains (e.g. sub.mailinator.com).
 */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  '0-mail.com',
  '0815.ru',
  '0clickemail.com',
  '10mail.org',
  '10minutemail.co.uk',
  '10minutemail.com',
  '10minutemail.de',
  '10minutemail.net',
  '10minutemail.org',
  '20minutemail.com',
  '20minutemail.it',
  '33mail.com',
  'anonbox.net',
  'anonymbox.com',
  'binkmail.com',
  'bobmail.info',
  'bofthew.com',
  'brefmail.com',
  'bspamfree.org',
  'bugmenot.com',
  'burnermail.io',
  'byom.de',
  'cock.li',
  'crazymailing.com',
  'deadaddress.com',
  'despam.it',
  'devnullmail.com',
  'discard.email',
  'discardmail.com',
  'discardmail.de',
  'dispomail.eu',
  'disposable-email.ml',
  'disposableaddress.com',
  'disposableemailaddresses.com',
  'disposableinbox.com',
  'disposeamail.com',
  'disposemail.com',
  'dispostable.com',
  'dm.w3internet.co.uk',
  'dodgeit.com',
  'dodgit.com',
  'dontreg.com',
  'dontsendmespam.de',
  'drdrb.com',
  'dropmail.me',
  'dumpmail.de',
  'e4ward.com',
  'email60.com',
  'emailfake.com',
  'emailgo.de',
  'emailias.com',
  'emailondeck.com',
  'emailsensei.com',
  'emailtemporanea.com',
  'emailtemporanea.net',
  'emailtemporar.ro',
  'emailtemporario.com.br',
  'emailthe.net',
  'emailtmp.com',
  'emailwarden.com',
  'ephemail.net',
  'etranquil.com',
  'explodemail.com',
  'fakeinbox.com',
  'fakeinformation.com',
  'fakemail.fr',
  'fakemailgenerator.com',
  'fastacura.com',
  'filzmail.com',
  'fizmail.com',
  'fleckens.hu',
  'flyspam.com',
  'fr33mail.info',
  'frapmail.com',
  'garbagemail.org',
  'get-mail.cf',
  'get-mail.ga',
  'get-mail.ml',
  'get-mail.tk',
  'get1mail.com',
  'get2mail.fr',
  'getairmail.com',
  'getmails.eu',
  'getnada.com',
  'getonemail.com',
  'ghosttexter.de',
  'girlsundertheinfluence.com',
  'gishpuppy.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'hatespam.org',
  'hidemail.de',
  'hmamail.com',
  'hopemail.biz',
  'ieatspam.eu',
  'ieatspam.info',
  'ihateyoualot.info',
  'imails.info',
  'inboxalias.com',
  'inboxbear.com',
  'inboxclean.com',
  'inboxclean.org',
  'incognitomail.com',
  'incognitomail.net',
  'incognitomail.org',
  'insorg-mail.info',
  'instant-mail.de',
  'instantemailaddress.com',
  'ipoo.org',
  'irish2me.com',
  'jetable.com',
  'jetable.fr.nf',
  'jetable.net',
  'jetable.org',
  'jnxjn.com',
  'junk1e.com',
  'kasmail.com',
  'keepmymail.com',
  'killmail.com',
  'killmail.net',
  'klzlk.com',
  'koszmail.pl',
  'kurzepost.de',
  'letthemeatspam.com',
  'lhsdv.com',
  'lifebyfood.com',
  'link2mail.net',
  'litedrop.com',
  'lol.ovpn.to',
  'lookugly.com',
  'lopl.co.cc',
  'lortemail.dk',
  'lr78.com',
  'm4ilweb.info',
  'mail-temporaire.fr',
  'mail.by',
  'mail.mezimages.net',
  'mail2rss.org',
  'mail333.com',
  'mail4trash.com',
  'mailbidon.com',
  'mailblocks.com',
  'mailcatch.com',
  'maildrop.cc',
  'maileater.com',
  'mailexpire.com',
  'mailfa.tk',
  'mailforspam.com',
  'mailfreeonline.com',
  'mailguard.me',
  'mailimate.com',
  'mailin8r.com',
  'mailinater.com',
  'mailinator.com',
  'mailinator.net',
  'mailinator.org',
  'mailinator2.com',
  'mailincubator.com',
  'mailismagic.com',
  'mailmate.com',
  'mailme.ir',
  'mailme.lv',
  'mailmetrash.com',
  'mailmoat.com',
  'mailnator.com',
  'mailnesia.com',
  'mailnull.com',
  'mailsac.com',
  'mailshell.com',
  'mailsiphon.com',
  'mailslite.com',
  'mailtemp.info',
  'mailtothis.com',
  'mailtrash.net',
  'mailzilla.com',
  'mailzilla.org',
  'mbx.cc',
  'mega.zik.dj',
  'meinspamschutz.de',
  'meltmail.com',
  'messagebeamer.de',
  'mierdamail.com',
  'mintemail.com',
  'mjukglass.nu',
  'mobi.web.id',
  'moburl.com',
  'mohmal.com',
  'moncourrier.fr.nf',
  'monemail.fr.nf',
  'monmail.fr.nf',
  'mt2009.com',
  'mt2014.com',
  'mx0.wwwnew.eu',
  'mycleaninbox.net',
  'mypartyclip.de',
  'myphantomemail.com',
  'myspaceinc.com',
  'myspaceinc.net',
  'myspacepimpedup.com',
  'mytempemail.com',
  'mytrashmail.com',
  'nada.email',
  'neomailbox.com',
  'nepwk.com',
  'nervmich.net',
  'nervtmich.net',
  'netmails.com',
  'netmails.net',
  'netzidiot.de',
  'neverbox.com',
  'no-spam.ws',
  'nobulk.com',
  'noclickemail.com',
  'nogmailspam.info',
  'nomail.xl.cx',
  'nomail2me.com',
  'nomorespamemails.com',
  'nospam.ze.tc',
  'nospam4.us',
  'nospamfor.us',
  'nospamthanks.info',
  'notmailinator.com',
  'nowmymail.com',
  'nurfuerspam.de',
  'nus.edu.sg',
  'nwldx.com',
  'objectmail.com',
  'obobbo.com',
  'oneoffemail.com',
  'onewaymail.com',
  'online.ms',
  'oopi.org',
  'ordinaryamerican.net',
  'otherinbox.com',
  'ourklips.com',
  'outlawspam.com',
  'ovpn.to',
  'owlpic.com',
  'pancakemail.com',
  'pimpedupmyspace.com',
  'pjjkp.com',
  'plexolan.de',
  'poczta.onet.pl',
  'politikerclub.de',
  'poofy.org',
  'pookmail.com',
  'privacy.net',
  'proxymail.eu',
  'prtnx.com',
  'putthisinyourspamdatabase.com',
  'quickinbox.com',
  'rcpt.at',
  'recode.me',
  'recursor.net',
  'regbypass.com',
  'regbypass.comsafe-mail.net',
  'rejectmail.com',
  'rklips.com',
  'rmqkr.net',
  'rppkn.com',
  'rtrtr.com',
  's0ny.net',
  'safe-mail.net',
  'safersignup.de',
  'safetymail.info',
  'safetypost.de',
  'sandelf.de',
  'saynotospams.com',
  'selfdestructingmail.com',
  'sendspamhere.com',
  'sharklasers.com',
  'shiftmail.com',
  'shitmail.me',
  'shortmail.net',
  'sibmail.com',
  'skeefmail.com',
  'slaskpost.se',
  'slopsbox.com',
  'smellfear.com',
  'snakemail.com',
  'sneakemail.com',
  'sofimail.com',
  'sofort-mail.de',
  'sogetthis.com',
  'soodonims.com',
  'spam.la',
  'spam.su',
  'spam4.me',
  'spamavert.com',
  'spambob.com',
  'spambob.net',
  'spambob.org',
  'spambog.com',
  'spambog.de',
  'spambog.ru',
  'spambox.info',
  'spambox.irishspringrealty.com',
  'spambox.us',
  'spamcannon.com',
  'spamcannon.net',
  'spamcero.com',
  'spamcon.org',
  'spamcorptastic.com',
  'spamcowboy.com',
  'spamcowboy.net',
  'spamcowboy.org',
  'spamday.com',
  'spamex.com',
  'spamfree24.com',
  'spamfree24.de',
  'spamfree24.eu',
  'spamfree24.info',
  'spamfree24.net',
  'spamfree24.org',
  'spamgourmet.com',
  'spamgourmet.net',
  'spamgourmet.org',
  'spamherelots.com',
  'spamhereplease.com',
  'spamhole.com',
  'spamify.com',
  'spaminator.de',
  'spamkill.info',
  'spaml.com',
  'spaml.de',
  'spammotel.com',
  'spamobox.com',
  'spamoff.de',
  'spamslicer.com',
  'spamspot.com',
  'spamthis.co.uk',
  'spamthisplease.com',
  'spamtrail.com',
  'speed.1s.fr',
  'supergreatmail.com',
  'supermailer.jp',
  'suremail.info',
  'teewars.org',
  'teleworm.com',
  'teleworm.us',
  'temp-mail.io',
  'temp-mail.org',
  'temp-mail.ru',
  'tempalias.com',
  'tempe-mail.com',
  'tempemail.biz',
  'tempemail.co.za',
  'tempemail.com',
  'tempemail.net',
  'tempinbox.co.uk',
  'tempinbox.com',
  'tempmail.co',
  'tempmail.com',
  'tempmail.de',
  'tempmail.eu',
  'tempmail.it',
  'tempmail.net',
  'tempmail.org',
  'tempmail2.com',
  'tempmailaddress.com',
  'tempmailer.com',
  'tempmailer.de',
  'tempomail.fr',
  'temporarily.de',
  'temporarioemail.com.br',
  'temporaryemail.net',
  'temporaryemail.us',
  'temporaryforwarding.com',
  'temporaryinbox.com',
  'temporarymailaddress.com',
  'tempthe.net',
  'thankyou2010.com',
  'thisisnotmyrealemail.com',
  'throwawayemailaddress.com',
  'throwawaymail.com',
  'tilien.com',
  'tmailinator.com',
  'tmpmail.net',
  'tmpmail.org',
  'tradermail.info',
  'trash-amil.com',
  'trash-mail.at',
  'trash-mail.com',
  'trash-mail.de',
  'trash2009.com',
  'trashemail.de',
  'trashmail.at',
  'trashmail.com',
  'trashmail.de',
  'trashmail.me',
  'trashmail.net',
  'trashmail.org',
  'trashmail.ws',
  'trashmailer.com',
  'trashymail.com',
  'trashymail.net',
  'trillianpro.com',
  'turual.com',
  'twinmail.de',
  'tyldd.com',
  'uggsrock.com',
  'upliftnow.com',
  'uplipht.com',
  'venompen.com',
  'veryrealemail.com',
  'viditag.com',
  'viewcastmedia.com',
  'viewcastmedia.net',
  'viewcastmedia.org',
  'webm4il.info',
  'wegwerfadresse.de',
  'wegwerfemail.de',
  'wegwerfmail.de',
  'wegwerfmail.net',
  'wegwerfmail.org',
  'wetrainbayarea.com',
  'wetrainbayarea.org',
  'wh4f.org',
  'whyspam.me',
  'willselfdestruct.com',
  'winemaven.info',
  'wronghead.com',
  'wuzup.net',
  'wuzupmail.net',
  'www.e4ward.com',
  'www.gishpuppy.com',
  'www.mailinator.com',
  'wwwnew.eu',
  'xagloo.com',
  'xemaps.com',
  'xents.com',
  'xmaily.com',
  'xoxy.net',
  'yep.it',
  'yogamaven.com',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'yourdomain.com',
  'ypmail.webarnak.fr.eu.org',
  'yuurok.com',
  'zehnminutenmail.de',
  'zippymail.info',
  'zoaxe.com',
  'zoemail.org',
]);

/**
 * Known reserved / non-routable / test domains that always bounce in production.
 */
export const RESERVED_BOUNCE_DOMAINS: ReadonlySet<string> = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'test.com',
  'test.org',
  'test.net',
  'invalid',
  'localhost',
  'localhost.localdomain',
  'local',
  'domain.com',
  'email.com',
  'none.com',
  'noemail.com',
  'fake.com',
]);

/**
 * Common consumer email domain typos that frequently cause hard bounces.
 */
export const COMMON_DOMAIN_TYPOS: Readonly<Record<string, string>> = {
  'gmial.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gimail.com': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yahoo.co': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'yaoo.com': 'yahoo.com',
  'hotmial.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmail.co': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'hotmaill.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outloo.com': 'outlook.com',
  'outlook.co': 'outlook.com',
  'outlook.con': 'outlook.com',
  'outllok.com': 'outlook.com',
  'icloud.co': 'icloud.com',
  'icloud.con': 'icloud.com',
  'icoud.com': 'icloud.com',
  'iclould.com': 'icloud.com',
  'protonmial.com': 'protonmail.com',
  'protonmal.com': 'protonmail.com',
  'aol.con': 'aol.com',
  'live.con': 'live.com',
};

/**
 * Major trusted mail providers that do not need live MX lookups during pre-dispatch checks.
 */
export const WELL_KNOWN_VALID_MX_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'zoho.com',
  'fastmail.com',
  'gmx.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
]);

const SUPPRESSED_STATUSES: ReadonlySet<string> = new Set([
  'unsubscribed',
  'bounced',
  'complained',
]);

export interface EmailSyntaxValidationResult {
  valid: boolean;
  normalized: string;
  localPart: string;
  domain: string;
  reason?: string;
}

/**
 * Performs strict RFC-style email syntax verification and reports the exact syntax issue.
 */
export function checkEmailSyntax(rawEmail: string): EmailSyntaxValidationResult {
  const raw = String(rawEmail ?? '').trim();
  const normalized = raw.toLowerCase();

  if (!raw) {
    return {
      valid: false,
      normalized: '',
      localPart: '',
      domain: '',
      reason: 'Email address is empty',
    };
  }

  if (raw.length > 254) {
    return {
      valid: false,
      normalized,
      localPart: '',
      domain: '',
      reason: 'Email exceeds maximum length of 254 characters',
    };
  }

  if (/[\s\u0000-\u001f\u007f]/.test(raw)) {
    return {
      valid: false,
      normalized,
      localPart: '',
      domain: '',
      reason: 'Email contains whitespace or control characters',
    };
  }

  const parts = normalized.split('@');
  if (parts.length !== 2) {
    return {
      valid: false,
      normalized,
      localPart: parts[0] ?? '',
      domain: parts[1] ?? '',
      reason: parts.length < 2 ? 'Missing "@" symbol' : 'Multiple "@" symbols found',
    };
  }

  const [localPart, domain] = parts;

  if (!localPart || localPart.length > 64) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: !localPart
        ? 'Missing username before "@"'
        : 'Local part exceeds 64 characters',
    };
  }

  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: 'Local part has leading, trailing, or consecutive dots',
    };
  }

  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(localPart)) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: 'Local part contains invalid characters',
    };
  }

  if (!domain || domain.length > 253) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: !domain ? 'Missing domain after "@"' : 'Domain exceeds 253 characters',
    };
  }

  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: 'Domain has leading, trailing, or consecutive dots',
    };
  }

  if (!domain.includes('.')) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: 'Domain is missing a top-level extension (e.g. .com)',
    };
  }

  const labels = domain.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) {
      return {
        valid: false,
        normalized,
        localPart,
        domain,
        reason: 'Domain contains an empty or oversized label',
      };
    }
    if (label.startsWith('-') || label.endsWith('-')) {
      return {
        valid: false,
        normalized,
        localPart,
        domain,
        reason: 'Domain label cannot start or end with a hyphen',
      };
    }
    if (!/^[a-z0-9-]+$/i.test(label)) {
      return {
        valid: false,
        normalized,
        localPart,
        domain,
        reason: 'Domain contains invalid characters',
      };
    }
  }

  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/i.test(tld)) {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: `Invalid top-level domain ".${tld}"`,
    };
  }

  if (tld === 'invalid' || tld === 'local' || tld === 'localhost') {
    return {
      valid: false,
      normalized,
      localPart,
      domain,
      reason: `Non-routable top-level domain ".${tld}"`,
    };
  }

  return {
    valid: true,
    normalized,
    localPart,
    domain,
  };
}

/**
 * Checks whether a domain (or any parent domain of a subdomain) belongs to the disposable/burner provider list.
 */
export function isDisposableDomain(domainOrEmail: string): {
  isDisposable: boolean;
  matchedDomain?: string;
} {
  const cleaned = String(domainOrEmail ?? '').trim().toLowerCase();
  const domain = cleaned.includes('@') ? cleaned.split('@').pop() || '' : cleaned;
  if (!domain) return { isDisposable: false };

  const labels = domain.split('.').filter(Boolean);
  for (let i = 0; i < labels.length - 1; i += 1) {
    const candidate = labels.slice(i).join('.');
    if (DISPOSABLE_EMAIL_DOMAINS.has(candidate)) {
      return { isDisposable: true, matchedDomain: candidate };
    }
  }
  return { isDisposable: false };
}

/**
 * Checks whether a domain is a reserved/test non-routable bounce domain.
 */
export function isReservedBounceDomain(domain: string): boolean {
  const cleaned = String(domain ?? '').trim().toLowerCase();
  if (!cleaned) return false;
  if (RESERVED_BOUNCE_DOMAINS.has(cleaned)) return true;
  const labels = cleaned.split('.').filter(Boolean);
  for (let i = 1; i < labels.length - 1; i += 1) {
    const parent = labels.slice(i).join('.');
    if (RESERVED_BOUNCE_DOMAINS.has(parent)) return true;
  }
  return false;
}

/**
 * Normalizes a single blacklist entry (exact email or domain / @domain).
 */
export function normalizeBlacklistPattern(raw: string): {
  valid: boolean;
  pattern: string;
  matchType: EmailBlacklistMatchType;
  error?: string;
} {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[*]+@/, '@')
    .replace(/^mailto:/, '');

  if (!cleaned) {
    return { valid: false, pattern: '', matchType: 'email', error: 'Empty blacklist entry' };
  }

  // Domain entry like "@bad-domain.com" or "bad-domain.com"
  if (cleaned.startsWith('@')) {
    const domain = cleaned.slice(1).replace(/^\.+/, '');
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) {
      return { valid: false, pattern: cleaned, matchType: 'domain', error: `Invalid domain "${raw}"` };
    }
    return { valid: true, pattern: domain, matchType: 'domain' };
  }

  if (cleaned.includes('@')) {
    const syntax = checkEmailSyntax(cleaned);
    if (!syntax.valid) {
      return {
        valid: false,
        pattern: cleaned,
        matchType: 'email',
        error: syntax.reason || `Invalid email "${raw}"`,
      };
    }
    return { valid: true, pattern: syntax.normalized, matchType: 'email' };
  }

  // Bare domain without "@"
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned)) {
    return { valid: true, pattern: cleaned, matchType: 'domain' };
  }

  return {
    valid: false,
    pattern: cleaned,
    matchType: 'email',
    error: `Unrecognized email or domain "${raw}"`,
  };
}

/**
 * Parses single or multi-line / comma-separated blacklist entries into deduplicated valid items and invalid strings.
 */
export function parseBlacklistInput(rawInput: string): {
  valid: Array<{ pattern: string; matchType: EmailBlacklistMatchType }>;
  invalid: Array<{ raw: string; error: string }>;
} {
  const tokens = String(rawInput ?? '')
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const valid: Array<{ pattern: string; matchType: EmailBlacklistMatchType }> = [];
  const invalid: Array<{ raw: string; error: string }> = [];

  for (const token of tokens) {
    const parsed = normalizeBlacklistPattern(token);
    if (!parsed.valid) {
      invalid.push({ raw: token, error: parsed.error || 'Invalid entry' });
      continue;
    }
    const key = `${parsed.matchType}:${parsed.pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push({ pattern: parsed.pattern, matchType: parsed.matchType });
  }

  return { valid, invalid };
}

export interface BlacklistIndex {
  emails: Map<string, EmailBlacklistEntry>;
  domains: Map<string, EmailBlacklistEntry>;
}

export function buildBlacklistIndex(entries: EmailBlacklistEntry[]): BlacklistIndex {
  const emails = new Map<string, EmailBlacklistEntry>();
  const domains = new Map<string, EmailBlacklistEntry>();

  for (const entry of entries) {
    const pattern = String(entry.pattern ?? '').trim().toLowerCase().replace(/^@/, '');
    if (!pattern) continue;
    if (entry.matchType === 'domain' || !pattern.includes('@')) {
      domains.set(pattern, entry);
    } else {
      emails.set(pattern, entry);
    }
  }

  return { emails, domains };
}

export function matchBlacklistEntry(
  normalizedEmail: string,
  domain: string,
  index: BlacklistIndex
): EmailBlacklistEntry | null {
  const exact = index.emails.get(normalizedEmail);
  if (exact) return exact;

  if (!domain) return null;
  const labels = domain.split('.').filter(Boolean);
  for (let i = 0; i < labels.length - 1; i += 1) {
    const candidate = labels.slice(i).join('.');
    const matchedDomain = index.domains.get(candidate);
    if (matchedDomain) return matchedDomain;
  }
  return null;
}

export interface MxCheckResult {
  domain: string;
  hasMx: boolean;
  records?: string[];
  error?: string;
}

export interface PreDispatchRecipientInput {
  id: string;
  email: string;
  name?: string;
  status?: string;
  tags?: string[];
}

/**
 * Evaluates a single recipient against syntax, blacklist, disposable domains, bounce-prone reserved domains,
 * optional MX verification results, suppressed status, and common domain typos.
 */
export function evaluateSingleRecipientPreDispatch(
  recipient: PreDispatchRecipientInput,
  blacklistIndex: BlacklistIndex,
  mxResults?: Map<string, MxCheckResult>
): PreDispatchFlaggedItem | null {
  const rawEmail = String(recipient.email ?? '').trim();
  const normalizedEmail = rawEmail.toLowerCase();
  const syntax = checkEmailSyntax(rawEmail);
  const domain =
    syntax.domain ||
    (normalizedEmail.includes('@') ? normalizedEmail.split('@').pop() || '' : '');

  const categories: PreDispatchFlagCategory[] = [];
  const reasons: string[] = [];
  let severity: 'block' | 'warn' = 'warn';
  let suggestedFix: string | undefined;

  if (recipient.status && SUPPRESSED_STATUSES.has(recipient.status)) {
    categories.push('suppressed_status');
    reasons.push(`Subscriber status is "${recipient.status}"`);
    severity = 'block';
  }

  if (!syntax.valid) {
    categories.push('invalid_syntax');
    reasons.push(syntax.reason || 'Invalid email address syntax');
    severity = 'block';
  }

  // Always check blacklist even if syntax is malformed (for exact matches)
  const blMatch = matchBlacklistEntry(normalizedEmail, domain, blacklistIndex);
  if (blMatch) {
    categories.push('blacklisted');
    const detail = blMatch.reason ? ` (${blMatch.reason})` : '';
    reasons.push(
      blMatch.matchType === 'domain'
        ? `Blacklisted domain "@${blMatch.pattern}"${detail}`
        : `Blacklisted email address${detail}`
    );
    severity = 'block';
  }

  if (domain) {
    const disp = isDisposableDomain(domain);
    if (disp.isDisposable) {
      categories.push('disposable_domain');
      reasons.push(`Disposable / temporary email provider (${disp.matchedDomain})`);
      severity = 'block';
    } else if (isReservedBounceDomain(domain)) {
      categories.push('no_mx_record');
      reasons.push(`Reserved / non-routable test domain (${domain}) will bounce`);
      severity = 'block';
    } else if (mxResults && mxResults.has(domain)) {
      const mx = mxResults.get(domain);
      if (mx && !mx.hasMx) {
        categories.push('no_mx_record');
        reasons.push(
          mx.error
            ? `Domain "${domain}" failed MX lookup (${mx.error})`
            : `Domain "${domain}" has no MX mail server records (high bounce risk)`
        );
        severity = 'block';
      }
    }

    const typoFix = COMMON_DOMAIN_TYPOS[domain];
    if (typoFix && syntax.localPart) {
      categories.push('domain_typo');
      suggestedFix = `${syntax.localPart}@${typoFix}`;
      reasons.push(`Likely domain typo ("${domain}" -> "${typoFix}")`);
    }
  }

  if (categories.length === 0) return null;

  const waveTag =
    (recipient.tags ?? []).find((t) => /^wave[-_\s]?\d+/i.test(t)) ||
    (recipient.tags ?? [])[0] ||
    '';

  return {
    subscriberId: recipient.id,
    email: rawEmail,
    name: String(recipient.name ?? ''),
    waveTag,
    categories,
    severity,
    reasons,
    ...(suggestedFix ? { suggestedFix } : {}),
  };
}

/**
 * Evaluates a batch of recipients and returns full pre-dispatch spam & bounce report.
 */
export function evaluateRecipientsPreDispatch(input: {
  recipients: PreDispatchRecipientInput[];
  blacklist: EmailBlacklistEntry[];
  audienceTag?: string;
  mxResults?: Map<string, MxCheckResult>;
  mxChecked?: boolean;
  contentSpamScore?: number;
  contentSpamStatus?: 'pass' | 'warn' | 'fail';
}): PreDispatchCheckReport {
  const blacklistIndex = buildBlacklistIndex(input.blacklist);
  const counts: PreDispatchCheckCounts = {
    invalidSyntax: 0,
    disposableDomain: 0,
    blacklisted: 0,
    noMxRecord: 0,
    suppressedStatus: 0,
    domainTypo: 0,
  };

  const flaggedItems: PreDispatchFlaggedItem[] = [];
  const cleanRecipientIds: string[] = [];
  const blockedRecipientIds: string[] = [];
  let blockedCount = 0;
  let warningCount = 0;

  for (const recipient of input.recipients) {
    const flagged = evaluateSingleRecipientPreDispatch(
      recipient,
      blacklistIndex,
      input.mxResults
    );
    if (!flagged) {
      cleanRecipientIds.push(recipient.id);
      continue;
    }

    flaggedItems.push(flagged);
    for (const cat of flagged.categories) {
      if (cat === 'invalid_syntax') counts.invalidSyntax += 1;
      else if (cat === 'disposable_domain') counts.disposableDomain += 1;
      else if (cat === 'blacklisted') counts.blacklisted += 1;
      else if (cat === 'no_mx_record') counts.noMxRecord += 1;
      else if (cat === 'suppressed_status') counts.suppressedStatus += 1;
      else if (cat === 'domain_typo') counts.domainTypo += 1;
    }

    if (flagged.severity === 'block') {
      blockedCount += 1;
      blockedRecipientIds.push(recipient.id);
    } else {
      warningCount += 1;
      // Warnings (like potential domain typo) do not hard-block unless user suppresses them
      cleanRecipientIds.push(recipient.id);
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    audienceTag: input.audienceTag || '',
    totalScanned: input.recipients.length,
    cleanCount: input.recipients.length - blockedCount,
    flaggedCount: flaggedItems.length,
    blockedCount,
    warningCount,
    counts,
    mxChecked: Boolean(input.mxChecked),
    mxDomainsChecked: input.mxResults ? input.mxResults.size : 0,
    flaggedItems,
    cleanRecipientIds,
    blockedRecipientIds,
    ...(typeof input.contentSpamScore === 'number'
      ? { contentSpamScore: input.contentSpamScore }
      : {}),
    ...(input.contentSpamStatus ? { contentSpamStatus: input.contentSpamStatus } : {}),
  };
}

/**
 * Extracts unique non-major, syntactically valid domains from recipients for optional live DNS MX verification.
 */
export function extractDomainsForMxLookup(
  recipients: PreDispatchRecipientInput[],
  maxDomains = 40
): string[] {
  const unique = new Set<string>();
  for (const r of recipients) {
    const syntax = checkEmailSyntax(r.email);
    if (!syntax.valid) continue;
    const domain = syntax.domain;
    if (
      WELL_KNOWN_VALID_MX_DOMAINS.has(domain) ||
      isDisposableDomain(domain).isDisposable ||
      isReservedBounceDomain(domain)
    ) {
      continue;
    }
    unique.add(domain);
    if (unique.size >= maxDomains) break;
  }
  return Array.from(unique);
}

/**
 * Formats a concise human-readable reason string for a blocked recipient.
 */
export function formatPreDispatchBlockReason(item: PreDispatchFlaggedItem): string {
  return `Blocked by pre-dispatch check: ${item.reasons.join('; ')}`;
}

/**
 * Filters active subscribers for an optional audience tag.
 */
export function filterAudienceSubscribers(
  subscribers: NewsletterSubscriberRecord[],
  audienceTag: string
): NewsletterSubscriberRecord[] {
  const cleanTag = String(audienceTag ?? '').trim().toLowerCase();
  return subscribers.filter((s) => {
    if (s.status !== 'subscribed') return false;
    if (cleanTag && !(s.tags ?? []).some((t) => t.toLowerCase() === cleanTag)) return false;
    return true;
  });
}

function escapeCsvCell(value: string): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports flagged pre-dispatch recipients to RFC-4180 CSV for offline hygiene or auditing.
 */
export function buildFlaggedRecipientsCsv(items: PreDispatchFlaggedItem[]): string {
  const header = [
    'Email',
    'Name',
    'Wave Tag',
    'Severity',
    'Flags',
    'Reasons',
    'Suggested Fix',
  ].join(',');
  const rows = items.map((item) =>
    [
      escapeCsvCell(item.email),
      escapeCsvCell(item.name),
      escapeCsvCell(item.waveTag),
      escapeCsvCell(item.severity),
      escapeCsvCell(item.categories.join('; ')),
      escapeCsvCell(item.reasons.join(' | ')),
      escapeCsvCell(item.suggestedFix || ''),
    ].join(',')
  );
  return [header, ...rows].join('\r\n');
}
