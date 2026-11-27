// Sources & devices (query sources + devices, M2). Both attribute each session in S to its entry pageview.
// Device values are stored slugs mapped for display (query-decisions r2 Q8); raw UA / addresses are never shown.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi, FORBIDDEN_WORDS } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { SourcesScreen } from './SourcesScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function devicesSlugs() {
  const d = ex.devices();
  d.data.device_type = [
    { value: 'desktop', sessions: 2 },
    { value: 'unknown', sessions: 1 },
  ];
  d.data.browser = [
    { value: 'chrome', sessions: 2 },
    { value: 'new_browser_x', sessions: 1 },
  ];
  d.data.os = [{ value: 'macos', sessions: 3 }];
  d.data.viewport = [{ value: 'md', sessions: 3 }];
  return d;
}

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof SourcesScreen>[0]> = {}) {
  const api = fakeApi({ devices: vi.fn(async () => devicesSlugs()), ...over });
  const onQueryChange = vi.fn();
  const utils = render(<SourcesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onQueryChange={onQueryChange} {...props} />);
  return { ...utils, api, onQueryChange, user: userEvent.setup() };
}

describe('SourcesScreen', () => {
  it('requests sources and devices with range + filters', async () => {
    const { api } = setup({}, { options: { filters: { path_group: 'blog' } } });
    await screen.findByRole('table', { name: '유입 호스트' });
    expect(api.sources).toHaveBeenCalledWith(SITE_ID, { ...RANGE, path_group: 'blog' });
    expect(api.devices).toHaveBeenCalledWith(SITE_ID, { ...RANGE, path_group: 'blog' });
  });

  it('referrers: null host = 직접 / 유입 정보 없음, host verbatim, session basis in headers; axe clean', async () => {
    const { container } = setup();
    const t = await screen.findByRole('table', { name: '유입 호스트' });
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['유입 호스트', '세션 (S, 진입 기준)', '방문자 (S)', '필터']);
    expect(within(t).getByRole('row', { name: /^직접 \/ 유입 정보 없음 2 1/ })).toBeInTheDocument();
    expect(within(t).getByRole('row', { name: /^search\.example 1 1/ })).toBeInTheDocument();
    expect(screen.getByText(/세션의 첫 페이지뷰\(진입\) 기준/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('row filter buttons: direct → source "" ; device → device, keeping other filters', async () => {
    const { user, onQueryChange } = setup({}, { options: { filters: { path_group: 'blog' } } });
    await user.click(await screen.findByRole('button', { name: '직접 / 유입 정보 없음으로 필터' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ filters: { path_group: 'blog', source: '' } });
    await user.click(screen.getByRole('button', { name: '데스크톱으로 필터' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ filters: { path_group: 'blog', device: 'desktop' } });
  });

  it('UTM: empty → message; null → (없음), "" → (빈 값)', async () => {
    const a = setup();
    expect(await screen.findByText('UTM 값이 있는 세션이 없습니다.')).toBeInTheDocument();
    a.unmount();
    const s = ex.sources();
    s.data.utm = [{ source: 'newsletter', medium: null, campaign: '', sessions: 2 }];
    setup({ sources: vi.fn(async () => s) });
    const t = await screen.findByRole('table', { name: 'UTM' });
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['소스', '매체', '캠페인', '세션 (S, 진입 기준)']);
    expect(within(t).getByRole('row', { name: /newsletter \(없음\) \(빈 값\) 2/ })).toBeInTheDocument();
  });

  it('devices: slugs mapped to display names, unknown slugs verbatim, viewport buckets', async () => {
    setup();
    expect(within(await screen.findByRole('table', { name: '기기 유형' })).getByRole('row', { name: /^데스크톱 2/ })).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: '기기 유형' })).getByRole('row', { name: /^알 수 없음 1/ })).toBeInTheDocument();
    const b = screen.getByRole('table', { name: '브라우저' });
    expect(within(b).getByRole('row', { name: /^Chrome 2/ })).toBeInTheDocument();
    expect(within(b).getByRole('row', { name: /^new_browser_x 1/ })).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: '운영체제' })).getByRole('row', { name: /^macOS 3/ })).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: '뷰포트 구간' })).getByRole('row', { name: /^md \(768–991px\) 3/ })).toBeInTheDocument();
    expect(screen.getByText(/원본 UA·주소는 저장하거나 표시하지 않습니다/)).toBeInTheDocument();
  });

  it('collected host strings stay text', async () => {
    const s = ex.sources();
    s.data.referrers[1]!.host = '<img src=x onerror=alert(1)>';
    const { container } = setup({ sources: vi.fn(async () => s) });
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('empty period vs filtered empty', async () => {
    const s = ex.sources();
    s.data.referrers = [];
    const d = devicesSlugs();
    d.data.device_type = [];
    d.data.browser = [];
    d.data.os = [];
    d.data.viewport = [];
    const a = setup({ sources: vi.fn(async () => s), devices: vi.fn(async () => d) });
    expect(await screen.findByText('이 기간에 시작한 세션이 없습니다.')).toBeInTheDocument();
    a.unmount();
    const b = setup({ sources: vi.fn(async () => s), devices: vi.fn(async () => d) }, { options: { filters: { device: 'tablet' } } });
    expect(await screen.findByText('필터 조건에 맞는 데이터가 없습니다.')).toBeInTheDocument();
    await b.user.click(screen.getAllByRole('button', { name: '필터 해제' }).at(-1)!);
    expect(b.onQueryChange).toHaveBeenLastCalledWith({ filters: undefined });
  });

  it('forbidden words (국가 etc.) never appear', async () => {
    setup();
    await screen.findByRole('table', { name: '유입 호스트' });
    for (const w of FORBIDDEN_WORDS) expect(document.body.textContent).not.toContain(w);
  });
});
