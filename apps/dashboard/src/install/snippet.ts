// Install snippets built from SiteDetail (contracts/sdk-api.md §1·§2). The stub body is the SDK build
// artifact inserted verbatim between the tags, so its published CSP sha256 stays valid.
import type { SiteDetail, SiteKey } from '@trackmaru/contracts/admin';
import type { SdkConfig } from '@trackmaru/contracts/query';
import type { StubArtifact } from './stub-artifact.ts';

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function activeKey(site: SiteDetail): SiteKey | null {
  return site.keys.find((k) => k.active) ?? null;
}

function dataAttributes(site: SiteDetail, apiOrigin: string): string {
  const key = activeKey(site);
  if (!key) throw new Error('활성 키가 없습니다.');
  const attrs: Array<[string, string]> = [
    ['data-key', key.public_key],
    ['data-storage-id', site.site_id],
    ['data-api', apiOrigin],
  ];
  if (site.settings.respect_signals === false) attrs.push(['data-respect-signals', 'false']);
  if (site.settings.query_allow.length > 0) attrs.push(['data-query-allow', site.settings.query_allow.join(',')]);
  return attrs.map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ');
}

export function buildInlineSnippet(site: SiteDetail, stub: Pick<StubArtifact, 'code'>, apiOrigin: string): string {
  return `<script ${dataAttributes(site, apiOrigin)}>${stub.code}</script>`;
}

export function buildFileSnippet(site: SiteDetail, src: string, apiOrigin: string): string {
  return `<script src="${escapeAttr(src)}" ${dataAttributes(site, apiOrigin)}></script>`;
}

export function cspSource(stub: Pick<StubArtifact, 'integrity'>): string {
  return `'${stub.integrity}'`;
}

export function consentLines(): { grant: string; deny: string } {
  return { grant: "trackmaru('consent', 'granted');", deny: "trackmaru('consent', 'denied');" };
}

export function esmConfig(site: SiteDetail, apiOrigin: string): SdkConfig {
  const key = activeKey(site);
  if (!key) throw new Error('활성 키가 없습니다.');
  const config: SdkConfig = { key: key.public_key, storageId: site.site_id, api: apiOrigin, respectSignals: site.settings.respect_signals };
  if (site.settings.query_allow.length > 0) config.queryAllow = [...site.settings.query_allow];
  return config;
}
