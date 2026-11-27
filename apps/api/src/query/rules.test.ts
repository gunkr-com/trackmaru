// Goal and path rules evaluated at query time (admin-api.md GoalRule / PathRules, ADR-015 Q6). Pure.
import { describe, expect, it } from 'vitest';
import { applyPathRules, matchGoal, matchPathPattern, type RuleEvent } from './rules.ts';

const click = (props: Record<string, unknown>, path = '/'): RuleEvent => ({ type: 'click', path, props });
const pv = (path: string): RuleEvent => ({ type: 'pageview', path, props: {} });

describe('matchPathPattern (":name" = one non-empty segment, trailing "*" = the rest)', () => {
  it.each([
    ['/order/:id', '/order/123', true],
    ['/order/:id', '/order/', false],
    ['/order/:id', '/order/1/2', false],
    ['/blog/*', '/blog/a/b', true],
    ['/blog/*', '/blog/', true],
    ['/blog/*', '/blog', false],
    ['/projects', '/projects', true],
    ['/projects', '/projects/x', false],
    ['/u/:id/*', '/u/7/orders/1', true],
    ['/a.b', '/aXb', false], // regex metacharacters are literal
  ])('%s vs %s → %s', (pattern, path, want) => {
    expect(matchPathPattern(pattern, path)).toBe(want);
  });
});

describe('applyPathRules (first matching normalize rewrites to the pattern text; group on the normalized path)', () => {
  const rules = [
    { kind: 'normalize' as const, pattern: '/order/:id' },
    { kind: 'normalize' as const, pattern: '/order/:other' }, // never reached
    { kind: 'group' as const, name: 'orders', pattern: '/order/*' },
    { kind: 'group' as const, name: 'projects', pattern: '/projects*' },
    { kind: 'group' as const, name: 'late', pattern: '/projects/*' },
  ];
  it('normalize + group', () => {
    expect(applyPathRules(rules, '/order/123')).toEqual({ path: '/order/:id', group: 'orders' });
    expect(applyPathRules(rules, '/projects')).toEqual({ path: '/projects', group: 'projects' });
    expect(applyPathRules(rules, '/projects/x')).toEqual({ path: '/projects/x', group: 'projects' }); // first group wins
    expect(applyPathRules(rules, '/')).toEqual({ path: '/', group: null });
    expect(applyPathRules([], '/a')).toEqual({ path: '/a', group: null });
  });
});

describe('matchGoal', () => {
  it('pageview_path exact / prefix (string prefix, ADR-015 Q6) / pattern', () => {
    expect(matchGoal({ type: 'pageview_path', match: 'exact', value: '/projects' }, pv('/projects'))).toBe(true);
    expect(matchGoal({ type: 'pageview_path', match: 'exact', value: '/projects' }, pv('/projects/1'))).toBe(false);
    expect(matchGoal({ type: 'pageview_path', match: 'prefix', value: '/projects' }, pv('/projectsx'))).toBe(true);
    expect(matchGoal({ type: 'pageview_path', match: 'pattern', value: '/projects/*' }, pv('/projects'))).toBe(false);
    expect(matchGoal({ type: 'pageview_path', match: 'prefix', value: '/' }, click({ kind: 'outbound', host: 'a.example' }))).toBe(false);
  });
  it('click: every present matcher must match (AND); dpath "*" = prefix; host exact (no subdomains)', () => {
    const resume = { type: 'click' as const, kind: 'download' as const, dpath: '/files/resume*' };
    expect(matchGoal(resume, click({ kind: 'download', dpath: '/files/resume.pdf', ext: 'pdf', section: 'list' }))).toBe(true);
    expect(matchGoal(resume, click({ kind: 'download', dpath: '/files/cv.pdf' }))).toBe(false);
    expect(matchGoal(resume, click({ kind: 'outbound', host: 'files.example' }))).toBe(false);
    expect(matchGoal({ type: 'click', dpath: '/files/a.pdf' }, click({ kind: 'download', dpath: '/files/a.pdfx' }))).toBe(false);
    const soc = { type: 'click' as const, kind: 'outbound' as const, host: 'social.example' };
    expect(matchGoal(soc, click({ kind: 'outbound', host: 'social.example', section: 'contact' }))).toBe(true);
    expect(matchGoal(soc, click({ kind: 'outbound', host: 'www.social.example' }))).toBe(false);
    expect(matchGoal({ type: 'click', scheme: 'mailto' }, click({ kind: 'contact', scheme: 'mailto' }))).toBe(true);
    expect(matchGoal({ type: 'click', section: 'tall' }, click({ kind: 'tagged', label: 'cta' }))).toBe(false);
  });
  it('I-GOAL-04: an outbound link carrying a label matches both the host goal and the label goal', () => {
    const e = click({ kind: 'outbound', host: 'social.example', label: 'insta' });
    expect(matchGoal({ type: 'click', kind: 'outbound', host: 'social.example' }, e)).toBe(true);
    expect(matchGoal({ type: 'click', label: 'insta' }, e)).toBe(true);
    expect(matchGoal({ type: 'click', kind: 'tagged', label: 'insta' }, e)).toBe(false); // kind is still outbound
  });
  it('form: stage + optional form label', () => {
    const e: RuleEvent = { type: 'form', path: '/', props: { stage: 'success', form: 'contact' } };
    expect(matchGoal({ type: 'form', stage: 'success' }, e)).toBe(true);
    expect(matchGoal({ type: 'form', stage: 'success', form: 'contact' }, e)).toBe(true);
    expect(matchGoal({ type: 'form', stage: 'submit' }, e)).toBe(false);
    expect(matchGoal({ type: 'form', stage: 'success', form: 'other' }, e)).toBe(false);
  });
  it('custom: name + optional attrs, compared with the stored (registered-only) attrs', () => {
    const e: RuleEvent = { type: 'custom', path: '/', props: { name: 'signup', interactive: true, attrs: { plan: 'basic', n: 2, ok: true } } };
    expect(matchGoal({ type: 'custom', name: 'signup' }, e)).toBe(true);
    expect(matchGoal({ type: 'custom', name: 'signup', attrs: { plan: 'basic', n: 2, ok: true } }, e)).toBe(true);
    expect(matchGoal({ type: 'custom', name: 'signup', attrs: { plan: 'pro' } }, e)).toBe(false);
    expect(matchGoal({ type: 'custom', name: 'signup', attrs: { email: 'x' } }, e)).toBe(false); // unregistered keys are never stored
    expect(matchGoal({ type: 'custom', name: 'other' }, e)).toBe(false);
  });
});
