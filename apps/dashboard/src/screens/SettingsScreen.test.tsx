// Settings (UX 설정, owner changes; viewer reads). members, internal-ranges and config-history are owner-only even
// for GET, so viewers do not see those sections and no request is sent (dashboard-test-plan settings row).
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { SettingsScreen } from './SettingsScreen.tsx';

function setup(role: 'owner' | 'viewer', over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const onSiteChanged = vi.fn();
  const utils = render(<SettingsScreen api={api} siteId={SITE_ID} role={role} onSiteChanged={onSiteChanged} />);
  return { ...utils, api, onSiteChanged, user: userEvent.setup() };
}

describe('SettingsScreen', () => {
  it('owner: all sections, including owner-only ones; axe clean', async () => {
    const { api, container } = setup('owner');
    expect(await screen.findByLabelText('사이트 이름')).toHaveValue('Synthetic A');
    expect(await screen.findByRole('heading', { name: '구성원' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '내부 IP 대역' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '설정 이력' })).toBeInTheDocument();
    expect(api.listMembers).toHaveBeenCalled();
    expect(api.getInternalRanges).toHaveBeenCalled();
    expect(api.configHistory).toHaveBeenCalled();
    await screen.findByRole('table', { name: '설정 이력' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('viewer: read-only sections; owner-only sections hidden and never requested', async () => {
    const { api } = setup('viewer');
    expect(await screen.findByText('Synthetic A')).toBeInTheDocument();
    expect(await screen.findByText('1. 정규화 /order/:id')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '구성원' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '내부 IP 대역' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '설정 이력' })).toBeNull();
    expect(screen.getByText('구성원·내부 IP 대역·설정 이력은 owner만 볼 수 있습니다.')).toBeInTheDocument();
    // QA O-7: the owner-only notice is shown exactly once on the screen.
    expect(screen.getAllByText('설정은 owner만 바꿀 수 있습니다.')).toHaveLength(1);
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(api.getInternalRanges).not.toHaveBeenCalled();
    expect(api.configHistory).not.toHaveBeenCalled();
  });

  it('after a save the site is reloaded and the app is told (name in the top bar)', async () => {
    const renamed = ex.siteDetail();
    renamed.name = 'Renamed';
    const getSite = vi.fn().mockResolvedValueOnce(ex.siteDetail()).mockResolvedValue(renamed);
    const { user, onSiteChanged } = setup('owner', { getSite });
    const name = await screen.findByLabelText('사이트 이름');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByText('저장했습니다.')).toBeInTheDocument();
    expect(getSite).toHaveBeenCalledTimes(2);
    expect(onSiteChanged).toHaveBeenCalled();
  });
});

// QA O-4: every state-changing settings request is recorded in site_config_history (admin-api.md), so the history
// section reloads after each successful change on this screen.
describe('QA O-4 config history reloads after a change', () => {
  type Act = (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  const cases: Array<[string, Act]> = [
    ['site settings', async (user) => {
      const name = await screen.findByLabelText('사이트 이름');
      await user.clear(name);
      await user.type(name, 'Renamed');
      await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
      await screen.findByText('저장했습니다.');
    }],
    ['origins', async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Origin 저장' }));
      await screen.findByText(/Origin을 저장했습니다/);
    }],
    ['key rotation', async (user) => {
      await user.click(await screen.findByRole('button', { name: '키 교체' }));
      await user.click(screen.getByRole('button', { name: '교체 확인' }));
      await screen.findByText(/새 키를 발급했습니다/);
    }],
    ['path rules', async (user) => {
      await screen.findByLabelText('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
      await user.click(screen.getByRole('button', { name: '경로 규칙 저장' }));
      await screen.findByText('경로 규칙을 저장했습니다.');
    }],
    ['custom prop key', async (user) => {
      await user.type(await screen.findByLabelText('키'), 'plan_tier');
      await user.click(screen.getByRole('button', { name: '속성 키 등록' }));
      await screen.findByText('속성 키를 등록했습니다.');
    }],
    ['internal ranges', async (user) => {
      await screen.findByLabelText('내부 IP 대역 (CIDR, 한 줄에 하나)');
      await user.click(screen.getByRole('button', { name: '내부 IP 대역 저장' }));
      await screen.findByText('내부 IP 대역을 저장했습니다.');
    }],
    ['member invite', async (user) => {
      await user.type(await screen.findByLabelText('로그인 ID'), 'viewer_two');
      await user.click(screen.getByRole('button', { name: '초대' }));
      await screen.findByRole('region', { name: '초대 토큰' });
    }],
  ];
  it.each(cases)('%s', async (_name, act) => {
    const { api, user } = setup('owner');
    await screen.findByRole('table', { name: '설정 이력' });
    expect(api.configHistory).toHaveBeenCalledTimes(1);
    await act(user);
    await waitFor(() => expect(api.configHistory).toHaveBeenCalledTimes(2));
  });

  it('a failed change does not reload the history', async () => {
    const { api, user } = setup('owner', { putPathRules: vi.fn(async () => Promise.reject(new Error('x'))) });
    await screen.findByRole('table', { name: '설정 이력' });
    await user.click(await screen.findByRole('button', { name: '경로 규칙 저장' }));
    await screen.findByText(/반영되었는지 알 수 없습니다/);
    expect(api.configHistory).toHaveBeenCalledTimes(1);
  });
});

describe('QA O-5 redeploy warning survives the site reload after the next save', () => {
  it('query_allow saved, site reloads with it, then the name saved → warning still shown', async () => {
    const saved = ex.siteDetail();
    saved.settings = { ...saved.settings, query_allow: ['ref'] }; // QA O-8: contract-allowed key for a success

    const getSite = vi.fn().mockResolvedValueOnce(ex.siteDetail()).mockResolvedValue(saved);
    const { api, user } = setup('owner', { getSite });
    await user.type(await screen.findByLabelText('쿼리 허용 키 (한 줄에 하나)'), '{enter}ref');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByText(/새 스니펫을 사이트에 다시 배포해 주세요/)).toBeInTheDocument();
    await waitFor(() => expect(getSite).toHaveBeenCalledTimes(2));
    const name = screen.getByLabelText('사이트 이름');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    await waitFor(() => expect(api.updateSite).toHaveBeenLastCalledWith(SITE_ID, { name: 'Renamed' }));
    await waitFor(() => expect(getSite).toHaveBeenCalledTimes(3));
    expect(screen.getByText(/새 스니펫을 사이트에 다시 배포해 주세요/)).toBeInTheDocument();
  });
});

// M3: export, visitor deletion and site deletion are owner-only (export GET is owner-only too, UX viewer row).
describe('M3 owner-only data sections', () => {
  it('owner: export, data deletion and site deletion are shown, site deletion last', async () => {
    setup('owner');
    const exp = await screen.findByRole('heading', { name: '데이터 내보내기' });
    const del = screen.getByRole('heading', { name: '데이터 삭제' });
    const site = screen.getByRole('heading', { name: '사이트 삭제' });
    const all = screen.getAllByRole('heading', { level: 2 });
    expect(all[all.length - 1]).toBe(site);
    expect(exp.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('viewer: none of them, a notice instead, and no M3 request', async () => {
    const { api } = setup('viewer');
    expect(await screen.findByText('Synthetic A')).toBeInTheDocument();
    for (const name of ['데이터 내보내기', '데이터 삭제', '사이트 삭제']) expect(screen.queryByRole('heading', { name })).toBeNull();
    expect(screen.getByText('내보내기·데이터 삭제·사이트 삭제는 owner만 할 수 있습니다.')).toBeInTheDocument();
    expect(api.exportData).not.toHaveBeenCalled();
    expect(api.requestVisitorDeletion).not.toHaveBeenCalled();
    expect(api.deleteSite).not.toHaveBeenCalled();
  });

  it('site deleted: no site/history reload on this screen; "사이트 목록으로" tells the app', async () => {
    const api = fakeApi({ listSites: vi.fn(async () => ({ sites: [] })) });
    const onSiteDeleted = vi.fn();
    render(<SettingsScreen api={api} siteId={SITE_ID} role="owner" onSiteDeleted={onSiteDeleted} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('삭제 확인용 이름'), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: '사이트 삭제' }));
    await user.click(await screen.findByRole('button', { name: '사이트 목록으로' }));
    expect(onSiteDeleted).toHaveBeenCalledTimes(1);
    expect(api.getSite).toHaveBeenCalledTimes(1);
    expect(api.configHistory).toHaveBeenCalledTimes(1);
  });
});
