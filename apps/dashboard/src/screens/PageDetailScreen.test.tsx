// Page detail (M2): sections (P, MET-13~15/20, top 50 by inventory) and transitions (S). query-decisions r2 Q5·Q7.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { PageDetailScreen } from './PageDetailScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof PageDetailScreen>[0]> = {}) {
  const api = fakeApi(over);
  const onOpen = vi.fn();
  const utils = render(<PageDetailScreen api={api} siteId={SITE_ID} path="/" range={RANGE} onRangeChange={vi.fn()} onOpen={onOpen} {...props} />);
  return { ...utils, api, onOpen, user: userEvent.setup() };
}

describe('PageDetailScreen', () => {
  it('requests sections and transitions for the path with range and filters', async () => {
    const { api } = setup({}, { path: '/order/:id', options: { filters: { source: '' } } });
    await screen.findByRole('table', { name: '섹션' });
    expect(api.sections).toHaveBeenCalledWith(SITE_ID, '/order/:id', { ...RANGE, source: '' });
    expect(api.transitions).toHaveBeenCalledWith(SITE_ID, '/order/:id', { ...RANGE, source: '' });
  });

  it('shows the path and a way back to the list (keeping the query state)', async () => {
    const { user, onOpen } = setup({}, { options: { filters: { device: 'desktop' } } });
    expect(await screen.findByRole('heading', { name: '페이지 상세: /' })).toBeInTheDocument();
    const back = screen.getByRole('link', { name: '페이지 목록으로' });
    expect(back).toHaveAttribute('href', `/sites/${SITE_ID}/pages?from=2026-11-20&to=2026-11-20&device=desktop`);
    await user.click(back);
    expect(onOpen).toHaveBeenCalled();
  });

  it('sections table: inventory, seen/exposed of inventory, glimpsed of seen, medians, clicks; axe clean', async () => {
    const { container } = setup();
    const table = await screen.findByRole('table', { name: '섹션' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      '섹션',
      '보유 페이지 인스턴스',
      '표시됨 (섹션 보유 페이지 기준)',
      '노출(1초 이상 화면 표시) (섹션 보유 페이지 기준)',
      '빠르게 지나침 (섹션 표시 기준)',
      '노출 시 가시 시간 중앙값',
      '노출 시 활성 시간(추정) 중앙값',
      '섹션 안 클릭',
      '섹션 목표 (노출 기준)',
    ]);
    const hero = within(table).getByRole('row', { name: /^hero / });
    expect(hero).toHaveTextContent('3/3 (100.0%)');
    expect(hero).toHaveTextContent('0/3 (0.0%)');
    expect(hero).toHaveTextContent('3초');
    expect(within(table).getByRole('row', { name: /^projects / })).toHaveTextContent('0초');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('section goals: name, conversion of exposed instances, click without exposure count', async () => {
    const res = ex.sections();
    res.data.sections[2]!.goals[0]!.click_without_exposure = 2;
    setup({ sections: vi.fn(async () => res) });
    const row = within(await screen.findByRole('table', { name: '섹션' })).getByRole('row', { name: /^contact / });
    expect(row).toHaveTextContent('Social channel move');
    expect(row).toHaveTextContent('1/1 (100.0%)');
    expect(row).toHaveTextContent('노출 없이 클릭 2');
  });

  it('explains denominators and what exposure does not mean', async () => {
    setup();
    await screen.findByRole('table', { name: '섹션' });
    expect(screen.getByText(/표시됨·노출은 그 섹션을 가진 페이지 인스턴스\(P\)가 분모/)).toBeInTheDocument();
    expect(screen.getByText(/실제로 읽었는지는 알 수 없습니다/)).toBeInTheDocument();
  });

  it('exactly 50 sections → "inventory 상위 50개 섹션까지 표시" notice; fewer → none', async () => {
    const res = ex.sections();
    const base = res.data.sections[0]!;
    res.data.sections = Array.from({ length: 50 }, (_, i) => ({ ...base, id: `s${i}` }));
    const a = setup({ sections: vi.fn(async () => res) });
    expect(await screen.findByText('inventory 상위 50개 섹션까지 표시합니다. 나머지 섹션은 이 표에 없습니다.')).toBeInTheDocument();
    a.unmount();
    setup();
    await screen.findByRole('table', { name: '섹션' });
    expect(screen.queryByText(/상위 50개 섹션까지/)).toBeNull();
  });

  it('no section marking → guidance (data-tm-section or scan), no empty table', async () => {
    const res = ex.sections();
    res.data.marking_present = false;
    res.data.sections = [];
    setup({ sections: vi.fn(async () => res) });
    const note = await screen.findByText(/이 경로에는 섹션 표시가 없습니다/);
    expect(screen.getByText('data-tm-section')).toBeInTheDocument();
    // DSH-M2-COPY01: scan only re-finds elements already marked (sdk-api.md scan); it does not create sections.
    expect(note).toHaveTextContent('분석할 요소에 data-tm-section을 붙이세요.');
    expect(note).toHaveTextContent('동적으로 추가한 마킹을 다시 찾으려면 trackmaru("scan")을 호출하세요.');
    expect(note.textContent).not.toMatch(/자동 찾기|scan\)를 켜/);
    expect(screen.queryByRole('table', { name: '섹션' })).toBeNull();
  });

  it('transitions (S): entries, exits, previous/next with counts; empty lists say so', async () => {
    setup();
    const tr = await screen.findByRole('region', { name: '이전·다음 경로 (세션 기준)' });
    expect(within(tr).getByText('진입 3')).toBeInTheDocument();
    expect(within(tr).getByText('종료 2')).toBeInTheDocument();
    expect(within(tr).getByText('이전 경로 없음')).toBeInTheDocument();
    const next = within(tr).getByRole('table', { name: '다음 경로' });
    expect(within(next).getByRole('row', { name: '/projects 1' })).toBeInTheDocument();
    // DSH-M2-COPY02: counts are adjacent pageview pairs inside sessions of S (TransitionsData), not sessions.
    expect(within(next).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['경로', '인접 페이지뷰 쌍 수']);
    expect(within(tr).getByText(/연속한 페이지뷰 쌍을 셉니다. 같은 세션 안의 반복 이동도 각각 셉니다/)).toBeInTheDocument();
    expect(within(tr).getByText(/진입·종료는 세션 수입니다/)).toBeInTheDocument();
    expect(tr.textContent).not.toContain('앞뒤에 본 페이지 수');
    expect(within(tr).queryByRole('columnheader', { name: '세션 수' })).toBeNull();
  });

  it('one part failing shows its own retry and keeps the other part', async () => {
    const transitions = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(ex.transitions());
    const { user } = setup({ transitions });
    expect(await screen.findByRole('table', { name: '섹션' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('region', { name: '이전·다음 경로 (세션 기준)' })).toBeInTheDocument();
  });
});
