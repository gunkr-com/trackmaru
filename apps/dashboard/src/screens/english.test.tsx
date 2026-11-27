// English locale on every analysis screen: all product text comes from the English messages (no Hangul left), while
// server data (paths, hosts, goal names, dates, ISO times) is shown verbatim. Korean stays the default elsewhere.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, LocaleSwitch } from '../i18n/I18n.tsx';
import { apiError, axeViolations, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { GoalsScreen } from './GoalsScreen.tsx';
import { OverviewScreen } from './OverviewScreen.tsx';
import { PageDetailScreen } from './PageDetailScreen.tsx';
import { PagesScreen } from './PagesScreen.tsx';
import { QualityScreen } from './QualityScreen.tsx';
import { SourcesScreen } from './SourcesScreen.tsx';

const HANGUL = /[ㄱ-힝]/;
const RANGE = { from: '2026-11-20', to: '2026-11-20' };

const inEnglish = (ui: ReactElement) => render(<I18nProvider initial="en">{ui}</I18nProvider>);

/** Visible text and accessible names / attributes must be free of Korean. */
function koreanLeft(root: HTMLElement): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (HANGUL.test(n.textContent ?? '')) out.push(n.textContent!.trim());
  root.querySelectorAll('*').forEach((el) => {
    for (const a of ['aria-label', 'title', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && HANGUL.test(v)) out.push(`[${a}] ${v}`);
    }
  });
  return out;
}

describe('English analysis screens', () => {
  it('Overview (M2, compare, owner): English chrome, server values verbatim, axe clean', async () => {
    const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()) });
    const { container } = inEnglish(
      <OverviewScreen api={api} siteId={SITE_ID} range={RANGE} options={{ compare: true }} onRangeChange={vi.fn()} onStage={vi.fn()} stage="M2" role="owner" />,
    );
    const group = await screen.findByRole('region', { name: /Session basis/ });
    expect(within(group).getByRole('group', { name: 'Bounced sessions (per session)' })).toHaveTextContent('1/3 (33.3%)');
    expect(within(group).getByRole('group', { name: 'Session duration (median)' })).toHaveTextContent('30s');
    expect(screen.getByRole('region', { name: 'Traffic trend' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Points to check' })).toBeInTheDocument();
    await screen.findByText('Hero copy changed');
    expect(screen.getByText('2026-11-23T00:00:00Z')).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('Overview: a 503 on a valid range shows the English reason and retry; retry loads', async () => {
    const user = userEvent.setup();
    const overview = vi.fn().mockRejectedValueOnce(apiError(503, 'unavailable')).mockResolvedValueOnce(ex.overviewM1());
    const api = fakeApi({ overview });
    const { container } = inEnglish(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The server is temporarily unavailable. Try again shortly.');
    expect(koreanLeft(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('region', { name: /Session basis/ });
    // M1: unavailable fields read the English "not available yet", one session is singular.
    expect(screen.getAllByText('Not available yet').length).toBeGreaterThan(0);
    expect(koreanLeft(container)).toEqual([]);
  });

  it('Overview: invalid URL range shows the English validation message before any request', () => {
    const api = fakeApi();
    const { container } = inEnglish(<OverviewScreen api={api} siteId={SITE_ID} range={{ from: '2026-11-21', to: '2026-11-20' }} onRangeChange={vi.fn()} onStage={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The start date cannot be after the end date.');
    expect(api.overview).not.toHaveBeenCalled();
    expect(koreanLeft(container)).toEqual([]);
  });

  it('Overview: n = 1 reads singular in English (1 session, 1 bot event)', async () => {
    const res = ex.overviewM2();
    res.data.session_basis.sessions = 1;
    res.data.session_basis.bounce = { num: 1, den: 1, den_type: 'session', low_sample: true, rate: 1 };
    const api = fakeApi({ overview: vi.fn(async () => res) });
    inEnglish(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} stage="M2" />);
    const box = await screen.findByRole('region', { name: 'Points to check' });
    expect(box).toHaveTextContent('Small sample: 1 session in this period.');
    expect(box).toHaveTextContent('1 bot event,');
    // 1/1 is shown with the small-sample label, never as a bare 100%.
    const current = screen.getByRole('region', { name: /Session basis/ });
    const bounce = within(current).getByRole('group', { name: 'Bounced sessions (per session)' });
    expect(bounce).toHaveTextContent('1/1 (100.0%)');
    expect(bounce).toHaveTextContent('Small sample');
  });

  it('switching locale while a validation error is shown re-renders the error in the new language', async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    const { container } = render(
      <I18nProvider initial="ko">
        <LocaleSwitch />
        <OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} />
      </I18nProvider>,
    );
    await screen.findByRole('region', { name: /세션 기준/ });
    await user.clear(screen.getByLabelText('시작일'));
    await user.type(screen.getByLabelText('시작일'), '2026-13-01');
    await user.click(screen.getByRole('button', { name: '기간 적용' }));
    expect(screen.getByRole('alert')).toHaveTextContent('날짜 형식은 YYYY-MM-DD입니다.');
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Use the date format YYYY-MM-DD.');
    // The typed value is user input and stays as typed.
    expect(screen.getByLabelText('Start date')).toHaveValue('2026-13-01');
    expect(koreanLeft(container).filter((t) => t !== '한국어')).toEqual([]);
  });

  it('Pages (mixed scroll cohorts): headers, scroll notes and row texts in English; paths verbatim', async () => {
    const api = fakeApi({ pages: vi.fn(async () => ex.pagesMixed()) });
    const { container } = inEnglish(<PagesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Pageviews (P)' })).toBeInTheDocument();
    expect(table.textContent).toMatch(/sampling v2/);
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('Page detail: sections, transitions', async () => {
    const api = fakeApi();
    const { container } = inEnglish(<PageDetailScreen api={api} siteId={SITE_ID} path="/pricing" range={RANGE} onRangeChange={vi.fn()} />);
    await screen.findByRole('region', { name: 'Sections table' });
    expect((await screen.findAllByText(/previous paths/i)).length).toBeGreaterThan(0);
    expect(koreanLeft(container)).toEqual([]);
  });

  it('Pages uses the singular sampling v2 snapshot label for a one-snapshot row', async () => {
    const pages = ex.pages();
    pages.data.rows[0]!.scroll = { b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 1, den: 1 };
    const api = fakeApi({ pages: vi.fn(async () => pages) });
    inEnglish(<PagesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('row', { name: /^\/ / })).toHaveTextContent('(1 sampling v2 snapshot)');
  });

  it('Sources & devices: direct traffic label and device names in English', async () => {
    const sources = ex.sources();
    sources.data.utm = [{ source: 'newsletter', medium: null, campaign: '', sessions: 2 }];
    const api = fakeApi({ sources: vi.fn(async () => sources) });
    const { container } = inEnglish(<SourcesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onQueryChange={vi.fn()} />);
    await screen.findByRole('table', { name: 'Referrer hosts' });
    await screen.findByRole('table', { name: 'Device type' });
    const utm = await screen.findByRole('table', { name: 'UTM' });
    expect(within(utm).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Source', 'Medium', 'Campaign', 'Sessions (S, by entry)']);
    expect(within(utm).getByRole('row', { name: /newsletter \(none\) \(empty\) 2/ })).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
  });

  it('Goals: metrics, caveats and rule summaries in English; goal names verbatim', async () => {
    const api = fakeApi();
    const { container } = inEnglish(<GoalsScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} role="owner" />);
    expect((await screen.findAllByRole('group', { name: /Session conversion/ })).length).toBeGreaterThan(0);
    await screen.findByRole('link', { name: 'Create goal' });
    expect(koreanLeft(container)).toEqual([]);
  });

  it('Data quality: rejection reasons and attention points in English', async () => {
    const d = ex.dataQuality();
    d.data.rejected.too_large = 5;
    const api = fakeApi({ dataQuality: vi.fn(async () => d) });
    const { container } = inEnglish(<QualityScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const box = await screen.findByRole('region', { name: 'Points to check' });
    expect(box).toHaveTextContent(/Too large: 5/);
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});
