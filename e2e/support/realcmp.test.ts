// Pure comparison of real query responses with the scenario's M2 expectations (fixed numbers + section oracle).
import { expect, test } from '@playwright/test';
import { compareM2, type M2Expected, type M2Responses } from './realcmp.ts';
import type { SectionExp } from './m2check.ts';

const R = (num: number, den: number) => ({ num, den, den_type: 'session', low_sample: true, rate: den ? num / den : null });
const EXP: M2Expected = {
  overview: { sessions: 2, visitors: 2, pageviews: 3, bounce: { num: 0, den: 2 }, single_page: { num: 1, den: 2 }, engaged: { num: 2, den: 2 }, memory_id: { num: 0, den: 2 } },
  pages: { '/': { pageviews: 2, visitors: 2, entries: 2, exits: 1, exit_rate: { num: 1, den: 2 } } },
  goals: { G: { events: 1, sessions: { num: 1, den: 2 }, visitors: { num: 1, den: 2 } } },
  sectionPaths: ['/'],
};
const ORACLE: Record<string, SectionExp[]> = { '/': [{ id: 'hero', inventory: 2, seen: 2, exposed: 1, clicks: 1 }] };
const good = (): M2Responses => ({
  overview: {
    meta: { stage: 'M2' },
    data: {
      session_basis: { sessions: 2, visitors: 2, bounce: R(0, 2), single_page: R(1, 2), engaged: R(2, 2), memory_id: { ...R(0, 2), den_type: 'visitor' } },
      event_basis: { pageviews: 3 },
    },
  },
  pages: { data: { rows: [{ path: '/', pageviews: 2, visitors: 2, entries: 2, exits: 1, exit_rate: R(1, 2) }] } },
  goalMetrics: { data: { goals: [{ name: 'G', events: 1, sessions: R(1, 2), visitors: { ...R(1, 2), den_type: 'visitor' } }] } },
  sections: { '/': { data: { sections: [{ id: 'hero', inventory: 2, seen: { num: 2, den: 2 }, exposed: { num: 1, den: 2 }, clicks: 1 }] } } },
});

test('matching responses → no mismatch', () => {
  expect(compareM2(EXP, good(), ORACLE)).toEqual([]);
});

test('every compared field reports its own mismatch with the path to it', () => {
  const r = good();
  (r.overview.data.session_basis as Record<string, unknown>).sessions = 3;
  (r.pages.data.rows as Record<string, unknown>[])[0]!.exits = 0;
  (r.goalMetrics.data.goals as Record<string, unknown>[])[0]!.events = 2;
  (r.sections['/']!.data.sections as Record<string, unknown>[])[0]!.exposed = { num: 2, den: 2 };
  const out = compareM2(EXP, r, ORACLE).join('\n');
  for (const s of ['overview.sessions', 'pages[/].exits', 'goals[G].events', 'sections[/][hero].exposed']) expect(out).toContain(s);
});

test('missing rows and a wrong stage are reported', () => {
  const r = good();
  r.overview.meta.stage = 'M1';
  r.pages.data.rows = [];
  r.goalMetrics.data.goals = [];
  r.sections['/']!.data.sections = [];
  const out = compareM2(EXP, r, ORACLE).join('\n');
  for (const s of ['stage', 'pages[/] missing', 'goals[G] missing', 'sections[/][hero] missing']) expect(out).toContain(s);
});

test('a section the server lists but the oracle does not is reported', () => {
  const r = good();
  (r.sections['/']!.data.sections as unknown[]).push({ id: 'extra', inventory: 1, seen: { num: 0, den: 1 }, exposed: { num: 0, den: 1 }, clicks: 0 });
  expect(compareM2(EXP, r, ORACLE).join('\n')).toContain('sections[/][extra] unexpected');
});
