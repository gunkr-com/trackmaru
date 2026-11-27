// Internal ranges (GET/PUT, owner only). Matched in memory at ingest; IP never stored.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { SITE_ID } from '../../test-support/examples.ts';
import { InternalRangesSettings } from './InternalRangesSettings.tsx';

function setup() {
  const api = fakeApi();
  const utils = render(<InternalRangesSettings api={api} siteId={SITE_ID} />);
  return { ...utils, api, user: userEvent.setup() };
}

describe('InternalRangesSettings', () => {
  it('loads CIDRs, explains in-memory matching (IP never stored), saves one per line; axe clean', async () => {
    const { user, api, container } = setup();
    const box = await screen.findByLabelText('내부 IP 대역 (CIDR, 한 줄에 하나)');
    expect(box).toHaveValue('198.51.100.0/24\n2001:db8::/32');
    // privacy O-A2: the entered ranges ARE stored as settings; only visitors' raw IPs are never stored.
    const note = screen.getByText(/방문자의 원본 IP는 저장하지 않습니다/);
    expect(note).toHaveTextContent('여기 입력한 IP 대역은 내부 트래픽 제외 설정으로 저장됩니다.');
    expect(note).toHaveTextContent('과거 이벤트에는 소급하지 않습니다.');
    expect(document.body.textContent).not.toContain('IP 주소는 저장하지 않습니다');
    await user.type(box, '{enter}203.0.113.0/24');
    await user.click(screen.getByRole('button', { name: '내부 IP 대역 저장' }));
    expect(api.putInternalRanges).toHaveBeenCalledWith(SITE_ID, { cidrs: ['198.51.100.0/24', '2001:db8::/32', '203.0.113.0/24'] });
    expect(await screen.findByText('내부 IP 대역을 저장했습니다.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('a single IP without a prefix length or an invalid CIDR is rejected client-side', async () => {
    const { user, api } = setup();
    const box = await screen.findByLabelText('내부 IP 대역 (CIDR, 한 줄에 하나)');
    await user.clear(box);
    await user.type(box, '203.0.113.7');
    await user.click(screen.getByRole('button', { name: '내부 IP 대역 저장' }));
    expect(screen.getByText(/1번째 줄/)).toBeInTheDocument();
    expect(api.putInternalRanges).not.toHaveBeenCalled();
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 internal ranges save', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('%#', async (err, re) => {
    const api = fakeApi({ putInternalRanges: vi.fn(async () => Promise.reject(err)) });
    const user = userEvent.setup();
    render(<InternalRangesSettings api={api} siteId={SITE_ID} />);
    await screen.findByLabelText('내부 IP 대역 (CIDR, 한 줄에 하나)');
    await user.click(screen.getByRole('button', { name: '내부 IP 대역 저장' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});
