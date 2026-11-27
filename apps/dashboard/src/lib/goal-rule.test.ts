// Goal editor form ↔ contract GoalRule (admin-api.schema.json). Client checks mirror the schema; the server still
// validates and its field errors are shown (C-21).
import { describe, expect, it } from 'vitest';
import { emptyForm, formFromRule, isHost, isSlug, ruleFromForm } from './goal-rule.ts';

describe('field checks (schema patterns)', () => {
  it.each([
    ['contact', true],
    ['hero.cta-1', true],
    ['Has Space', false],
    ['user@x', false],
    ['123456789', false],
    ['a'.repeat(65), false],
  ])('slug %s → %s', (v, ok) => expect(isSlug(v)).toBe(ok));

  it.each([
    ['social.example', true],
    ['Social.Example', false],
    ['https://social.example', false],
    ['social.example/path', false],
  ])('host %s → %s', (v, ok) => expect(isHost(v)).toBe(ok));
});

describe('ruleFromForm', () => {
  it('pageview_path: match + value (path must start with /, no ?#space)', () => {
    expect(ruleFromForm({ ...emptyForm(), type: 'pageview_path', match: 'prefix', value: '/projects' })).toEqual({
      rule: { type: 'pageview_path', match: 'prefix', value: '/projects' },
    });
    expect(ruleFromForm({ ...emptyForm(), type: 'pageview_path', match: 'exact', value: 'thanks' }).errors).toEqual({ value: '경로는 /로 시작하고 ?·#·공백이 없어야 합니다.' });
  });

  it('click: only filled matchers, at least one besides type; dpath may end with *', () => {
    expect(ruleFromForm({ ...emptyForm(), type: 'click', clickKind: 'download', dpath: '/files/*' })).toEqual({ rule: { type: 'click', kind: 'download', dpath: '/files/*' } });
    expect(ruleFromForm({ ...emptyForm(), type: 'click' }).errors).toEqual({ click: '클릭 조건을 하나 이상 정하세요(종류, 호스트, 경로, scheme, 라벨, 섹션).' });
    expect(ruleFromForm({ ...emptyForm(), type: 'click', host: 'X.example' }).errors).toEqual({ host: '호스트는 소문자 호스트 이름만 적으세요(예: social.example).' });
    expect(ruleFromForm({ ...emptyForm(), type: 'click', section: 'contact', scheme: 'mailto', label: 'email' })).toEqual({
      rule: { type: 'click', scheme: 'mailto', label: 'email', section: 'contact' },
    });
  });

  it('form: stage + optional form label', () => {
    expect(ruleFromForm({ ...emptyForm(), type: 'form', stage: 'success', form: 'contact' })).toEqual({ rule: { type: 'form', stage: 'success', form: 'contact' } });
    expect(ruleFromForm({ ...emptyForm(), type: 'form', stage: 'submit' })).toEqual({ rule: { type: 'form', stage: 'submit' } });
  });

  it('custom: name + attrs lines key=value → slug | number | boolean, max 5', () => {
    expect(ruleFromForm({ ...emptyForm(), type: 'custom', name: 'plan', attrs: 'tier=pro\nseats=3\ntrial=true' })).toEqual({
      rule: { type: 'custom', name: 'plan', attrs: { tier: 'pro', seats: 3, trial: true } },
    });
    expect(ruleFromForm({ ...emptyForm(), type: 'custom', name: 'plan', attrs: 'a=1\nb=1\nc=1\nd=1\ne=1\nf=1' }).errors).toEqual({ attrs: '속성 조건은 5개까지입니다.' });
    expect(ruleFromForm({ ...emptyForm(), type: 'custom', name: 'plan', attrs: 'Email=x@y' }).errors).toEqual({
      attrs: '속성은 한 줄에 key=value로 적습니다. key는 소문자·숫자·_(32자까지), 값은 "따옴표 문자열"(slug), 숫자, true/false입니다. 따옴표 없는 slug는 문자열로 읽습니다.',
    });
    expect(ruleFromForm({ ...emptyForm(), type: 'custom', name: 'Bad Name' }).errors).toEqual({ name: '이벤트 이름은 slug(소문자·숫자·_.:-)로 적으세요.' });
  });

  it('formFromRule round-trips every rule type', () => {
    for (const rule of [
      { type: 'pageview_path', match: 'pattern', value: '/order/:id' },
      { type: 'click', kind: 'outbound', host: 'social.example' },
      { type: 'form', stage: 'submit', form: 'contact' },
      { type: 'custom', name: 'plan', attrs: { tier: 'pro', seats: 3 } },
    ] as const) {
      expect(ruleFromForm(formFromRule(rule))).toEqual({ rule });
    }
  });
});

describe('DSH-M2-RULE01: custom attrs keep their JSON types through the editor', () => {
  const custom = (attrs: Record<string, string | number | boolean>) => ({ type: 'custom' as const, name: 'plan', attrs });

  it.each([
    [{ plan: 'true' }],
    [{ tier: '123' }],
    [{ amount: 123456789 }],
    [{ big: 1e21 }],
    [{ flag: false, ratio: 0.5, neg: -3 }],
    [{ tier: 'pro', seats: 3, trial: true }],
  ])('round-trip %j unchanged (types included)', (attrs) => {
    const rule = custom(attrs);
    const back = ruleFromForm(formFromRule(rule));
    expect(back).toEqual({ rule });
    for (const [k, v] of Object.entries(attrs)) expect(typeof (back.rule as typeof rule).attrs[k]).toBe(typeof v);
  });

  it('strings are written quoted in the form so they cannot turn into numbers or booleans', () => {
    expect(formFromRule(custom({ plan: 'true', tier: '123', n: 5 })).attrs).toBe('plan="true"\ntier="123"\nn=5');
  });

  it('typing: "quoted" = string (slug rule), bare number = number, true/false = boolean, bare slug = string (compat)', () => {
    const r = ruleFromForm({ ...emptyForm(), type: 'custom', name: 'plan', attrs: 'a="pro"\nb=pro\nc=42\nd=true\ne="42"' });
    expect(r).toEqual({ rule: { type: 'custom', name: 'plan', attrs: { a: 'pro', b: 'pro', c: 42, d: true, e: '42' } } });
  });

  it('a JSON-legal "__proto__" key survives as an own property', () => {
    const rule = JSON.parse('{"type":"custom","name":"x","attrs":{"__proto__":"slug"}}') as Parameters<typeof formFromRule>[0];
    const back = ruleFromForm(formFromRule(rule));
    expect(back.errors).toBeUndefined();
    const attrs = (back.rule as { attrs: Record<string, unknown> }).attrs;
    expect(Object.keys(attrs)).toEqual(['__proto__']);
    expect(Object.getOwnPropertyDescriptor(attrs, '__proto__')?.value).toBe('slug');
  });

  it('duplicate keys, non-slug quoted strings and non-finite numbers are errors (not silent changes)', () => {
    const err = (attrs: string) => ruleFromForm({ ...emptyForm(), type: 'custom', name: 'plan', attrs }).errors?.attrs;
    expect(err('a=1\na=2')).toBe('같은 키가 두 번 있습니다: a');
    expect(err('a="Has Space"')).toMatch(/값은/);
    expect(err('a=1e999')).toMatch(/값은/);
  });
});

describe('ruleFromForm messages (locale)', () => {
  it('uses the given validation messages; Korean by default', async () => {
    const { ruleFromForm: rf, emptyForm: ef, GOAL_RULE_KO } = await import('./goal-rule.ts');
    const f = { ...ef(), type: 'pageview_path' as const, value: 'no-slash' };
    expect(rf(f).errors?.value).toBe(GOAL_RULE_KO.path);
    const en = { ...GOAL_RULE_KO, path: 'Path must start with /.', attrsDup: (k: string) => `Duplicate key: ${k}` };
    expect(rf(f, en).errors?.value).toBe('Path must start with /.');
    const c = { ...ef(), type: 'custom' as const, name: 'evt', attrs: 'a=1\na=2' };
    expect(rf(c, en).errors?.attrs).toBe('Duplicate key: a');
  });
});
