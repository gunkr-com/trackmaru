// U-UA (V-06): bowser reduction + isbot + own empty-UA rule. The raw UA is never returned.
import { describe, expect, it } from 'vitest';
import { classifyUa } from './ua.ts';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1)'; // same UA as frozen FX-08 (no domain literal, FX-11)
const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/142.0.0.0 Safari/537.36';

describe('classifyUa', () => {
  it('reduces a desktop Chrome UA to family/major/os/device', () => {
    expect(classifyUa(CHROME_MAC)).toEqual({
      browser: 'chrome', browser_major: 142, os: 'macos', device_type: 'desktop', is_bot: false, bot_reason: null,
    });
  });
  it('classifies a phone as mobile', () => {
    expect(classifyUa(IPHONE)).toMatchObject({ browser: 'safari', os: 'ios', device_type: 'mobile', is_bot: false });
  });
  it('flags Googlebot and HeadlessChrome as bots (reason ua)', () => {
    expect(classifyUa(GOOGLEBOT)).toMatchObject({ is_bot: true, bot_reason: 'ua' });
    expect(classifyUa(HEADLESS)).toMatchObject({ is_bot: true, bot_reason: 'ua' });
  });
  it('flags empty or missing UA as bot (reason ua_missing) because isbot("") is false', () => {
    expect(classifyUa('')).toMatchObject({ is_bot: true, bot_reason: 'ua_missing', browser: null, device_type: 'unknown' });
    expect(classifyUa(undefined)).toMatchObject({ is_bot: true, bot_reason: 'ua_missing' });
  });
  it('returns no field that contains the raw UA', () => {
    const out = JSON.stringify(classifyUa(CHROME_MAC));
    expect(out).not.toContain('Mozilla');
    expect(out).not.toContain('KHTML');
  });
});
