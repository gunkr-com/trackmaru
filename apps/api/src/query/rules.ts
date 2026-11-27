// Query-time rule evaluation over stored events (admin-api.md GoalRule, PathRules; ADR-015 Q6). Pure.
// - Path-rule syntax: a whole segment ":name" matches one non-empty segment; a trailing "*" matches the rest
//   (possibly empty); everything else is literal.
// - PathRules: the first matching normalize rule rewrites the path to its pattern text; then the first matching
//   group rule (on the normalized path) names the group.
// - GoalRule: pageview_path on the normalized path (prefix = string prefix); click / form / custom: every present
//   matcher must match (AND); click dpath ending in "*" is a string prefix; host is exact.
import type { GoalRule, PathRule } from '@trackmaru/contracts/admin';

export interface RuleEvent {
  type: string;
  path: string; // normalized path
  props: Record<string, unknown>;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEGMENT_PARAM = /^:[a-z_]{1,32}$/;
const compiled = new Map<string, RegExp>();

function compile(pattern: string): RegExp {
  let re = compiled.get(pattern);
  if (re) return re;
  const rest = pattern.endsWith('*');
  const body = (rest ? pattern.slice(0, -1) : pattern)
    .split('/')
    .map((seg) => (SEGMENT_PARAM.test(seg) ? '[^/]+' : escape(seg)))
    .join('/');
  re = new RegExp(`^${body}${rest ? '.*' : ''}$`);
  compiled.set(pattern, re);
  return re;
}

export const matchPathPattern = (pattern: string, path: string): boolean => compile(pattern).test(path);

export function applyPathRules(rules: readonly PathRule[], path: string): { path: string; group: string | null } {
  const norm = rules.find((r) => r.kind === 'normalize' && matchPathPattern(r.pattern, path));
  const normalized = norm ? norm.pattern : path;
  const group = rules.find((r) => r.kind === 'group' && matchPathPattern(r.pattern, normalized));
  return { path: normalized, group: group && group.kind === 'group' ? group.name : null };
}

const prefixOrExact = (want: string, got: unknown) =>
  typeof got === 'string' && (want.endsWith('*') ? got.startsWith(want.slice(0, -1)) : got === want);

export function matchGoal(rule: GoalRule, e: RuleEvent): boolean {
  const p = e.props;
  switch (rule.type) {
    case 'pageview_path':
      if (e.type !== 'pageview') return false;
      return rule.match === 'exact' ? e.path === rule.value : rule.match === 'prefix' ? e.path.startsWith(rule.value) : matchPathPattern(rule.value, e.path);
    case 'click':
      return (
        e.type === 'click' &&
        (rule.kind === undefined || p.kind === rule.kind) &&
        (rule.host === undefined || p.host === rule.host) &&
        (rule.dpath === undefined || prefixOrExact(rule.dpath, p.dpath)) &&
        (rule.scheme === undefined || p.scheme === rule.scheme) &&
        (rule.label === undefined || p.label === rule.label) &&
        (rule.section === undefined || p.section === rule.section)
      );
    case 'form':
      return e.type === 'form' && p.stage === rule.stage && (rule.form === undefined || p.form === rule.form);
    case 'custom': {
      if (e.type !== 'custom' || p.name !== rule.name) return false;
      const attrs = (p.attrs ?? {}) as Record<string, unknown>;
      return Object.entries(rule.attrs ?? {}).every(([k, v]) => attrs[k] === v);
    }
    default:
      return false;
  }
}
