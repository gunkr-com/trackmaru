// Checker shared by the SYN-B / SYN-C runners: compares collected events with an M2Visitor's SDK-level
// expectations and returns readable mismatches (empty = match). Pure: tested with hand-made events.
import { expect, test } from '@playwright/test';
import type { M2Visitor } from '../scenarios/types.ts';
import type { Ev } from './harness.ts';
import { checkVisitor, sectionOracle } from './m2check.ts';

let n = 0;
const ev = (type: string, page: string, seq: number, props: Record<string, unknown>, path = '/'): Ev => ({ id: `e${n++}`, type, ts: 1000 + n, anon: 'a', idp: 'i', sess: 's', page, seq, path, props });
const V: M2Visitor = {
  id: 'V',
  steps: [],
  pageviews: [
    ['/', 'initial'],
    ['/a', 'spa'],
  ],
  q: [{}, { utm_source: 'x' }],
  clicks: [{ kind: 'tagged', label: 'go', section: 'hero' }],
  forms: [{ stage: 'submit', form: 'f' }],
  seenSections: [['hero'], []],
};
const fin = (page: string, sections: { id: string; seen: boolean }[]) => ev('engagement', page, 9, { final: true, sections });
const good = (): Ev[] => [
  ev('pageview', 'p1', 1, { nav: 'initial', q: {} }, '/'),
  ev('click', 'p1', 2, { kind: 'tagged', label: 'go', section: 'hero' }),
  fin('p1', [{ id: 'hero', seen: true }]),
  ev('pageview', 'p2', 1, { nav: 'spa', q: { utm_source: 'x' } }, '/a'),
  ev('form', 'p2', 2, { stage: 'submit', form: 'f' }),
  fin('p2', []),
];

test('matching events → no mismatch', () => {
  expect(checkVisitor(V, good())).toEqual([]);
});

test('order is by arrival-independent (page order of pageviews, then seq)', () => {
  expect(checkVisitor(V, good().reverse())).toEqual([]);
});

test('each kind of mismatch is reported', () => {
  const e = good();
  e[3]!.props.nav = 'initial';
  expect(checkVisitor(V, e).join('\n')).toContain('pageviews');
  expect(checkVisitor(V, good().filter((x) => x.type !== 'click')).join('\n')).toContain('clicks');
  expect(checkVisitor(V, good().filter((x) => x.type !== 'form')).join('\n')).toContain('forms');
  const q = good();
  q[3]!.props.q = {};
  expect(checkVisitor(V, q).join('\n')).toContain('q');
  const unseen = good();
  unseen[2] = fin('p1', [{ id: 'hero', seen: false }]);
  expect(checkVisitor(V, unseen).join('\n')).toContain('seen');
  expect(checkVisitor(V, [...good(), fin('p1', [])]).join('\n')).toContain('final');
  expect(checkVisitor(V, good().filter((x) => !(x.type === 'engagement' && x.page === 'p2'))).join('\n')).toContain('final');
});

// Section oracle for the real-API comparison (MET-13/14): page instances of a path, each one's max-seq engagement
// snapshot; inventory = instances listing the section, seen = seen:true, exposed = max_run_ms ≥ EXPOSE_MIN_RUN_MS
// (contract constant), clicks = click events of those instances carrying that section.
test('sectionOracle: per section inventory / seen / exposed / clicks over the instances of one path', () => {
  const s = (id: string, seen: boolean, run: number) => ({ id, seen, vis_ms: run, act_ms: run, max_run_ms: run, first_ms: seen ? 0 : null });
  const evs: Ev[] = [
    ev('pageview', 'p1', 1, { nav: 'initial', q: {} }, '/a'),
    ev('engagement', 'p1', 2, { final: false, sections: [s('hero', true, 400)] }, '/a'),
    ev('click', 'p1', 3, { kind: 'tagged', label: 'x', section: 'hero' }, '/a'),
    ev('engagement', 'p1', 4, { final: true, sections: [s('hero', true, 1000), s('late', false, 0)] }, '/a'), // max seq wins
    ev('pageview', 'p2', 1, { nav: 'spa', q: {} }, '/a'),
    ev('engagement', 'p2', 2, { final: true, sections: [s('hero', true, 999)] }, '/a'),
    ev('pageview', 'p3', 1, { nav: 'spa', q: {} }, '/b'),
    ev('engagement', 'p3', 2, { final: true, sections: [s('hero', true, 5000)] }, '/b'),
    ev('pageview', 'p4', 1, { nav: 'spa', q: {} }, '/a'), // no snapshot: not in the inventory
  ];
  expect(sectionOracle(evs, '/a')).toEqual([
    { id: 'hero', inventory: 2, seen: 2, exposed: 1, clicks: 1 },
    { id: 'late', inventory: 1, seen: 0, exposed: 0, clicks: 0 },
  ]);
  expect(sectionOracle(evs, '/c')).toEqual([]);
});

test('finals per pageview: a page closed by deny expects 0 finals, and 1 there is a mismatch', () => {
  const W: M2Visitor = { ...V, q: undefined, seenSections: undefined, finals: [1, 0] };
  const e = good().filter((x) => !(x.type === 'engagement' && x.page === 'p2'));
  expect(checkVisitor(W, e)).toEqual([]);
  expect(checkVisitor(W, good()).join('\n')).toContain('final engagement for pageview #1 /a: expected 0, got 1');
});

// F-1 (plan M, QA W-1): `inventory` = the exact set of section ids in each page's final engagement, defined by the
// scenario from the site's routes (never derived from SDK output). An extra id (a previous route's ghost) and a
// missing id are both mismatches; order does not matter.
test('inventory: exact id set per page; an extra (ghost) or missing id is a mismatch', () => {
  const W: M2Visitor = { ...V, inventory: [['hero'], []] };
  expect(checkVisitor(W, good())).toEqual([]);
  const ghost = good();
  ghost[5] = fin('p2', [{ id: 'hero', seen: false }]);
  expect(checkVisitor(W, ghost)).toEqual(['inventory of pageview #1 /a: expected [], got ["hero"]']);
  const W2: M2Visitor = { ...V, seenSections: undefined, inventory: [['hero', 'faq'], []] };
  const two = good();
  two[2] = fin('p1', [{ id: 'faq', seen: false }, { id: 'hero', seen: true }]);
  expect(checkVisitor(W2, two)).toEqual([]);
  expect(checkVisitor(W2, good())).toEqual(['inventory of pageview #0 /: expected ["faq","hero"], got ["hero"]']);
});
