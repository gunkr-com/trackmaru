// Goal editor form ↔ contract GoalRule (admin-api.schema.json). Client checks mirror the schema patterns so obvious
// mistakes are caught before sending; the server remains the judge and its field errors are shown.
import type { GoalRule } from '@trackmaru/contracts/admin';

export type RuleType = GoalRule['type'];
export type GoalForm = {
  type: RuleType;
  match: 'exact' | 'prefix' | 'pattern';
  value: string;
  clickKind: '' | 'outbound' | 'download' | 'contact' | 'tagged';
  host: string;
  dpath: string;
  scheme: '' | 'mailto' | 'tel';
  label: string;
  section: string;
  stage: 'submit' | 'success';
  form: string;
  name: string;
  attrs: string;
};
export type RuleResult = { rule: GoalRule; errors?: undefined } | { rule?: undefined; errors: Record<string, string> };

export const emptyForm = (): GoalForm => ({
  type: 'pageview_path',
  match: 'exact',
  value: '',
  clickKind: '',
  host: '',
  dpath: '',
  scheme: '',
  label: '',
  section: '',
  stage: 'submit',
  form: '',
  name: '',
  attrs: '',
});

const SLUG = /^[a-z0-9_.:-]{1,64}$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const PATH = /^\/[^?#\s]*$/;
const DPATH = /^\/[^?#\s]*\*?$/;
const ATTR_KEY = /^[a-z0-9_]{1,32}$/;

export const isSlug = (v: string) => SLUG.test(v) && !/[0-9]{9,}/.test(v);
export const isHost = (v: string) => v.length <= 253 && HOST.test(v);

const SLUG_HINT = 'slug(소문자·숫자·_.:-)로 적으세요.';

/** Validation messages of the goal rule form; the admin catalog passes another locale (default Korean). */
export type GoalRuleMessages = {
  path: string;
  host: string;
  dpath: string;
  label: string;
  section: string;
  form: string;
  name: string;
  click: string;
  attrsFormat: string;
  attrsMax: string;
  attrsDup: (key: string) => string;
};

export const GOAL_RULE_KO: GoalRuleMessages = {
  path: '경로는 /로 시작하고 ?·#·공백이 없어야 합니다.',
  host: '호스트는 소문자 호스트 이름만 적으세요(예: social.example).',
  dpath: '경로는 /로 시작하고, 접두 일치는 끝에 *를 붙입니다.',
  label: `라벨은 ${SLUG_HINT}`,
  section: `섹션은 ${SLUG_HINT}`,
  form: `폼 라벨은 ${SLUG_HINT}`,
  name: `이벤트 이름은 ${SLUG_HINT}`,
  click: '클릭 조건을 하나 이상 정하세요(종류, 호스트, 경로, scheme, 라벨, 섹션).',
  attrsFormat:
    '속성은 한 줄에 key=value로 적습니다. key는 소문자·숫자·_(32자까지), 값은 "따옴표 문자열"(slug), 숫자, true/false입니다. 따옴표 없는 slug는 문자열로 읽습니다.',
  attrsMax: '속성 조건은 5개까지입니다.',
  attrsDup: (key) => `같은 키가 두 번 있습니다: ${key}`,
};
// JSON number grammar (finite): the contract allows any finite number, so no digit-count limit here.
const JSON_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

type AttrValue = string | number | boolean;

/** One attr value written as a JSON scalar: "string" (quoted, slug), number, true/false; a bare slug is a string. */
function parseAttrValue(raw: string): { ok: true; value: AttrValue } | { ok: false } {
  if (raw.startsWith('"')) {
    try {
      const v: unknown = JSON.parse(raw);
      return typeof v === 'string' && isSlug(v) ? { ok: true, value: v } : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw === 'true' || raw === 'false') return { ok: true, value: raw === 'true' };
  if (JSON_NUMBER.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
  }
  return isSlug(raw) ? { ok: true, value: raw } : { ok: false };
}

/** Writes a value so that parsing it back gives the same JSON type (strings are always quoted). */
function formatAttrValue(v: AttrValue): string {
  return JSON.stringify(v);
}

function parseAttrs(text: string, msg: GoalRuleMessages): { attrs?: Record<string, AttrValue>; error?: string } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return {};
  if (lines.length > 5) return { error: msg.attrsMax };
  const entries: Array<[string, AttrValue]> = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const i = line.indexOf('=');
    if (i <= 0) return { error: msg.attrsFormat };
    const key = line.slice(0, i).trim();
    if (!ATTR_KEY.test(key)) return { error: msg.attrsFormat };
    if (seen.has(key)) return { error: msg.attrsDup(key) };
    seen.add(key);
    const v = parseAttrValue(line.slice(i + 1).trim());
    if (!v.ok) return { error: msg.attrsFormat };
    entries.push([key, v.value]);
  }
  // fromEntries defines own data properties, so a legal key such as "__proto__" is kept (not the prototype setter).
  return { attrs: Object.fromEntries(entries) };
}

export function ruleFromForm(f: GoalForm, msg: GoalRuleMessages = GOAL_RULE_KO): RuleResult {
  switch (f.type) {
    case 'pageview_path': {
      const value = f.value.trim();
      if (!PATH.test(value) || value.length > 512) return { errors: { value: msg.path } };
      return { rule: { type: 'pageview_path', match: f.match, value } };
    }
    case 'click': {
      const errors: Record<string, string> = {};
      const host = f.host.trim();
      const dpath = f.dpath.trim();
      const label = f.label.trim();
      const section = f.section.trim();
      if (host && !isHost(host)) errors.host = msg.host;
      if (dpath && (!DPATH.test(dpath) || dpath.length > 512)) errors.dpath = msg.dpath;
      if (label && !isSlug(label)) errors.label = msg.label;
      if (section && !isSlug(section)) errors.section = msg.section;
      if (Object.keys(errors).length) return { errors };
      const rule: GoalRule = { type: 'click' };
      if (f.clickKind) rule.kind = f.clickKind;
      if (host) rule.host = host;
      if (dpath) rule.dpath = dpath;
      if (f.scheme) rule.scheme = f.scheme;
      if (label) rule.label = label;
      if (section) rule.section = section;
      if (Object.keys(rule).length === 1) return { errors: { click: msg.click } };
      return { rule };
    }
    case 'form': {
      const form = f.form.trim();
      if (form && !isSlug(form)) return { errors: { form: msg.form } };
      return { rule: form ? { type: 'form', stage: f.stage, form } : { type: 'form', stage: f.stage } };
    }
    case 'custom': {
      const name = f.name.trim();
      if (!isSlug(name)) return { errors: { name: msg.name } };
      const { attrs, error } = parseAttrs(f.attrs, msg);
      if (error) return { errors: { attrs: error } };
      return { rule: attrs ? { type: 'custom', name, attrs } : { type: 'custom', name } };
    }
  }
}

export function formFromRule(rule: GoalRule): GoalForm {
  const f = emptyForm();
  f.type = rule.type;
  switch (rule.type) {
    case 'pageview_path':
      return { ...f, match: rule.match, value: rule.value };
    case 'click':
      return {
        ...f,
        clickKind: rule.kind ?? '',
        host: rule.host ?? '',
        dpath: rule.dpath ?? '',
        scheme: rule.scheme ?? '',
        label: rule.label ?? '',
        section: rule.section ?? '',
      };
    case 'form':
      return { ...f, stage: rule.stage, form: rule.form ?? '' };
    case 'custom':
      return {
        ...f,
        name: rule.name,
        attrs: Object.entries(rule.attrs ?? {})
          .filter((e): e is [string, AttrValue] => e[1] !== undefined)
          .map(([k, v]) => `${k}=${formatAttrValue(v)}`)
          .join('\n'),
      };
  }
}
