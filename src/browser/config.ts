import os from 'node:os';
import path from 'node:path';

export const DOMAIN = process.env.VERDANZE_DOMAIN?.trim() || 'www.tokopedia.com';

export const BASE_URL = `https://${DOMAIN}`;

// Tokopedia is a single-region storefront, so locale, timezone, and currency
// are fixed Indonesian defaults. `VERDANZE_LOCALE` / `VERDANZE_TIMEZONE`
// override either one; anything that is not a Tokopedia domain is rejected.
interface Region {
  locale: string;
  timezone: string;
  currency: string;
}

const TOKOPEDIA_REGION: Region = { locale: 'id-ID', timezone: 'Asia/Jakarta', currency: 'IDR' };

/** The Tokopedia region for a Tokopedia domain. Anything else is rejected. */
export function regionFor(domain: string): Region {
  if (!domain.endsWith('tokopedia.com')) {
    throw new Error(
      `Unsupported VERDANZE_DOMAIN "${domain}". Tokopedia is served from tokopedia.com (e.g. www.tokopedia.com).`,
    );
  }
  return TOKOPEDIA_REGION;
}

/** `raw` canonicalised, or `fallback` when unset. An invalid tag throws: it would make every number format throw later anyway. */
export function localeFrom(raw: string | undefined, fallback: string): string {
  if (!raw?.trim()) return fallback;
  try {
    return Intl.getCanonicalLocales(raw.trim())[0] ?? fallback;
  } catch {
    throw new Error(
      `VERDANZE_LOCALE "${raw}" is not a valid locale tag (write it like ${fallback}).`,
    );
  }
}

function timezoneFrom(raw: string | undefined, fallback: string): string {
  const tz = raw?.trim() || fallback;
  try {
    Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    throw new Error(`VERDANZE_TIMEZONE "${tz}" is not a valid timezone (write it like ${fallback}).`);
  }
}

const region = regionFor(DOMAIN);

export const LOCALE = localeFrom(process.env.VERDANZE_LOCALE, region.locale);

export const TIMEZONE = timezoneFrom(process.env.VERDANZE_TIMEZONE, region.timezone);

export const CURRENCY = region.currency;

export const PROFILE_DIR =
  process.env.VERDANZE_PROFILE_DIR || path.join(os.homedir(), '.verdanze', 'firefox-profile');

// The browser always runs on Camoucat's virtual display: a headed browser
// inside its own Xvfb display with no physical window and no plain-headless
// detection tell. There is no mode to switch and no fallback: if Xvfb is
// missing, `doctor` says to install it and the launch fails loudly.

// Verbose logging is opt-in: only an explicit "true" enables it, so an unset,
// empty or malformed DEBUG leaves it off. Resolved once, and exported so every
// caller shares one definition of "is debugging on" rather than re-reading env.
export const DEBUG = process.env.DEBUG === 'true';

export function debug(msg: string): void {
  if (DEBUG) process.stderr.write(`[verdanze] ${msg}\n`);
}

// No user_agent/viewport overrides: Camoucat draws a coherent fingerprint
// (UA, screen, GPU, fonts, voices) per launch, and a hand-set value would
// contradict it. The rest of the fully-featured preset is Camoucat's own
// defaults, deliberately left alone: the bundled uBlock addon, WebRTC IP
// spoofing, host media features, and the managed pinned browser build.
// `geoip: false` keeps locale/timezone pinned to the Tokopedia region above
// instead of deriving them from this host's public IP.
// `canvas_noise: false` keeps stock canvas/WebGL readback: the auto-cover
// (random readback data whenever the drawn identity claims another OS/GPU)
// only earns a LeakWarning on every launch, and the virtual-display browser
// presents this machine's real canvas regardless.
export function camoOptions(headless: 'virtual' | false) {
  return {
    persistent_context: true as const,
    user_data_dir: PROFILE_DIR,
    headless,
    locale: LOCALE,
    timezoneId: TIMEZONE,
    humanize: true,
    geoip: false,
    canvas_noise: false,
  };
}
