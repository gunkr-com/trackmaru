import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { Shell } from './Shell.tsx';

const site = ex.siteList().sites[0]!;

function setup(stage: 'M1' | 'M2' | null = 'M1') {
  const onNavigate = vi.fn();
  const onLogout = vi.fn();
  const utils = render(
    <Shell
      login="owner.one"
      site={site}
      stage={stage}
      current="overview"
      period={{ from: '2026-11-14', to: '2026-11-20' }}
      onNavigate={onNavigate}
      onLogout={onLogout}
    >
      <h1>개요</h1>
    </Shell>,
  );
  return { ...utils, onNavigate, onLogout };
}

describe('Shell (UI_GUIDE 레이아웃, C-01)', () => {
  it('top bar shows site, period, site time zone and bot/internal exclusion', () => {
    setup();
    const bar = screen.getByRole('region', { name: '조회 조건' });
    expect(bar).toHaveTextContent('Synthetic A');
    expect(bar).toHaveTextContent('2026-11-14 ~ 2026-11-20');
    expect(bar).toHaveTextContent('America/Los_Angeles');
    expect(bar).toHaveTextContent('봇·내부 트래픽 제외');
  });

  it('M1 stage hides M2 menu items (pages, goals, sources·devices, data quality)', () => {
    setup('M1');
    const nav = screen.getByRole('navigation', { name: '사이트 메뉴' });
    const names = within(nav).getAllByRole('link').map((a) => a.textContent);
    expect(names).toEqual(['개요', '설치', '사이트 목록']);
  });

  it('current page is marked with aria-current and links carry real hrefs', () => {
    setup();
    const link = screen.getByRole('link', { name: '개요' });
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(link).toHaveAttribute('href', `/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
  });

  it('mobile drawer button toggles the menu with aria-expanded; Escape closes and returns focus', async () => {
    const user = userEvent.setup();
    setup();
    const toggle = screen.getByRole('button', { name: '메뉴' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  });

  it('logout button calls onLogout; no axe violations', async () => {
    const { container, onLogout } = setup();
    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(onLogout).toHaveBeenCalledOnce();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('Shell M2 menu (UI_GUIDE 메뉴; shown only when the server stage is M2)', () => {
  function m2(current: Parameters<typeof Shell>[0]['current'] = 'pages', query?: Parameters<typeof Shell>[0]['query']) {
    const onNavigate = vi.fn();
    render(
      <Shell login="owner.one" site={site} stage="M2" current={current} period={{ from: '2026-11-14', to: '2026-11-20' }} query={query} onNavigate={onNavigate} onLogout={vi.fn()}>
        <h1>x</h1>
      </Shell>,
    );
    return { onNavigate, nav: screen.getByRole('navigation', { name: '사이트 메뉴' }) };
  }

  it('M2: 개요, 페이지, 목표, 유입·기기, 데이터 품질, 설정, then 설치 and 사이트 목록', () => {
    const { nav } = m2();
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['개요', '페이지', '목표', '유입·기기', '데이터 품질', '설정', '설치', '사이트 목록']);
    expect(within(nav).getByRole('link', { name: '페이지' })).toHaveAttribute('aria-current', 'page');
  });

  it('analysis links carry the shared query state (period, compare, filters incl. direct source "")', () => {
    const { nav } = m2('overview', { from: '2026-11-14', to: '2026-11-20', compare: true, filters: { source: '', device: 'mobile' } });
    const q = '?from=2026-11-14&to=2026-11-20&compare=previous&source=&device=mobile';
    expect(within(nav).getByRole('link', { name: '페이지' })).toHaveAttribute('href', `/sites/${SITE_ID}/pages${q}`);
    expect(within(nav).getByRole('link', { name: '데이터 품질' })).toHaveAttribute('href', `/sites/${SITE_ID}/quality${q}`);
    expect(within(nav).getByRole('link', { name: '설정' })).toHaveAttribute('href', `/sites/${SITE_ID}/settings`);
  });

  it('page detail and goal editor mark their parent menu item as current', () => {
    const { nav } = m2('goals');
    expect(within(nav).getByRole('link', { name: '목표' })).toHaveAttribute('aria-current', 'page');
  });

  it('active filters are shown in the top bar with a clear-filters action', async () => {
    const user = userEvent.setup();
    const { onNavigate } = m2('pages', { from: '2026-11-14', to: '2026-11-20', filters: { source: '', device: 'mobile', path_group: 'blog' } });
    const bar = screen.getByRole('region', { name: '조회 조건' });
    expect(within(bar).getByText('필터')).toBeInTheDocument();
    expect(within(bar).getByText(/유입: 직접 \/ 유입 정보 없음/)).toBeInTheDocument();
    expect(within(bar).getByText(/기기: 모바일/)).toBeInTheDocument();
    expect(within(bar).getByText(/경로 그룹: blog/)).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: '필터 해제' }));
    expect(onNavigate).toHaveBeenCalledWith(`/sites/${SITE_ID}/pages?from=2026-11-14&to=2026-11-20`);
  });
});
