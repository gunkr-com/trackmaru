// Origins (PUT /origins) and public keys (POST /keys, revoke immediately: 403 for the old key, no grace period).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { ex, SITE_ID } from '../../test-support/examples.ts';
import { OriginsKeys } from './OriginsKeys.tsx';

function setup(role: 'owner' | 'viewer' = 'owner', over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const onSaved = vi.fn();
  const utils = render(<OriginsKeys api={api} site={ex.siteDetail()} role={role} onSaved={onSaved} />);
  return { ...utils, api, onSaved, user: userEvent.setup() };
}

describe('OriginsKeys', () => {
  it('viewer: origins and keys read-only', () => {
    setup('viewer');
    expect(screen.getByText('http://syn-a.localhost:5101')).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: '공개 키' })).getByText('pk_AbCdEfGhIjKlMnOpQrStUvWx')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /저장|발급|교체/ })).toBeNull();
  });

  it('owner saves origins (one per line, exact origin, no path)', async () => {
    const { user, api, onSaved, container } = setup();
    const box = screen.getByLabelText('허용 Origin (한 줄에 하나)');
    await user.clear(box);
    await user.type(box, 'https://www.example.com{enter}http://syn-a.localhost:5101');
    await user.click(screen.getByRole('button', { name: 'Origin 저장' }));
    expect(api.putOrigins).toHaveBeenCalledWith(SITE_ID, { origins: ['https://www.example.com', 'http://syn-a.localhost:5101'] });
    expect(onSaved).toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('origin with a path or upper case → field error, no request', async () => {
    const { user, api } = setup();
    const box = screen.getByLabelText('허용 Origin (한 줄에 하나)');
    await user.clear(box);
    await user.type(box, 'https://Example.com/path');
    await user.click(screen.getByRole('button', { name: 'Origin 저장' }));
    expect(screen.getByText(/경로 없이 정확한 origin/)).toBeInTheDocument();
    expect(api.putOrigins).not.toHaveBeenCalled();
  });

  it('keys table: status, server ISO times with UTC note', () => {
    setup();
    const t = screen.getByRole('table', { name: '공개 키' });
    expect(within(t).getByRole('row', { name: /pk_AbCdEfGhIjKlMnOpQrStUvWx 사용 중 2026-11-13T00:00:00Z/ })).toBeInTheDocument();
    expect(screen.getByText(/Z는 UTC/)).toBeInTheDocument();
  });

  it('rotate: explains immediate revocation (no grace), confirm step, revokes the active key, shows the new key', async () => {
    const { user, api, onSaved } = setup();
    await user.click(screen.getByRole('button', { name: '키 교체' }));
    expect(screen.getByText(/이전 키는 바로 폐기되어 그 키로 오는 수집은 거부됩니다/)).toBeInTheDocument();
    expect(screen.getByText(/data-storage-id는 그대로라 방문자 식별은 이어집니다/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/유예|24시간|grace/i);
    expect(api.rotateKey).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '교체 확인' }));
    expect(api.rotateKey).toHaveBeenCalledWith(SITE_ID, { revoke_key_id: '00000000-0000-4000-8000-000000000500' });
    expect(await screen.findByText(/새 키를 발급했습니다/)).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 origins and key rotation', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('origins save %#', async (err, re) => {
    const { user } = setup('owner', { putOrigins: vi.fn(async () => Promise.reject(err)) });
    await user.click(screen.getByRole('button', { name: 'Origin 저장' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });

  it('key rotation rejected by the server (csrf) → not rotated, old key unchanged, reload hint', async () => {
    const { user } = setup('owner', { rotateKey: vi.fn(async () => Promise.reject(apiError(403, 'csrf'))) });
    await user.click(screen.getByRole('button', { name: '키 교체' }));
    await user.click(screen.getByRole('button', { name: '교체 확인' }));
    const said = await screen.findByText(/키를 교체하지 못했습니다/);
    expect(said).toHaveTextContent('기존 키는 그대로입니다.');
    expect(said.textContent).toMatch(CSRF);
  });

  it.each([[apiError(0, null)], [apiError(500, 'internal')]])('key rotation without a definite answer %# → outcome unknown, never "기존 키는 그대로"', async (err) => {
    const { user } = setup('owner', { rotateKey: vi.fn(async () => Promise.reject(err)) });
    await user.click(screen.getByRole('button', { name: '키 교체' }));
    await user.click(screen.getByRole('button', { name: '교체 확인' }));
    const said = await screen.findByText(UNKNOWN);
    expect(said.textContent).not.toMatch(/기존 키는 그대로/);
    expect(said.textContent).toMatch(/교체되었다면 기존 키는 이미 폐기/);
  });
});
