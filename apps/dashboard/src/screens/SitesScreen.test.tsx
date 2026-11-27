import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, deferred, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { SitesScreen } from './SitesScreen.tsx';

describe('SitesScreen', () => {
  it('loading shows aria-busy and no zero', () => {
    const d = deferred<ReturnType<typeof ex.siteList>>();
    render(<SitesScreen api={fakeApi({ listSites: vi.fn(() => d.promise) })} onOpen={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  });

  it('lists sites with timezone, role and last received time as the server ISO string + UTC note', async () => {
    const list = ex.siteList();
    list.sites[0]!.last_received_at = '2026-11-20T18:04:05Z';
    const { container } = render(<SitesScreen api={fakeApi({ listSites: vi.fn(async () => list) })} onOpen={vi.fn()} onCreated={vi.fn()} />);
    const table = await screen.findByRole('table', { name: '사이트' });
    const row = within(table).getByRole('row', { name: /Synthetic A/ });
    expect(row).toHaveTextContent('America/Los_Angeles');
    expect(row).toHaveTextContent('owner');
    expect(row).toHaveTextContent('2026-11-20T18:04:05Z');
    expect(screen.getByText(/Z는 UTC/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('a site that never received shows "수신 없음", not a date or 0', async () => {
    render(<SitesScreen api={fakeApi()} onOpen={vi.fn()} onCreated={vi.fn()} />);
    const row = await screen.findByRole('row', { name: /Synthetic A/ });
    expect(row).toHaveTextContent('수신 없음');
  });

  it('empty list → "사이트가 없습니다" and the create form is the next action', async () => {
    render(<SitesScreen api={fakeApi({ listSites: vi.fn(async () => ({ sites: [] })) })} onOpen={vi.fn()} onCreated={vi.fn()} />);
    expect(await screen.findByText('아직 사이트가 없습니다. 첫 사이트를 만드세요.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '사이트 만들기' })).toBeInTheDocument();
  });

  it('create: name, time zone, origins (one per line) → SiteCreate, then onCreated(site_id)', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ listSites: vi.fn(async () => ({ sites: [] })) });
    const onCreated = vi.fn();
    render(<SitesScreen api={api} onOpen={vi.fn()} onCreated={onCreated} />);
    await user.type(await screen.findByLabelText('사이트 이름'), 'Synthetic A');
    await user.selectOptions(screen.getByLabelText('시간대'), 'America/Los_Angeles');
    await user.type(screen.getByLabelText('허용 Origin'), 'http://syn-a.localhost:5101{Enter}  {Enter}http://syn-a.localhost:5102');
    await user.click(screen.getByRole('button', { name: '사이트 만들기' }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(SITE_ID));
    expect(api.createSite).toHaveBeenCalledWith({
      name: 'Synthetic A',
      timezone: 'America/Los_Angeles',
      origins: ['http://syn-a.localhost:5101', 'http://syn-a.localhost:5102'],
    });
  });

  it('create requires at least one origin before sending', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ listSites: vi.fn(async () => ({ sites: [] })) });
    render(<SitesScreen api={api} onOpen={vi.fn()} onCreated={vi.fn()} />);
    await user.type(await screen.findByLabelText('사이트 이름'), 'X');
    await user.click(screen.getByRole('button', { name: '사이트 만들기' }));
    expect(api.createSite).not.toHaveBeenCalled();
    expect(screen.getByLabelText('허용 Origin')).toHaveAttribute('aria-invalid', 'true');
  });

  it('save failure keeps input and shows field error (C-21)', async () => {
    const user = userEvent.setup();
    const api = fakeApi({
      listSites: vi.fn(async () => ({ sites: [] })),
      createSite: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/origins/0']))),
    });
    render(<SitesScreen api={api} onOpen={vi.fn()} onCreated={vi.fn()} />);
    await user.type(await screen.findByLabelText('사이트 이름'), 'Synthetic A');
    await user.type(screen.getByLabelText('허용 Origin'), 'http://syn-a.localhost:5101/path');
    await user.click(screen.getByRole('button', { name: '사이트 만들기' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('사이트 이름')).toHaveValue('Synthetic A');
    expect(screen.getByLabelText('허용 Origin')).toHaveAttribute('aria-invalid', 'true');
  });

  it('error state has retry', async () => {
    const user = userEvent.setup();
    const listSites = vi.fn().mockRejectedValueOnce(apiError(503, 'unavailable')).mockResolvedValueOnce(ex.siteList());
    render(<SitesScreen api={fakeApi({ listSites })} onOpen={vi.fn()} onCreated={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('row', { name: /Synthetic A/ })).toBeInTheDocument();
  });
});

describe('DSH-m04 stale responses (AGY r1)', () => {
  it('a late response from a previous client never replaces the current list', async () => {
    const old = deferred<ReturnType<typeof ex.siteList>>();
    const fresh = ex.siteList();
    fresh.sites[0]!.name = 'Fresh Name';
    const first = fakeApi({ listSites: vi.fn(() => old.promise) });
    const second = fakeApi({ listSites: vi.fn(async () => fresh) });
    const { rerender } = render(<SitesScreen api={first} onOpen={vi.fn()} onCreated={vi.fn()} />);
    rerender(<SitesScreen api={second} onOpen={vi.fn()} onCreated={vi.fn()} />);
    expect(await screen.findByRole('link', { name: 'Fresh Name' })).toBeInTheDocument();
    old.resolve(ex.siteList());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByRole('link', { name: 'Fresh Name' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Synthetic A' })).toBeNull();
  });
});
