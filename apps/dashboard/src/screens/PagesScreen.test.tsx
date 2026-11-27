// Pages (query pages, M2). Cohorts per column are fixed (PageRow): pageviews·visitors·time·scroll·coverage = P
// (page instances whose pageview is in range), entries·exits·exit_rate = S (sessions starting in range).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi, FORBIDDEN_WORDS } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { PagesScreen, scrollText } from './PagesScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof PagesScreen>[0]> = {}) {
  const api = fakeApi(over);
  const onOpen = vi.fn();
  const onQueryChange = vi.fn();
  const utils = render(
    <PagesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onQueryChange={onQueryChange} onOpen={onOpen} {...props} />,
  );
  return { ...utils, api, onOpen, onQueryChange, user: userEvent.setup() };
}

describe('PagesScreen', () => {
  it('requests pages with the range and filters', async () => {
    const { api } = setup({}, { options: { filters: { path_group: 'projects' } } });
    await screen.findByRole('table', { name: '페이지' });
    expect(api.pages).toHaveBeenCalledWith(SITE_ID, { ...RANGE, path_group: 'projects' });
  });

  it('row values with cohort-specific headers; ratio = server fraction + percent; axe clean', async () => {
    const { container } = setup();
    const table = await screen.findByRole('table', { name: '페이지' });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual([
      '경로',
      '그룹',
      '페이지뷰 (P)',
      '방문자 (P)',
      '진입 세션 (S)',
      '종료 세션 (S)',
      '종료율 (세션 기준)',
      '활성 시간(추정) 중앙값 (P)',
      '가시 시간 중앙값 (P)',
      '스크롤 깊이 · 표본 v2 (P)',
      '체류 스냅숏 비율 (페이지 인스턴스 기준)',
    ]);
    const row = within(table).getByRole('row', { name: /^\/ / });
    expect(row).toHaveTextContent('2/3 (66.7%)');
    expect(row).toHaveTextContent('12초');
    expect(row).toHaveTextContent('31초');
    expect(row).toHaveTextContent('0–24% 0 · 25–49% 1 · 50–74% 1 · 75–99% 0 · 100% 1');
    expect(row).toHaveTextContent('스냅숏 3');
    expect(within(table).getByRole('row', { name: /\/projects/ })).toHaveTextContent('projects');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('explains the two cohorts (P vs S) above the table', async () => {
    setup();
    await screen.findByRole('table', { name: '페이지' });
    expect(screen.getByText(/P = 기간 안에 페이지뷰가 있는 페이지 인스턴스/)).toBeInTheDocument();
    expect(screen.getByText(/S = 기간 안에 시작한 세션/)).toBeInTheDocument();
  });

  it('path links open the page detail with the same query state', async () => {
    const { user, onOpen } = setup({}, { options: { filters: { device: 'mobile' } } });
    const link = await screen.findByRole('link', { name: '/projects' });
    const href = `/sites/${SITE_ID}/pages/%2Fprojects?from=2026-11-20&to=2026-11-20&device=mobile`;
    expect(link).toHaveAttribute('href', href);
    await user.click(link);
    expect(onOpen).toHaveBeenCalledWith(href);
  });

  it('total_rows > shown rows → "전체 N개 중 M개" notice', async () => {
    const res = ex.pages();
    res.data.total_rows = 812;
    setup({ pages: vi.fn(async () => res) });
    expect(await screen.findByText('전체 812개 경로 중 2개를 페이지뷰 순으로 표시합니다.')).toBeInTheDocument();
  });

  it('null medians → 값 없음; scroll without snapshots → 스냅숏 없음 (not 0)', async () => {
    const res = ex.pages();
    const r = res.data.rows[0]!;
    r.active_ms_median = null;
    r.visible_ms_median = null;
    r.scroll = { b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: 0 };
    setup({ pages: vi.fn(async () => res) });
    const row = within(await screen.findByRole('table', { name: '페이지' })).getByRole('row', { name: /^\/ / });
    expect(within(row).getAllByText('값 없음')).toHaveLength(2);
    expect(row).toHaveTextContent('스냅숏 없음');
  });

  it('empty period vs filtered empty', async () => {
    const empty = ex.pages();
    empty.data.rows = [];
    empty.data.total_rows = 0;
    const a = setup({ pages: vi.fn(async () => empty) });
    expect(await screen.findByText('이 기간에 페이지뷰가 없습니다.')).toBeInTheDocument();
    a.unmount();
    const b = setup({ pages: vi.fn(async () => empty) }, { options: { filters: { device: 'tablet' } } });
    expect(await screen.findByText('필터 조건에 맞는 데이터가 없습니다.')).toBeInTheDocument();
    await b.user.click(screen.getAllByRole('button', { name: '필터 해제' }).at(-1)!);
    expect(b.onQueryChange).toHaveBeenLastCalledWith({ filters: undefined });
  });

  it('collected paths stay text; forbidden words never appear', async () => {
    const res = ex.pages();
    res.data.rows[0]!.path = '/<img src=x onerror=alert(1)>';
    const { container } = setup({ pages: vi.fn(async () => res) });
    expect(await screen.findByRole('link', { name: '/<img src=x onerror=alert(1)>' })).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    for (const w of FORBIDDEN_WORDS) expect(document.body.textContent).not.toContain(w);
  });

  it('loading has no numbers; error offers retry', async () => {
    const pages = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(ex.pages());
    const { user } = setup({ pages });
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('table', { name: '페이지' })).toBeInTheDocument();
  });
});

// MET-16 cohort (contract 2, metrics_version 2): the screen shows the three server fields and never adds them up.
describe('PagesScreen: scroll depth is the sampling v2 cohort', () => {
  const buckets = { b0_24: 0, b25_49: 1, b50_74: 0, b75_99: 0, b100: 1, den: 2 };
  const none = { b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: 0 };

  it('explains the sampling near the table: at least 100 ms apart when events arrive, peaks and the last position can be missed', async () => {
    setup();
    await screen.findByRole('table', { name: '페이지' });
    expect(screen.getByText(/이벤트가 발생할 때 100ms 이상 간격으로 표본을 읽습니다\. 순간 최고점과 마지막 위치를 놓칠 수 있습니다\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/최대 100 ?ms/);
    expect(document.body.textContent).not.toMatch(/100 ?ms마다/);
  });

  describe('scrollText: four row states', () => {
    it('distribution, nothing excluded → the distribution only', () => {
      const t = scrollText({ scroll: buckets, scroll_excluded: { sampling_1: 0, unknown: 0 } });
      expect(t).toBe('0–24% 0 · 25–49% 1 · 50–74% 0 · 75–99% 0 · 100% 1 (표본 v2 스냅숏 2)');
    });
    it('distribution with exclusions → the distribution, then both counts', () => {
      const t = scrollText({ scroll: buckets, scroll_excluded: { sampling_1: 2, unknown: 1 } });
      expect(t).toBe('0–24% 0 · 25–49% 1 · 50–74% 0 · 75–99% 0 · 100% 1 (표본 v2 스냅숏 2) · 이전 SDK 2 · 미확인 1 제외');
    });
    it('no sampling v2 data but old or unknown snapshots → says so with the counts, never "스냅숏 없음"', () => {
      expect(scrollText({ scroll: none, scroll_excluded: { sampling_1: 5, unknown: 0 } })).toBe('표본 v2 데이터 없음 · 이전 SDK 5 제외');
      expect(scrollText({ scroll: none, scroll_excluded: { sampling_1: 0, unknown: 3 } })).toBe('표본 v2 데이터 없음 · 미확인 3 제외');
      expect(scrollText({ scroll: none, scroll_excluded: { sampling_1: 5, unknown: 3 } })).toBe('표본 v2 데이터 없음 · 이전 SDK 5 · 미확인 3 제외');
    });
    it('no snapshot at all → the existing text', () => {
      expect(scrollText({ scroll: none, scroll_excluded: { sampling_1: 0, unknown: 0 } })).toBe('스냅숏 없음');
    });
    it('a zero count is left out and the two counts are never summed', () => {
      expect(scrollText({ scroll: buckets, scroll_excluded: { sampling_1: 0, unknown: 4 } })).not.toContain('이전 SDK');
      expect(scrollText({ scroll: buckets, scroll_excluded: { sampling_1: 2, unknown: 1 } })).not.toMatch(/\b3 제외/);
    });
  });

  it('contract mixed example: mixed path shows the distribution and both exclusions; old-only path shows no distribution', async () => {
    const { container } = setup({ pages: vi.fn(async () => ex.pagesMixed()) });
    const table = await screen.findByRole('table', { name: '페이지' });
    const mixed = within(table).getByRole('row', { name: /^\/pricing / });
    expect(mixed).toHaveTextContent('0–24% 0 · 25–49% 1 · 50–74% 0 · 75–99% 0 · 100% 1 (표본 v2 스냅숏 2) · 이전 SDK 2 · 미확인 1 제외');
    expect(mixed).toHaveTextContent('5/6'); // MET-10 is still all snapshots over all instances
    const old = within(table).getByRole('row', { name: /^\/legacy / });
    expect(old).toHaveTextContent('표본 v2 데이터 없음 · 이전 SDK 2 제외');
    expect(old).not.toHaveTextContent('스냅숏 없음');
    expect(old).not.toHaveTextContent('미확인');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('FX-01 example (nothing excluded): the row has no exclusion note', async () => {
    setup();
    const row = within(await screen.findByRole('table', { name: '페이지' })).getByRole('row', { name: /^\/ / });
    expect(row).toHaveTextContent('(표본 v2 스냅숏 3)');
    expect(row).not.toHaveTextContent('제외');
  });
});
