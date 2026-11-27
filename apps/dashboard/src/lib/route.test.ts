import { describe, expect, it } from 'vitest';
import { buildPath, parseRoute, queryOf, safeNext, withQuery } from './route.ts';

const SITE = '00000000-0000-4000-8000-000000000100';

describe('parseRoute', () => {
  it.each([
    ['/', '', { name: 'sites' }],
    ['/sites', '', { name: 'sites' }],
    ['/setup', '', { name: 'setup' }],
    ['/login', '', { name: 'login', next: null }],
    ['/login', '?next=%2Fsites%2F' + SITE + '%2Foverview', { name: 'login', next: `/sites/${SITE}/overview` }],
    [`/sites/${SITE}/install`, '', { name: 'install', siteId: SITE }],
    [`/sites/${SITE}/overview`, '?from=2026-11-14&to=2026-11-20', { name: 'overview', siteId: SITE, from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/overview`, '', { name: 'overview', siteId: SITE, from: null, to: null }],
    ['/sites/not-a-uuid/overview', '', { name: 'notFound' }],
    ['/whatever', '', { name: 'notFound' }],
  ])('%s%s', (path, search, route) => {
    expect(parseRoute(path, search)).toEqual(route);
  });
});

describe('buildPath round-trips', () => {
  it('keeps site and range in the URL (C-02)', () => {
    const route = { name: 'overview', siteId: SITE, from: '2026-11-14', to: '2026-11-20' } as const;
    const path = buildPath(route);
    expect(path).toBe(`/sites/${SITE}/overview?from=2026-11-14&to=2026-11-20`);
    const url = new URL(path, 'http://localhost');
    expect(parseRoute(url.pathname, url.search)).toEqual(route);
  });

  it('builds login with an encoded next', () => {
    expect(buildPath({ name: 'login', next: '/sites' })).toBe('/login?next=%2Fsites');
  });
});

describe('safeNext (no open redirect)', () => {
  it.each([
    ['/sites', '/sites'],
    ['//evil.example/x', null],
    ['https://evil.example', null],
    ['/\\evil.example', null],
    ['sites', null],
    [null, null],
  ])('%s → %s', (input, out) => {
    expect(safeNext(input)).toBe(out);
  });
});

// M2 screens + query state in the URL (C-02, UX: 사이트·날짜·필터는 URL에 유지).
describe('M2 routes', () => {
  const R = '?from=2026-11-14&to=2026-11-20';
  it.each([
    [`/sites/${SITE}/pages`, R, { name: 'pages', siteId: SITE, from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/goals`, R, { name: 'goals', siteId: SITE, from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/sources`, R, { name: 'sources', siteId: SITE, from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/quality`, R, { name: 'quality', siteId: SITE, from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/pages/%2Forder%2F%3Aid`, R, { name: 'page', siteId: SITE, path: '/order/:id', from: '2026-11-14', to: '2026-11-20' }],
    [`/sites/${SITE}/pages/%2F`, '', { name: 'page', siteId: SITE, path: '/', from: null, to: null }],
    [`/sites/${SITE}/goals/new`, '', { name: 'goalNew', siteId: SITE }],
    [`/sites/${SITE}/goals/00000000-0000-4000-8000-000000000700`, '', { name: 'goalEdit', siteId: SITE, goalId: '00000000-0000-4000-8000-000000000700' }],
    [`/sites/${SITE}/settings`, '', { name: 'settings', siteId: SITE }],
    [`/sites/${SITE}/pages/no-leading-slash`, '', { name: 'notFound' }],
    [`/sites/${SITE}/pages/%E0%A4%A`, '', { name: 'notFound' }],
    [`/sites/${SITE}/goals/not-a-uuid`, '', { name: 'notFound' }],
  ])('%s%s', (path, search, route) => {
    expect(parseRoute(path, search)).toEqual(route);
  });

  it('compare, interval and filters round-trip; source "" (direct) survives the URL', () => {
    const route = {
      name: 'overview',
      siteId: SITE,
      from: '2026-11-14',
      to: '2026-11-20',
      compare: true,
      interval: 'hour',
      filters: { path_group: 'blog', source: '', device: 'mobile' },
    } as const;
    const path = buildPath(route);
    expect(path).toBe(`/sites/${SITE}/overview?from=2026-11-14&to=2026-11-20&compare=previous&interval=hour&path_group=blog&source=&device=mobile`);
    const url = new URL(path, 'http://localhost');
    expect(parseRoute(url.pathname, url.search)).toEqual(route);
  });

  it('page detail path is one encoded segment and keeps the query state', () => {
    const path = buildPath({ name: 'page', siteId: SITE, path: '/a b/?x', from: '2026-11-14', to: '2026-11-20', filters: { device: 'desktop' } });
    expect(path).toBe(`/sites/${SITE}/pages/%2Fa%20b%2F%3Fx?from=2026-11-14&to=2026-11-20&device=desktop`);
  });

  it('invalid filter values are dropped, not passed to the API', () => {
    expect(parseRoute(`/sites/${SITE}/sources`, `${R}&device=phone&compare=yes&interval=week&path_group=${'x'.repeat(65)}`)).toEqual({
      name: 'sources',
      siteId: SITE,
      from: '2026-11-14',
      to: '2026-11-20',
    });
  });

  it('goal and settings paths', () => {
    expect(buildPath({ name: 'goalNew', siteId: SITE })).toBe(`/sites/${SITE}/goals/new`);
    expect(buildPath({ name: 'goalEdit', siteId: SITE, goalId: 'g' })).toBe(`/sites/${SITE}/goals/g`);
    expect(buildPath({ name: 'settings', siteId: SITE })).toBe(`/sites/${SITE}/settings`);
  });

  it('queryOf / withQuery carry the shared query state between screens', () => {
    const from = { name: 'pages', siteId: SITE, from: 'a', to: 'b', compare: true, filters: { source: '' } } as const;
    expect(buildPath(withQuery({ name: 'sources', siteId: SITE }, queryOf(from)))).toBe(`/sites/${SITE}/sources?from=a&to=b&compare=previous&source=`);
  });
});
