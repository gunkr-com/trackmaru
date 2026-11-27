// M3 site deletion (DELETE /sites/{id} with SiteDeleteRequest {confirm_name}, owner; architect ADR-007 addendum:
// exact name, no trim/case folding; 400 validation_failed /confirm_name; 202 DeletionAccepted; 503 unavailable).
// UX 설정과 동의: 202 = "삭제 요청이 접수되었습니다"; success is shown only when a later site list no longer has it.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DeletionAccepted, SiteList } from '@trackmaru/contracts/admin';
import { apiError, axeViolations, deferred, fakeApi } from '../../test-support/fake-client.ts';
import { ex, SITE_ID } from '../../test-support/examples.ts';
import { SiteDeletion } from './SiteDeletion.tsx';

const NAME = '삭제 확인용 이름';
const BTN = '사이트 삭제';
const ACCEPTED = '삭제 요청이 접수되었습니다.';

const listWithout = (): SiteList => ({ sites: ex.siteList().sites.filter((s) => s.site_id !== SITE_ID) });

function setup(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi({ listSites: vi.fn(async () => listWithout()), ...over });
  const onGone = vi.fn();
  const utils = render(<SiteDeletion api={api} site={ex.siteDetail()} onGone={onGone} />);
  return { ...utils, api, onGone, user: userEvent.setup() };
}

describe('SiteDeletion', () => {
  it('danger zone states what is removed and that it cannot be undone; axe clean', async () => {
    const { container } = setup();
    expect(screen.getByRole('heading', { name: '사이트 삭제' })).toBeInTheDocument();
    expect(screen.getByText(/되돌릴 수 없습니다/)).toBeInTheDocument();
    expect(screen.getByText('Synthetic A', { selector: 'code' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('exact name → DELETE with confirm_name; 202 accepted, then the list no longer has it → confirmed, go to list', async () => {
    const { user, api, onGone } = setup();
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.deleteSite).toHaveBeenCalledWith(SITE_ID, { confirm_name: 'Synthetic A' });
    expect(await screen.findByText(ACCEPTED)).toBeInTheDocument();
    expect(await screen.findByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeInTheDocument();
    // privacy CODE f2cf1b43 minor: ledger pseudonymous records stay; earlier backups and exported files are separate.
    expect(screen.getByText('삭제 원장에는 복원 후 삭제를 반영하기 위한 가명 기록이 계속 남습니다. 이전 DB 백업과 이미 내보낸 파일은 별도로 관리해야 합니다.')).toBeInTheDocument();
    expect(screen.queryByText(/물리 삭제 완료는 이 화면에서 확인할 수 없습니다/)).toBeNull();
    expect(api.listSites).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: BTN })).toBeNull(); // no second request
    await user.click(screen.getByRole('button', { name: '사이트 목록으로' }));
    expect(onGone).toHaveBeenCalled();
  });

  it.each([
    ['different case', 'synthetic a'],
    ['surrounding spaces', ' Synthetic A '],
    ['partial', 'Synthetic'],
  ])('name mismatch (%s) → field error, no request, input kept', async (_n, typed) => {
    const { user, api } = setup();
    await user.type(screen.getByLabelText(NAME), typed);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.deleteSite).not.toHaveBeenCalled();
    expect(screen.getByLabelText(NAME)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('사이트 이름이 정확히 같지 않습니다. 대소문자와 공백까지 같게 입력하세요.')).toBeInTheDocument();
    expect(screen.getByLabelText(NAME)).toHaveValue(typed);
  });

  it('still listed after 202 → stays "accepted", no success; re-check is offered', async () => {
    const listSites = vi.fn(async () => ex.siteList());
    const { user } = setup({ listSites });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByText(ACCEPTED)).toBeInTheDocument();
    expect(await screen.findByText(/사이트 목록에서 아직 사라지지 않았습니다/)).toBeInTheDocument();
    expect(screen.queryByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeNull();
    listSites.mockResolvedValueOnce(listWithout());
    await user.click(screen.getByRole('button', { name: '목록 다시 확인' }));
    expect(await screen.findByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeInTheDocument();
  });

  it('list reload fails after 202 → accepted state kept, result not claimed', async () => {
    const { user } = setup({ listSites: vi.fn(async () => Promise.reject(apiError(503, 'unavailable'))) });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByText(ACCEPTED)).toBeInTheDocument();
    expect(await screen.findByText(/사이트 목록을 불러오지 못해 삭제 결과를 확인하지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeNull();
  });

  it('pending: one request only, button disabled', async () => {
    const d = deferred<DeletionAccepted>();
    const { user, api } = setup({ deleteSite: vi.fn(() => d.promise) });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    const btn = screen.getByRole('button', { name: BTN });
    await user.click(btn);
    expect(btn).toBeDisabled();
    await user.click(btn);
    expect(api.deleteSite).toHaveBeenCalledTimes(1);
    d.resolve({ ledger_seq: 3 });
    expect(await screen.findByText(ACCEPTED)).toBeInTheDocument();
  });

  it('server 400 /confirm_name → field error, input kept', async () => {
    const { user } = setup({ deleteSite: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/confirm_name']))) });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText(NAME)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(NAME)).toHaveValue('Synthetic A');
  });

  it.each([
    [apiError(503, 'unavailable'), /삭제 요청이 접수되었는지 확인하지 못했습니다.*서버를 일시적으로 사용할 수 없습니다.*사이트 목록에서 남아 있는지 확인/],
    [apiError(0, null), /삭제 요청이 접수되었는지 확인하지 못했습니다/],
    [apiError(403, 'csrf'), /사이트를 삭제하지 못했습니다. 입력은 그대로 두었습니다. 보안 확인에 실패했습니다/],
    [apiError(403, 'forbidden'), /이 작업을 할 권한이 없습니다/],
    [apiError(401, 'unauthenticated'), /로그인이 만료되었습니다/],
  ])('error %# → alert, no list check, input kept', async (err, msg) => {
    const { user, api } = setup({ deleteSite: vi.fn(async () => Promise.reject(err)) });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(msg);
    expect(screen.queryByText(ACCEPTED)).toBeNull();
    expect(api.listSites).not.toHaveBeenCalled();
    expect(screen.getByLabelText(NAME)).toHaveValue('Synthetic A');
  });

  it('stale: unmounted before 202 → no list check', async () => {
    const d = deferred<DeletionAccepted>();
    const { user, api, unmount } = setup({ deleteSite: vi.fn(() => d.promise) });
    await user.type(screen.getByLabelText(NAME), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: BTN }));
    unmount();
    d.resolve({ ledger_seq: 3 });
    await Promise.resolve();
    await Promise.resolve();
    expect(api.listSites).not.toHaveBeenCalled();
  });
});

// Mock/real e2e regression (Linux Firefox m3 run): the confirmation label must not contain "사이트 이름", or
// getByLabel('사이트 이름') in the M2 specs matches two inputs on the settings screen.
it('the confirmation input label does not contain the general "사이트 이름" label text', () => {
  setup();
  expect(screen.queryAllByLabelText(/사이트 이름/)).toEqual([]);
});
