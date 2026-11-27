import { describe, expect, it } from 'vitest';
import { check } from './helpers';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = (type: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: U(1), type, ts: 1795716000000, anon: U(2), idp: 'persistent', sess: U(3), page: U(4), seq: 1, path: '/', props, ...extra,
});
const pv = (over: Record<string, unknown> = {}) => base('pageview', { q: {}, ref: null, nav: 'initial', vw: 'md', ...over });
const ev = (e: unknown) => check('events.schema.json', 'Event', e);

describe('valid events', () => {
  it.each([
    ['pageview', pv({ q: { utm_source: 'x' }, ref: 'search.example' })],
    ['engagement', base('engagement', { active_ms: 20000, visible_ms: 40000, scroll_pct: 60, final: true, sections: [{ id: 'hero', seen: true, vis_ms: 8000, act_ms: 6000, max_run_ms: 8000, first_ms: 0 }, { id: 'contact', seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null }] })],
    ['click outbound + label', base('click', { kind: 'outbound', host: 'social.example', label: 'insta_cta', section: 'contact' })],
    ['click download', base('click', { kind: 'download', dpath: '/files/resume.pdf', ext: 'pdf' })],
    ['click contact', base('click', { kind: 'contact', scheme: 'mailto' })],
    ['click tagged', base('click', { kind: 'tagged', label: 'open_modal' })],
    ['form submit', base('form', { stage: 'submit', form: 'inquiry' })],
    ['form success', base('form', { stage: 'success', form: 'inquiry', section: 'contact' })],
    ['custom default interactive', base('custom', { name: 'plan_selected', attrs: { plan: 'basic', seats: 3, annual: true } })],
    ['custom non-interactive', base('custom', { name: 'video.progress', interactive: false, attrs: {} })],
    ['memory id', { ...pv(), idp: 'memory' }],
    // Transport boundary (FX-07n): free-text / unregistered attrs pass transport validation so the server can
    // drop only those attributes (prop_unregistered / prop_invalid) and still accept the event with 202.
    ['custom FX-07(n) attrs pass transport', base('custom', { name: 'signup', attrs: { plan: 'basic', email: 'a@example.com', note: 'call 604-555-0100', ref_code: '6045550100' } })],
  ])('%s is valid', (_n, e) => {
    expect(ev(e)).toEqual([]);
  });
});

describe('invalid events (FX-07 shapes and contract limits)', () => {
  it.each([
    ['site_id field (FX-07e)', { ...pv(), site_id: U(9) }],
    ['unknown prop key', pv({ title: 'Home' })],
    ['non-v4 uuid id', { ...pv(), id: '00000000-0000-1000-8000-000000000001' }],
    ['uppercase uuid', { ...pv(), id: 'abcdef00-0000-4000-8000-00000000000a'.toUpperCase() }],
    ['seq 0', { ...pv(), seq: 0 }],
    ['seq 10001', { ...pv(), seq: 10001 }],
    ['path with query', { ...pv(), path: '/a?email=x' }],
    ['path with fragment', { ...pv(), path: '/a#t' }],
    ['path not absolute', { ...pv(), path: 'a' }],
    ['path too long', { ...pv(), path: '/' + 'a'.repeat(512) }],
    ['query value too long', pv({ q: { utm_source: 'x'.repeat(101) } })],
    ['query too many keys', pv({ q: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`utm_k${i}`, 'v'])) })],
    ['referrer with path', pv({ ref: 'mail.example/inbox' })],
    ['bad nav', pv({ nav: 'prerender' })],
    ['engagement active > 24h', base('engagement', { active_ms: 86400001, visible_ms: 0, scroll_pct: 0, final: false, sections: [] })],
    ['engagement 51 sections', base('engagement', { active_ms: 0, visible_ms: 0, scroll_pct: 0, final: false, sections: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}`, seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null })) })],
    ['section id uppercase', base('engagement', { active_ms: 0, visible_ms: 0, scroll_pct: 0, final: false, sections: [{ id: 'Hero', seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null }] })],
    ['outbound without host', base('click', { kind: 'outbound' })],
    ['download without dpath', base('click', { kind: 'download' })],
    ['contact without scheme', base('click', { kind: 'contact' })],
    ['tagged without label', base('click', { kind: 'tagged' })],
    ['contact with full address', base('click', { kind: 'contact', scheme: 'mailto', host: 'a.example' })],
    ['click text field', base('click', { kind: 'tagged', label: 'x', text: 'Buy now' })],
    ['label with space', base('click', { kind: 'tagged', label: 'buy now' })],
    ['label 9+ digit run', base('click', { kind: 'tagged', label: 'ref_604555010' })],
    ['form bad stage', base('form', { stage: 'error' })],
    ['custom attr string > 100 chars', base('custom', { name: 'x', attrs: { plan: 'a'.repeat(101) } })],
    ['custom 11 attrs', base('custom', { name: 'x', attrs: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 1])) })],
    ['custom attr key uppercase', base('custom', { name: 'x', attrs: { Plan: 'basic' } })],
    ['custom nested object value', base('custom', { name: 'x', attrs: { a: { b: 1 } } })],
    ['type webdriver signal absent from contract', { ...pv(), webdriver: true }],
    ['missing props', (() => { const e: Record<string, unknown> = pv(); delete e.props; return e; })()],
  ])('%s is invalid', (_n, e) => {
    expect(ev(e).length).toBeGreaterThan(0);
  });
});
