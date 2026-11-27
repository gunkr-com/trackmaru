// M3 visitor deletion (POST /sites/{id}/visitor-deletions, owner; UX 설정과 동의 "데이터 삭제" 구역).
// CMP withdrawal ≠ server deletion. 202 = "삭제 요청이 접수되었습니다" (no claim about ledger/backup physical deletion).
// Backend t1vn: unknown IDs also get 202 (existence not revealed); repeats are idempotent; 503 = acceptance unknown,
// retry is safe. The visitor ID never goes to the URL, the console or storage, and is cleared after acceptance.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeletionAccepted } from '@trackmaru/contracts/admin';
import { apiError, axeViolations, deferred, fakeApi } from '../../test-support/fake-client.ts';
import { SITE_ID } from '../../test-support/examples.ts';
import { VisitorDeletion } from './VisitorDeletion.tsx';

const ANON = '3f2a6b1c-9d4e-4a7b-8c5d-0e1f2a3b4c5d';
const ID = '방문자 ID';
const CONFIRM = '이 방문자의 서버 데이터를 지우며 되돌릴 수 없음을 확인했습니다.';
const BTN = '방문자 데이터 삭제 요청';

function setup(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const utils = render(<VisitorDeletion api={api} siteId={SITE_ID} />);
  return { ...utils, api, user: userEvent.setup() };
}

async function fill(user: ReturnType<typeof userEvent.setup>, id = ANON, confirm = true) {
  await user.type(screen.getByLabelText(ID), id);
  if (confirm) await user.click(screen.getByRole('checkbox', { name: CONFIRM }));
}

afterEach(() => vi.restoreAllMocks());

describe('VisitorDeletion', () => {
  it('explains CMP withdrawal vs server deletion; input is not autocompleted; axe clean', async () => {
    const { container } = setup();
    expect(screen.getByRole('heading', { name: '데이터 삭제' })).toBeInTheDocument();
    expect(screen.getByText(/동의 철회는 그 브라우저의 대기 중인 전송과 식별자를 지우고 이후 전송을 멈출 뿐, 이미 서버에 저장된 데이터는 지우지 않습니다/)).toBeInTheDocument();
    expect(screen.getByLabelText(ID)).toHaveAttribute('autocomplete', 'off');
    // privacy CODE f2cf1b43 minor: keeping consent can add new data under the same ID; order ID → withdraw → delete.
    expect(screen.getByText('동의를 유지하면 같은 ID로 새 데이터가 다시 쌓일 수 있습니다. ID 확인 → 동의 철회 → 삭제 요청 순서로 진행하세요.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('valid ID + confirmation → POST body only; 202 → accepted wording, ID cleared, no completion claim', async () => {
    const log = vi.spyOn(console, 'log');
    const info = vi.spyOn(console, 'info');
    const store = vi.spyOn(Storage.prototype, 'setItem');
    const before = window.location.href;
    const { user, api } = setup({ requestVisitorDeletion: vi.fn(async () => ({ ledger_seq: 12 })) });
    await fill(user);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.requestVisitorDeletion).toHaveBeenCalledWith(SITE_ID, { anon_id: ANON });
    expect(await screen.findByText('삭제 요청이 접수되었습니다.')).toBeInTheDocument();
    expect(screen.getByText(/접수 번호 12/)).toBeInTheDocument();
    // privacy CODE f2cf1b43 minor: the ledger keeps pseudonymous records indefinitely; backups/exports are separate.
    expect(screen.getByText(/삭제 원장에는 복원 후 삭제를 반영하기 위한 가명 기록이 계속 남습니다\. 이전 DB 백업과 이미 내보낸 파일은 별도로 관리해야 합니다\./)).toBeInTheDocument();
    expect(screen.queryByText(/물리 삭제 완료는 이 화면에서 확인할 수 없습니다/)).toBeNull();
    // No completion claim (the caption only says completion cannot be checked here).
    expect(screen.queryByText(/삭제되었습니다|삭제를 완료했습니다|삭제가 완료되었습니다/)).toBeNull();
    expect(screen.getByLabelText(ID)).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: CONFIRM })).not.toBeChecked();
    expect(document.body.textContent).not.toContain(ANON);
    expect(window.location.href).toBe(before);
    for (const spy of [log, info]) expect(JSON.stringify(spy.mock.calls)).not.toContain(ANON);
    expect(JSON.stringify(store.mock.calls)).not.toContain(ANON);
  });

  it.each([
    ['not a UUID', 'abc'],
    ['uppercase (contract UuidV4 is lowercase)', ANON.toUpperCase()],
    ['UUID v1', '3f2a6b1c-9d4e-1a7b-8c5d-0e1f2a3b4c5d'],
  ])('invalid ID (%s) → field error, no request, input kept', async (_n, v) => {
    const { user, api } = setup();
    await fill(user, v);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.requestVisitorDeletion).not.toHaveBeenCalled();
    expect(screen.getByLabelText(ID)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('방문자 ID는 SDK가 만든 소문자 UUID 형식입니다.')).toBeInTheDocument();
    expect(screen.getByLabelText(ID)).toHaveValue(v);
  });

  it('surrounding spaces are trimmed before validation and sending', async () => {
    const { user, api } = setup();
    await fill(user, `  ${ANON} `);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.requestVisitorDeletion).toHaveBeenCalledWith(SITE_ID, { anon_id: ANON });
  });

  it('without the irreversible confirmation nothing is sent', async () => {
    const { user, api } = setup();
    await fill(user, ANON, false);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.requestVisitorDeletion).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: CONFIRM })).toHaveAttribute('aria-invalid', 'true');
  });

  it('pending: one request only, button disabled', async () => {
    const d = deferred<DeletionAccepted>();
    const { user, api } = setup({ requestVisitorDeletion: vi.fn(() => d.promise) });
    await fill(user);
    const btn = screen.getByRole('button', { name: BTN });
    await user.click(btn);
    expect(btn).toBeDisabled();
    await user.click(btn);
    expect(api.requestVisitorDeletion).toHaveBeenCalledTimes(1);
    d.resolve({ ledger_seq: 1 });
    expect(await screen.findByText('삭제 요청이 접수되었습니다.')).toBeInTheDocument();
  });

  it('503 unavailable → acceptance unknown, retry is safe, input kept', async () => {
    const { user } = setup({ requestVisitorDeletion: vi.fn(async () => Promise.reject(apiError(503, 'unavailable'))) });
    await fill(user);
    await user.click(screen.getByRole('button', { name: BTN }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('삭제 요청이 접수되었는지 확인하지 못했습니다.');
    expect(alert).toHaveTextContent('같은 ID로 다시 요청해도 안전합니다.');
    expect(alert).not.toHaveTextContent(/접수되지 않았습니다/);
    expect(screen.getByLabelText(ID)).toHaveValue(ANON);
  });

  it.each([
    [apiError(0, null), /확인하지 못했습니다.*다시 요청해도 안전합니다/],
    [apiError(403, 'csrf'), /삭제를 요청하지 못했습니다. 입력은 그대로 두었습니다. 보안 확인에 실패했습니다/],
    [apiError(403, 'forbidden'), /이 작업을 할 권한이 없습니다/],
    [apiError(401, 'unauthenticated'), /로그인이 만료되었습니다/],
  ])('error %# → alert, input kept', async (err, msg) => {
    const { user } = setup({ requestVisitorDeletion: vi.fn(async () => Promise.reject(err)) });
    await fill(user);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(msg);
    expect(screen.getByLabelText(ID)).toHaveValue(ANON);
  });

  it('server 400 on /anon_id marks the field', async () => {
    const { user } = setup({ requestVisitorDeletion: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/anon_id']))) });
    await fill(user);
    await user.click(screen.getByRole('button', { name: BTN }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText(ID)).toHaveAttribute('aria-invalid', 'true');
  });
});
