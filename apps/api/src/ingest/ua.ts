// UA reduction (V-06, ADR-008): bowser (MIT) for family/major/os/device, isbot (Unlicense) + own empty-UA rule.
// The raw UA string is used only here, in memory, and never stored or logged.
import Bowser from 'bowser';
import { isbot } from 'isbot';

export interface UaInfo {
  browser: string | null;
  browser_major: number | null;
  os: string | null;
  device_type: 'desktop' | 'mobile' | 'tablet' | 'other' | 'unknown';
  is_bot: boolean;
  bot_reason: 'ua' | 'ua_missing' | null;
}

const slug = (s: string | undefined) => (s ? s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || null : null);

export function classifyUa(ua: string | undefined): UaInfo {
  if (!ua || !ua.trim()) {
    return { browser: null, browser_major: null, os: null, device_type: 'unknown', is_bot: true, bot_reason: 'ua_missing' };
  }
  const p = Bowser.parse(ua);
  const major = p.browser.version ? Number.parseInt(p.browser.version, 10) : NaN;
  const t = p.platform.type;
  const device_type = t === 'desktop' || t === 'mobile' || t === 'tablet' ? t : t ? 'other' : 'unknown';
  const bot = isbot(ua);
  return {
    browser: slug(p.browser.name),
    browser_major: Number.isFinite(major) ? major : null,
    os: slug(p.os.name),
    device_type,
    is_bot: bot,
    bot_reason: bot ? 'ua' : null,
  };
}
