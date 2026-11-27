import { describe, expect, it } from 'vitest';
import { benchHtml, errorHtml, featureHtml, sectionHeights } from './fixture.ts';

const base = { stub: 'STUB_CODE();', api: 'http://127.0.0.1:9', key: 'pk_AbCdEfGhIjKlMnOpQrStUvWx', storageId: '00000000-0000-4000-8000-000000000100', sections: 200 as const };
const stubTag = (h: string) => h.match(/<script[^>]*data-key[^>]*>/)?.[0] ?? '';

describe('bench fixture (V-13 load shape, harness §2)', () => {
  it('section heights: 300–900 px, every 10th 3000 px (taller than the viewport)', () => {
    const h = sectionHeights(200);
    expect(h).toHaveLength(200);
    expect(h.filter((x) => x === 3000)).toHaveLength(20);
    expect(h[9]).toBe(3000);
    expect(h.every((x) => x === 3000 || (x >= 300 && x < 900))).toBe(true);
  });

  it('renders the requested number of marked sections server-side', () => {
    expect(benchHtml({ ...base, mode: 'D' }).match(/data-tm-section="sec-\d+"/g)).toHaveLength(200);
    expect(benchHtml({ ...base, mode: 'D', sections: 50 }).match(/data-tm-section=/g)).toHaveLength(50);
  });

  it('mode A has no stub at all; B sections off; C auto-detect off; D defaults (contract attributes only)', () => {
    expect(stubTag(benchHtml({ ...base, mode: 'A' }))).toBe('');
    expect(benchHtml({ ...base, mode: 'A' })).not.toContain('STUB_CODE');
    const b = stubTag(benchHtml({ ...base, mode: 'B' }));
    expect(b).toContain('data-sections="off"');
    expect(b).not.toContain('data-auto-detect');
    const c = stubTag(benchHtml({ ...base, mode: 'C' }));
    expect(c).toContain('data-auto-detect="off"');
    expect(c).not.toContain('data-sections');
    const d = stubTag(benchHtml({ ...base, mode: 'D' }));
    expect(d).not.toMatch(/data-sections|data-auto-detect/);
    for (const t of [b, c, d]) expect(t).toContain(`data-key="${base.key}" data-storage-id="${base.storageId}" data-api="${base.api}"`);
  });

  it('the load driver is a host script placed before the stub, and the stub code is inlined unchanged', () => {
    const h = benchHtml({ ...base, mode: 'D' });
    const driver = h.indexOf('__bench');
    expect(driver).toBeGreaterThan(-1);
    expect(h).toContain('})(window, { scrollPx: 40');
    expect(driver).toBeLessThan(h.indexOf('STUB_CODE();'));
    expect(h).toContain('>STUB_CODE();</script>');
  });

  it('load parameters match V-13 (40 px per frame, insert every 250 ms, DOM churn every 20 ms)', () => {
    const h = benchHtml({ ...base, mode: 'A' });
    expect(h).toContain('scrollPx: 40');
    expect(h).toContain('insertEveryMs: 250');
    expect(h).toContain('churnEveryMs: 20');
  });

  it('escapes attribute values', () => {
    expect(stubTag(benchHtml({ ...base, mode: 'D', api: 'http://x/"><b>' }))).toContain('data-api="http://x/&quot;&gt;&lt;b&gt;"');
  });
});

describe('feature page (B: sections off keeps success detection, parent-approved check)', () => {
  it('has a marked section and a visible success marker; mode attributes as in the bench', () => {
    const h = featureHtml({ ...base, mode: 'B' });
    expect(h).toContain('data-tm-section="hero"');
    expect(h).toContain('data-tm-success="contact"');
    expect(stubTag(h)).toContain('data-sections="off"');
    expect(stubTag(featureHtml({ ...base, mode: 'D' }))).not.toContain('data-sections');
  });
});

describe('error-injection page (harness §5)', () => {
  it('has a host button, a host form and the default stub install', () => {
    const h = errorHtml({ ...base, debug: false });
    expect(h).toContain('id="host-btn"');
    expect(h).toContain('id="host-form"');
    expect(stubTag(h)).not.toContain('data-debug');
    expect(stubTag(errorHtml({ ...base, debug: true }))).toContain('data-debug="on"');
  });
});
