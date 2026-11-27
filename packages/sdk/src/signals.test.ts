// constants sdk.signals: GPC = navigator.globalPrivacyControl === true;
// DNT = navigator.doNotTrack === '1' || window.doNotTrack === '1'. Any other value is "off".
import { describe, expect, it } from 'vitest';
import { signalOn } from './signals.ts';

describe('signalOn (T-SIG-01)', () => {
  it('GPC only when exactly true', () => {
    expect(signalOn({ globalPrivacyControl: true }, {})).toBe(true);
    for (const v of [false, 'true', 1, null, undefined]) expect(signalOn({ globalPrivacyControl: v }, {})).toBe(false);
  });
  it("DNT only when exactly '1' on navigator or window", () => {
    expect(signalOn({ doNotTrack: '1' }, {})).toBe(true);
    expect(signalOn({}, { doNotTrack: '1' })).toBe(true);
    for (const v of ['0', 'unspecified', null, 'yes', 1, undefined]) {
      expect(signalOn({ doNotTrack: v }, { doNotTrack: v })).toBe(false);
    }
  });
  it('never throws on hostile getters', () => {
    const nav = Object.defineProperty({}, 'globalPrivacyControl', { get() { throw new Error('x'); } });
    expect(signalOn(nav, {})).toBe(false);
  });
});
