// Members (admin-api.md, owner only: GET/POST/PATCH/DELETE). Invite token shown once (7-day expiry, server ISO);
// last owner cannot be demoted or removed (409 conflict).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, deferred, fakeApi } from '../../test-support/fake-client.ts';
import { ex, SITE_ID } from '../../test-support/examples.ts';
import { MembersSettings } from './MembersSettings.tsx';

const OWNER = '00000000-0000-4000-8000-000000000400';

function setup(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const utils = render(<MembersSettings api={api} siteId={SITE_ID} />);
  return { ...utils, api, user: userEvent.setup() };
}

describe('MembersSettings', () => {
  it('lists members with role and pending state; axe clean', async () => {
    const { container } = setup();
    const t = await screen.findByRole('table', { name: '구성원' });
    expect(within(t).getByRole('row', { name: /owner\.one/ })).toHaveTextContent('참여 중');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('invite shows the token once with the server expiry (Z = UTC) and can be dismissed', async () => {
    const { user, api } = setup();
    await user.type(await screen.findByLabelText('로그인 ID'), 'viewer_two');
    await user.selectOptions(screen.getByLabelText('역할'), 'viewer');
    await user.click(screen.getByRole('button', { name: '초대' }));
    expect(api.inviteMember).toHaveBeenCalledWith(SITE_ID, { login: 'viewer_two', role: 'viewer' });
    const box = await screen.findByRole('region', { name: '초대 토큰' });
    expect(within(box).getByText('iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii')).toBeInTheDocument();
    expect(within(box).getByText('2026-11-20T00:00:00Z')).toBeInTheDocument();
    expect(within(box).getByText(/지금 한 번만 보입니다/)).toBeInTheDocument();
    expect(within(box).getByText(/Z는 UTC/)).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: '토큰 숨기기' }));
    expect(screen.queryByText('iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii')).toBeNull();
  });

  it('role change and remove; last owner 409 → explanation', async () => {
    const updateMemberRole = vi.fn(async () => Promise.reject(apiError(409, 'conflict')));
    const { user } = setup({ updateMemberRole });
    await user.selectOptions(await screen.findByLabelText('owner.one 역할'), 'viewer');
    expect(updateMemberRole).toHaveBeenCalledWith(SITE_ID, OWNER, { role: 'viewer' });
    expect(await screen.findByText('마지막 owner는 강등하거나 내보낼 수 없습니다. 다른 owner를 먼저 지정하세요.')).toBeInTheDocument();
    expect(screen.getByLabelText('owner.one 역할')).toHaveValue('owner');
  });

  it('remove asks for confirmation', async () => {
    const { user, api } = setup();
    await user.click(await screen.findByRole('button', { name: 'owner.one 내보내기' }));
    expect(api.removeMember).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '내보내기 확인' }));
    expect(api.removeMember).toHaveBeenCalledWith(SITE_ID, OWNER);
  });

  it('invalid login blocked client-side', async () => {
    const { user, api } = setup();
    await user.type(await screen.findByLabelText('로그인 ID'), 'A B');
    await user.click(screen.getByRole('button', { name: '초대' }));
    expect(screen.getByText(/3~64자/)).toBeInTheDocument();
    expect(api.inviteMember).not.toHaveBeenCalled();
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 members', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('invite %#', async (err, re) => {
    const { user } = setup({ inviteMember: vi.fn(async () => Promise.reject(err)) });
    await user.type(await screen.findByLabelText('로그인 ID'), 'viewer_two');
    await user.click(screen.getByRole('button', { name: '초대' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
    expect(screen.getByLabelText('로그인 ID')).toHaveValue('viewer_two');
  });
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('role change %#', async (err, re) => {
    const { user } = setup({ updateMemberRole: vi.fn(async () => Promise.reject(err)) });
    await user.selectOptions(await screen.findByLabelText('owner.one 역할'), 'viewer');
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('remove %#', async (err, re) => {
    const { user } = setup({ removeMember: vi.fn(async () => Promise.reject(err)) });
    await user.click(await screen.findByRole('button', { name: 'owner.one 내보내기' }));
    await user.click(screen.getByRole('button', { name: '내보내기 확인' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});

// QA O-2 (t1tw): changing one's own access. After the server accepts a self demotion or self removal the app
// refreshes Me (onSelfChanged) so owner-only controls go away; the server still decides permissions.
// A role change in progress blocks further role changes and removals (no duplicate requests).
describe('QA O-2 own access and role change pending', () => {
  const SELF = '00000000-0000-4000-8000-000000000400';
  it('self demotion success → onSelfChanged; another member change does not call it', async () => {
    const onSelfChanged = vi.fn();
    const two = { members: [...ex.members().members, { user_id: '00000000-0000-4000-8000-000000000401', login: 'viewer.two', role: 'viewer' as const, pending: false }] };
    const api = fakeApi({ listMembers: vi.fn(async () => two), updateMemberRole: vi.fn(async () => two) });
    const user = userEvent.setup();
    render(<MembersSettings api={api} siteId={SITE_ID} selfId={SELF} onSelfChanged={onSelfChanged} />);
    await user.selectOptions(await screen.findByLabelText('viewer.two 역할'), 'owner');
    await screen.findByText(/viewer.two 역할을 owner로 바꿨습니다/);
    expect(onSelfChanged).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('owner.one 역할'), 'viewer');
    await waitFor(() => expect(onSelfChanged).toHaveBeenCalledOnce());
  });

  it('self removal success → onSelfChanged', async () => {
    const onSelfChanged = vi.fn();
    const api = fakeApi();
    const user = userEvent.setup();
    render(<MembersSettings api={api} siteId={SITE_ID} selfId={SELF} onSelfChanged={onSelfChanged} />);
    await user.click(await screen.findByRole('button', { name: 'owner.one 내보내기' }));
    await user.click(screen.getByRole('button', { name: '내보내기 확인' }));
    await waitFor(() => expect(onSelfChanged).toHaveBeenCalledOnce());
  });

  it('failed self demotion (409 last owner) → no access refresh', async () => {
    const onSelfChanged = vi.fn();
    const { user } = setupWith({ updateMemberRole: vi.fn(async () => Promise.reject(apiError(409, 'conflict'))) }, onSelfChanged);
    await user.selectOptions(await screen.findByLabelText('owner.one 역할'), 'viewer');
    await screen.findByText(/마지막 owner는/);
    expect(onSelfChanged).not.toHaveBeenCalled();
  });

  it('while a role change runs, role selects and remove buttons are disabled and a second change sends nothing', async () => {
    const d = deferred<ReturnType<typeof ex.members>>();
    const updateMemberRole = vi.fn(() => d.promise);
    const { user } = setupWith({ updateMemberRole }, vi.fn());
    const sel = await screen.findByLabelText('owner.one 역할');
    await user.selectOptions(sel, 'viewer');
    expect(sel).toBeDisabled();
    expect(screen.getByRole('button', { name: 'owner.one 내보내기' })).toBeDisabled();
    await user.selectOptions(sel, 'owner').catch(() => undefined);
    expect(updateMemberRole).toHaveBeenCalledTimes(1);
    d.resolve(ex.members());
    await waitFor(() => expect(sel).toBeEnabled());
  });

  function setupWith(over: Parameters<typeof fakeApi>[0], onSelfChanged: () => void) {
    const api = fakeApi(over);
    render(<MembersSettings api={api} siteId={SITE_ID} selfId={SELF} onSelfChanged={onSelfChanged} />);
    return { api, user: userEvent.setup() };
  }
});
