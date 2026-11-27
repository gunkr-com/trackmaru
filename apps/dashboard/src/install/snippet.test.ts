import { describe, expect, it } from 'vitest';
import { ex, FAKE_STUB, SITE_ID } from '../test-support/examples.ts';
import { activeKey, buildFileSnippet, buildInlineSnippet, consentLines, cspSource, esmConfig } from './snippet.ts';

const API = 'http://localhost:8787';

describe('buildInlineSnippet (sdk-api.md §1·§2; stub code inserted verbatim)', () => {
  it('uses SiteDetail: data-key = active public key, data-storage-id = site_id, data-api always set', () => {
    const html = buildInlineSnippet(ex.siteDetail(), FAKE_STUB, API);
    expect(html).toBe(
      `<script data-key="pk_AbCdEfGhIjKlMnOpQrStUvWx" data-storage-id="${SITE_ID}" data-api="${API}">${FAKE_STUB.code}</script>`,
    );
  });

  it('puts the stub code between the tags with no whitespace (CSP hash covers the exact body)', () => {
    const html = buildInlineSnippet(ex.siteDetail(), FAKE_STUB, API);
    const body = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</script>'));
    expect(body).toBe(FAKE_STUB.code);
    expect(html).not.toMatch(/type=/);
  });

  it('respect_signals false → data-respect-signals="false"; true → omitted', () => {
    const site = ex.siteDetail();
    site.settings.respect_signals = false;
    expect(buildInlineSnippet(site, FAKE_STUB, API)).toContain(' data-respect-signals="false"');
    site.settings.respect_signals = true;
    expect(buildInlineSnippet(site, FAKE_STUB, API)).not.toContain('data-respect-signals');
  });

  it('query_allow → comma separated data-query-allow, omitted when empty', () => {
    const site = ex.siteDetail();
    site.settings.query_allow = ['lang', 'ref_id'];
    expect(buildInlineSnippet(site, FAKE_STUB, API)).toContain(' data-query-allow="lang,ref_id"');
  });

  it('escapes attribute values', () => {
    expect(buildInlineSnippet(ex.siteDetail(), FAKE_STUB, 'http://a"b<c')).toContain('data-api="http://a&quot;b&lt;c"');
  });

  it('after key rotation only data-key changes; data-storage-id stays the site UUID', () => {
    const before = buildInlineSnippet(ex.siteDetail(), FAKE_STUB, API);
    const rotated = ex.siteDetail();
    rotated.keys = [{ ...rotated.keys[0]!, key_id: '00000000-0000-4000-8000-000000000501', public_key: 'pk_ZyXwVuTsRqPoNmLkJiHgFeDc' }];
    const after = buildInlineSnippet(rotated, FAKE_STUB, API);
    expect(after.replace('pk_ZyXwVuTsRqPoNmLkJiHgFeDc', 'pk_AbCdEfGhIjKlMnOpQrStUvWx')).toBe(before);
    expect(after).toContain(`data-storage-id="${SITE_ID}"`);
  });

  it('never puts storage id into anything sent: only data-* attributes, no URL with it', () => {
    const html = buildInlineSnippet(ex.siteDetail(), FAKE_STUB, API);
    expect(html.match(new RegExp(SITE_ID, 'g'))).toHaveLength(1);
  });
});

describe('activeKey', () => {
  it('returns the active key or null when the site has none', () => {
    expect(activeKey(ex.siteDetail())?.public_key).toBe('pk_AbCdEfGhIjKlMnOpQrStUvWx');
    const site = ex.siteDetail();
    site.keys = [];
    expect(activeKey(site)).toBeNull();
    expect(() => buildInlineSnippet(site, FAKE_STUB, API)).toThrow(/활성 키/);
  });
});

describe('same-origin file snippet (CSP path 2)', () => {
  it('uses src without async/defer and the same data-* attributes', () => {
    const html = buildFileSnippet(ex.siteDetail(), '/trackmaru-stub.js', API);
    expect(html).toBe(
      `<script src="/trackmaru-stub.js" data-key="pk_AbCdEfGhIjKlMnOpQrStUvWx" data-storage-id="${SITE_ID}" data-api="${API}"></script>`,
    );
  });
});

describe('cspSource / consentLines / esmConfig', () => {
  it('cspSource quotes the published integrity for script-src', () => {
    expect(cspSource(FAKE_STUB)).toBe(`'${FAKE_STUB.integrity}'`);
  });
  it('consent lines call the queue command only (no load function)', () => {
    expect(consentLines()).toEqual({ grant: "trackmaru('consent', 'granted');", deny: "trackmaru('consent', 'denied');" });
  });
  it('esmConfig follows SdkConfig (storageId required, respectSignals carried)', () => {
    expect(esmConfig(ex.siteDetail(), API)).toEqual({
      key: 'pk_AbCdEfGhIjKlMnOpQrStUvWx',
      storageId: SITE_ID,
      api: API,
      respectSignals: true,
    });
  });
});
