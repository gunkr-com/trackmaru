// Goals (query goal-metrics, M2) + configured rules (admin GET /goals). MET-17 events are a count only (E), never a
// numerator; MET-18 sessions (S), MET-19 visitors, MET-20 section exposure (P), MET-21 association (not causation).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi, FORBIDDEN_WORDS } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { GoalsScreen } from './GoalsScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };
const G_SOC = '00000000-0000-4000-8000-000000000201';

function goals() {
  const res = ex.goal();
  return {
    goals: [
      res,
      { ...res, goal_id: G_SOC, name: 'Social channel move', kind: 'channel_move' as const, rule: { type: 'click' as const, kind: 'outbound' as const, host: 'social.example' } },
    ],
  };
}

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof GoalsScreen>[0]> = {}) {
  const api = fakeApi({ listGoals: vi.fn(async () => goals()), ...over });
  const onOpen = vi.fn();
  const utils = render(
    <GoalsScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onQueryChange={vi.fn()} onOpen={onOpen} role="owner" {...props} />,
  );
  return { ...utils, api, onOpen, user: userEvent.setup() };
}

describe('GoalsScreen', () => {
  it('requests goal-metrics with range + filters and the configured goals', async () => {
    const { api } = setup({}, { options: { filters: { device: 'mobile' } } });
    await screen.findByRole('region', { name: 'Resume download click' });
    expect(api.goalMetrics).toHaveBeenCalledWith(SITE_ID, { ...RANGE, device: 'mobile' });
    expect(api.listGoals).toHaveBeenCalledWith(SITE_ID);
  });

  it('per goal: kind label, rule summary, events as a count, session and visitor conversion with their bases; axe clean', async () => {
    const { container } = setup();
    const card = await screen.findByRole('region', { name: 'Social channel move' });
    expect(within(card).getByText('채널 이동 클릭')).toBeInTheDocument();
    expect(await within(card).findByText('외부 링크 클릭 · 호스트 social.example')).toBeInTheDocument();
    expect(within(card).getByRole('group', { name: '목표 이벤트 수 (이벤트 기준)' })).toHaveTextContent('1');
    expect(within(card).getByRole('group', { name: '세션 전환율 (세션 기준)' })).toHaveTextContent('1/3 (33.3%)');
    expect(within(card).getByRole('group', { name: '방문자 전환율 (방문자 기준)' })).toHaveTextContent('1/2 (50.0%)');
    expect(await within(card).findByText(/외부 채널로 이동한 뒤 대화가 이어졌는지는 알 수 없습니다/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('download goal says the file opening is unknown', async () => {
    setup();
    const card = await screen.findByRole('region', { name: 'Resume download click' });
    expect(await within(card).findByText('다운로드 클릭 · 경로 /files/resume*')).toBeInTheDocument();
    expect(await within(card).findByText(/파일 열람 완료는 알 수 없습니다/)).toBeInTheDocument();
  });

  it('section / entry page / visited page tables with their bases; visited = association, not causation', async () => {
    setup();
    const card = await screen.findByRole('region', { name: 'Social channel move' });
    const sec = within(card).getByRole('table', { name: 'Social channel move: 섹션 노출 대비 전환 (섹션 노출 기준)' });
    expect(within(sec).getByRole('row', { name: /\/ contact 1\/1 \(100\.0%\)/ })).toBeInTheDocument();
    expect(within(card).getByRole('table', { name: 'Social channel move: 시작 페이지별 전환 (세션 기준)' })).toBeInTheDocument();
    expect(within(card).getByRole('table', { name: 'Social channel move: 본 페이지별 전환 (세션 기준, 연관이며 인과 아님)' })).toBeInTheDocument();
    expect(within(card).getByText(/그 경로를 처음 본 뒤에 목표가 있는 세션 \/ 그 경로를 본 세션/)).toBeInTheDocument();
  });

  it('a goal without section rows says so (not an empty table)', async () => {
    // Local fixture: this goal explicitly has no section rows, so the test does not depend on the contract
    // example's G_res.by_section (contracts r1c gives it a /projects·list row).
    const gm = ex.goalMetrics();
    const res = gm.data.goals.find((g) => g.name === 'Resume download click');
    expect(res).toBeDefined();
    res!.by_section = [];
    setup({ goalMetrics: vi.fn(async () => gm) });
    const card = await screen.findByRole('region', { name: 'Resume download click' });
    expect(within(card).getByText('섹션 안 클릭으로 정의된 전환이 없습니다.')).toBeInTheDocument();
    expect(within(card).queryByRole('table', { name: /섹션 노출 대비/ })).toBeNull();
  });

  it('owner: create and edit links; viewer: none', async () => {
    const a = setup();
    expect(await screen.findByRole('link', { name: '목표 만들기' })).toHaveAttribute('href', `/sites/${SITE_ID}/goals/new`);
    expect(screen.getByRole('link', { name: 'Social channel move 편집' })).toHaveAttribute('href', `/sites/${SITE_ID}/goals/${G_SOC}`);
    a.unmount();
    setup({}, { role: 'viewer' });
    await screen.findByRole('region', { name: 'Resume download click' });
    expect(screen.queryByRole('link', { name: '목표 만들기' })).toBeNull();
    expect(screen.queryByRole('link', { name: /편집/ })).toBeNull();
  });

  it('no goals: owner gets 목표 만들기; viewer gets an explanation', async () => {
    const none = ex.goalMetrics();
    none.data.goals = [];
    const a = setup({ goalMetrics: vi.fn(async () => none), listGoals: vi.fn(async () => ({ goals: [] })) });
    expect(await screen.findByText('아직 목표가 없습니다.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '목표 만들기' }).length).toBeGreaterThan(0);
    a.unmount();
    setup({ goalMetrics: vi.fn(async () => none), listGoals: vi.fn(async () => ({ goals: [] })) }, { role: 'viewer' });
    expect(await screen.findByText('목표는 owner가 만들 수 있습니다.')).toBeInTheDocument();
  });

  it('forbidden words never appear', async () => {
    setup();
    await screen.findByRole('region', { name: 'Resume download click' });
    for (const w of FORBIDDEN_WORDS) expect(document.body.textContent).not.toContain(w);
  });
});

// QA O-3: when the configured rules (GET /goals) fail, the metrics still show, but the screen says that rule
// summaries and rule-based limits (download / form stage notes) could not be checked, and offers a retry.
describe('QA O-3 goal rules unavailable', () => {
  it('listGoals failure → explicit notice + retry; retry restores the rule summary', async () => {
    const listGoals = vi.fn().mockRejectedValueOnce(apiError(503, 'unavailable')).mockResolvedValue({ goals: [ex.goal()] });
    const api = fakeApi({ listGoals });
    const user = userEvent.setup();
    render(<GoalsScreen api={api} siteId={SITE_ID} range={{ from: '2026-11-20', to: '2026-11-20' }} onRangeChange={vi.fn()} role="viewer" />);
    const note = await screen.findByText(/목표 규칙을 불러오지 못했습니다/);
    expect(note).toHaveTextContent('규칙 요약과 규칙별 한계 안내(다운로드 클릭·폼 제출 단계)를 확인할 수 없습니다');
    expect(screen.getByText(/일시적으로 사용할 수 없습니다/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '목표 규칙 다시 불러오기' }));
    expect(await screen.findByText('다운로드 클릭 · 경로 /files/resume*')).toBeInTheDocument();
    expect(screen.queryByText(/목표 규칙을 불러오지 못했습니다/)).toBeNull();
    expect(listGoals).toHaveBeenCalledTimes(2);
  });
});
