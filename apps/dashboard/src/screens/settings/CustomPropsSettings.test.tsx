// Custom prop keys (GET owner+viewer, POST/DELETE owner). UX 설정과 동의: fixed personal-data warning; forbidden keys
// rejected (400 forbidden_prop_key); deleting a key drops future values, stored values stay until retention.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { SITE_ID } from '../../test-support/examples.ts';
import { CustomPropsSettings } from './CustomPropsSettings.tsx';

function setup(role: 'owner' | 'viewer' = 'owner', over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const utils = render(<CustomPropsSettings api={api} siteId={SITE_ID} role={role} />);
  return { ...utils, api, user: userEvent.setup() };
}

const WARNING = '개인을 식별하는 값을 넣지 마세요. slug 형식도 이름을 담으면 개인정보가 될 수 있습니다.';

describe('CustomPropsSettings', () => {
  it('lists keys with type and server time; viewer has no add/delete', async () => {
    setup('viewer');
    const t = await screen.findByRole('table', { name: '사용자 정의 속성 키' });
    expect(within(t).getByRole('row', { name: /plan slug 2026-11-13T00:00:00Z/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /등록|삭제/ })).toBeNull();
  });

  it('owner registers a key; the fixed personal-data warning is shown; axe clean', async () => {
    const { user, api, container } = setup();
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
    await user.type(screen.getByLabelText('키'), 'plan_tier');
    await user.selectOptions(screen.getByLabelText('값 형식'), 'number');
    await user.click(screen.getByRole('button', { name: '속성 키 등록' }));
    expect(api.createCustomPropKey).toHaveBeenCalledWith(SITE_ID, { key: 'plan_tier', type: 'number' });
    await screen.findByText('속성 키를 등록했습니다.');
    expect(api.listCustomPropKeys).toHaveBeenCalledTimes(2);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('forbidden key → field error from the server; invalid pattern blocked client-side', async () => {
    const createCustomPropKey = vi.fn(async () => Promise.reject(apiError(400, 'forbidden_prop_key', ['/key'])));
    const { user } = setup('owner', { createCustomPropKey });
    await user.type(await screen.findByLabelText('키'), 'Email');
    await user.click(screen.getByRole('button', { name: '속성 키 등록' }));
    expect(screen.getByText(/소문자·숫자·_로 32자까지/)).toBeInTheDocument();
    expect(createCustomPropKey).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('키'));
    await user.type(screen.getByLabelText('키'), 'email');
    await user.click(screen.getByRole('button', { name: '속성 키 등록' }));
    expect(await screen.findByText('이 키는 개인정보를 담을 수 있어 등록할 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('키')).toHaveValue('email');
  });

  it('delete asks for confirmation and explains what happens to stored values', async () => {
    const { user, api } = setup();
    await user.click(await screen.findByRole('button', { name: 'plan 삭제' }));
    expect(screen.getByText(/이후 이 키의 값은 버려집니다. 이미 저장된 값은 보존 기간까지 남습니다/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '삭제 확인' }));
    expect(api.deleteCustomPropKey).toHaveBeenCalledWith(SITE_ID, 'plan');
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 custom prop keys', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('register %#', async (err, re) => {
    const { user } = setup('owner', { createCustomPropKey: vi.fn(async () => Promise.reject(err)) });
    await user.type(await screen.findByLabelText('키'), 'plan_tier');
    await user.click(screen.getByRole('button', { name: '속성 키 등록' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
    expect(screen.getByLabelText('키')).toHaveValue('plan_tier');
  });
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('delete %#', async (err, re) => {
    const { user } = setup('owner', { deleteCustomPropKey: vi.fn(async () => Promise.reject(err)) });
    await user.click(await screen.findByRole('button', { name: 'plan 삭제' }));
    await user.click(screen.getByRole('button', { name: '삭제 확인' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});
