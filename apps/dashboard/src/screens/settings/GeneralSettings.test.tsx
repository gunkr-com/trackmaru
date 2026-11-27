// Site settings (PATCH /sites/{id}, owner). UX 설정과 동의: snippet redeploy warning for respect_signals/query_allow,
// time zone recomputed at query time (retroactive), retention default is not an operational approval.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { ex, SITE_ID } from '../../test-support/examples.ts';
import { GeneralSettings } from './GeneralSettings.tsx';

function setup(role: 'owner' | 'viewer' = 'owner', over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const onSaved = vi.fn();
  const utils = render(<GeneralSettings api={api} site={ex.siteDetail()} role={role} onSaved={onSaved} />);
  return { ...utils, api, onSaved, user: userEvent.setup() };
}

const REDEPLOY = '설정 변경은 이미 설치된 스니펫에 자동 반영되지 않습니다. 새 스니펫을 사이트에 다시 배포해 주세요.';

describe('GeneralSettings', () => {
  it('viewer: read-only values, no form controls', () => {
    setup('viewer');
    expect(screen.getByText('Synthetic A')).toBeInTheDocument();
    expect(screen.getByText('America/Los_Angeles')).toBeInTheDocument();
    expect(screen.getByText(/395일/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '사이트 설정 저장' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('QA O-7: viewer section does not repeat the owner-only notice (SettingsScreen shows it once)', () => {
    setup('viewer');
    expect(screen.queryByText('설정은 owner만 바꿀 수 있습니다.')).toBeNull();
  });

  it('retention shows the local default without claiming an operational approval', () => {
    setup();
    expect(screen.getByText(/로컬 기본값이며 실제 운영 승인 값이 아닙니다/)).toBeInTheDocument();
  });

  // t1tw: no development stage name in the product; state the real rule (next cleanup run or server restart;
  // a longer period does not bring back data already removed).
  it.each(['owner', 'viewer'] as const)('%s: retention rule wording, no stage name', (role) => {
    const { container } = setup(role);
    expect(screen.getByText(/변경한 보존 기간은 다음 정리 작업이나 서버 재시작 뒤에 반영되며, 늘려도 이미 지운 데이터는 복원되지 않습니다/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/M3/);
  });

  it('owner saves only changed fields; name change has no redeploy warning', async () => {
    const { user, api, onSaved, container } = setup();
    await user.clear(screen.getByLabelText('사이트 이름'));
    await user.type(screen.getByLabelText('사이트 이름'), 'Renamed');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenCalledWith(SITE_ID, { name: 'Renamed' });
    expect(onSaved).toHaveBeenCalled();
    expect(await screen.findByText('저장했습니다.')).toBeInTheDocument();
    expect(screen.queryByText(REDEPLOY)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('respect_signals / query_allow change → full settings object + redeploy warning', async () => {
    const { user, api } = setup();
    await user.click(screen.getByRole('checkbox', { name: '브라우저의 GPC·DNT 신호 존중' }));
    // QA O-8: a success value must be a key the contract allows ('ref_code' hits the forbidden `(^|_)code(_|$)` rule).
    await user.type(screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)'), 'ref');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenCalledWith(SITE_ID, { settings: { respect_signals: false, query_allow: ['ref'] } });
    expect(await screen.findByText(REDEPLOY)).toBeInTheDocument();
  });

  it('time zone help says dates are recomputed at query time (retroactive)', async () => {
    const { user, api } = setup();
    expect(screen.getByText(/조회할 때 날짜를 다시 계산합니다/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('시간대'), 'UTC');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenCalledWith(SITE_ID, { timezone: 'UTC' });
  });

  it('nothing changed → no request', async () => {
    const { user, api } = setup();
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).not.toHaveBeenCalled();
    expect(screen.getByText('바뀐 값이 없습니다.')).toBeInTheDocument();
  });

  it('invalid query key blocked client-side; server forbidden_prop_key shown on the field, input kept', async () => {
    const updateSite = vi.fn(async () => Promise.reject(apiError(400, 'forbidden_prop_key', ['/settings/query_allow/0'])));
    const { user } = setup('owner', { updateSite });
    await user.type(screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)'), 'Bad Key');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(screen.getByText(/소문자·숫자·_로 32자까지/)).toBeInTheDocument();
    expect(updateSite).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)'));
    await user.type(screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)'), 'user_email');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByText(/개인을 식별하거나 인증에 쓰일 수 있는 키는 허용할 수 없습니다/)).toBeInTheDocument();
    expect(screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)')).toHaveValue('user_email');
  });

  it('QA O-8: a well-formed but forbidden key (ref_code, real server 400 forbidden_prop_key) → field invalid, input kept, no redeploy warning', async () => {
    const updateSite = vi.fn(async () => Promise.reject(apiError(400, 'forbidden_prop_key', ['/settings/query_allow/0'])));
    const { user, onSaved } = setup('owner', { updateSite });
    const field = screen.getByLabelText('쿼리 허용 키 (한 줄에 하나)');
    await user.type(field, 'ref_code');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(updateSite).toHaveBeenCalledWith(SITE_ID, { settings: { respect_signals: true, query_allow: ['ref_code'] } });
    expect(await screen.findByText(/개인을 식별하거나 인증에 쓰일 수 있는 키는 허용할 수 없습니다/)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('ref_code');
    expect(screen.queryByText(REDEPLOY)).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 site settings save', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
    [apiError(500, 'internal'), UNKNOWN],
  ])('%#', async (err, re) => {
    const { user } = setup('owner', { updateSite: vi.fn(async () => Promise.reject(err)) });
    const name = screen.getByLabelText('사이트 이름');
    await user.clear(name);
    await user.type(name, 'New');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
    expect(screen.getByLabelText('사이트 이름')).toHaveValue('New');
  });
});

// QA O-5: once a saved change needs a snippet redeploy, a later save of another field does not hide the warning
// (the dashboard cannot know whether the snippet was redeployed; no "deployed" UI is invented).
describe('QA O-5 redeploy warning stays', () => {
  it('respect_signals saved (site prop updated like the server answer), then only the name saved → warning still shown', async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    const before = ex.siteDetail();
    const { rerender } = render(<GeneralSettings api={api} site={before} role="owner" onSaved={vi.fn()} />);
    await user.click(screen.getByRole('checkbox', { name: '브라우저의 GPC·DNT 신호 존중' }));
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByText(REDEPLOY)).toBeInTheDocument();
    const after = ex.siteDetail();
    after.settings = { ...after.settings, respect_signals: false };
    rerender(<GeneralSettings api={api} site={after} role="owner" onSaved={vi.fn()} />);
    const name = screen.getByLabelText('사이트 이름');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenLastCalledWith(SITE_ID, { name: 'Renamed' });
    await screen.findByText('저장했습니다.');
    expect(screen.getByText(REDEPLOY)).toBeInTheDocument();
  });
});

// M3 retention_days (SiteUpdate 1~3650, owner; backend t1vn: PATCH stores it now and records config history).
// Shrinking can remove older server data once the retention job runs, so it needs an explicit confirmation.
describe('M3 retention_days (owner)', () => {
  const RET = '보존 기간(일)';
  const SHRINK = /보존 기간을 줄이면 새 기간보다 오래된 데이터가 서버에서 지워지며 되돌릴 수 없음을 확인했습니다/;

  it('owner edits the current value; the local-default caption stays', () => {
    setup();
    expect(screen.getByLabelText(RET)).toHaveValue('395');
    expect(screen.getByText(/로컬 기본값이며 실제 운영 승인 값이 아닙니다/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: SHRINK })).toBeNull();
  });

  it('a longer period is saved alone, without a shrink confirmation or redeploy warning', async () => {
    const { user, api } = setup();
    await user.clear(screen.getByLabelText(RET));
    await user.type(screen.getByLabelText(RET), '400');
    expect(screen.queryByRole('checkbox', { name: SHRINK })).toBeNull();
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenCalledWith(SITE_ID, { retention_days: 400 });
    expect(await screen.findByText('저장했습니다.')).toBeInTheDocument();
    expect(screen.queryByText(REDEPLOY)).toBeNull();
  });

  it('a shorter period is not sent until the irreversible deletion is confirmed', async () => {
    const { user, api, container } = setup();
    await user.clear(screen.getByLabelText(RET));
    await user.type(screen.getByLabelText(RET), '30');
    const confirm = screen.getByRole('checkbox', { name: SHRINK });
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).not.toHaveBeenCalled();
    expect(screen.getByLabelText(RET)).toHaveValue('30');
    expect(confirm).toHaveAttribute('aria-invalid', 'true');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(confirm);
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).toHaveBeenCalledWith(SITE_ID, { retention_days: 30 });
  });

  it.each(['0', '3651', '1.5', 'abc', ''])('invalid %j → field error, no request, input kept', async (v) => {
    const { user, api } = setup();
    await user.clear(screen.getByLabelText(RET));
    if (v) await user.type(screen.getByLabelText(RET), v);
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(api.updateSite).not.toHaveBeenCalled();
    expect(screen.getByLabelText(RET)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('보존 기간은 1~3650일의 정수로 적으세요.')).toBeInTheDocument();
    expect(screen.getByLabelText(RET)).toHaveValue(v);
  });

  it('server 400 on retention_days keeps the input and marks the field', async () => {
    const { user } = setup('owner', { updateSite: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/retention_days']))) });
    await user.clear(screen.getByLabelText(RET));
    await user.type(screen.getByLabelText(RET), '400');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/저장하지 못했습니다. 입력은 그대로 두었습니다/);
    expect(screen.getByLabelText(RET)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(RET)).toHaveValue('400');
  });
});
