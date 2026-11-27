import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, deferred, fakeApi } from '../test-support/fake-client.ts';
import { ex, FAKE_STUB, SITE_ID } from '../test-support/examples.ts';
import { InstallScreen } from './InstallScreen.tsx';

const API = 'http://localhost:8787';

function renderInstall(over: Parameters<typeof fakeApi>[0] = {}, stub: typeof FAKE_STUB | null = FAKE_STUB) {
  const api = fakeApi(over);
  const clipboard = { writeText: vi.fn(async () => undefined) };
  const utils = render(<InstallScreen api={api} siteId={SITE_ID} stub={stub} apiOrigin={API} clipboard={clipboard} />);
  return { ...utils, api, clipboard };
}

describe('InstallScreen', () => {
  it('shows the stub snippet built from SiteDetail with the stub code verbatim', async () => {
    const { container } = renderInstall();
    const code = await screen.findByLabelText('설치 스니펫');
    expect(code.textContent).toBe(
      `<script data-key="pk_AbCdEfGhIjKlMnOpQrStUvWx" data-storage-id="${SITE_ID}" data-api="${API}">${FAKE_STUB.code}</script>`,
    );
    expect(screen.getByText(`'${FAKE_STUB.integrity}'`)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('copy writes exactly the snippet and announces the result; failure is announced too', async () => {
    const user = userEvent.setup();
    const { clipboard } = renderInstall();
    await screen.findByLabelText('설치 스니펫');
    await user.click(screen.getByRole('button', { name: '스니펫 복사' }));
    expect(clipboard.writeText).toHaveBeenCalledWith(screen.getByLabelText('설치 스니펫').textContent);
    expect(await screen.findByText('스니펫을 복사했습니다.')).toBeInTheDocument();
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: '스니펫 복사' }));
    expect(await screen.findByText(/복사하지 못했습니다/)).toBeInTheDocument();
  });

  it('explains consent wiring, no network before consent, and storage id is not sent', async () => {
    renderInstall();
    await screen.findByLabelText('설치 스니펫');
    expect(screen.getByText("trackmaru('consent', 'granted');")).toBeInTheDocument();
    expect(screen.getByText("trackmaru('consent', 'denied');")).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/동의 전에는 분석 서버로 어떤 요청도 보내지 않습니다/);
    expect(document.body.textContent).toMatch(/data-storage-id는 브라우저 저장소 구분용이며 수집 요청에 실리지 않습니다/);
  });

  it('fixed redeploy warning for respect_signals / query_allow', async () => {
    renderInstall();
    await screen.findByLabelText('설치 스니펫');
    expect(screen.getByText(/스니펫을 다시 배포해야 적용됩니다/)).toBeInTheDocument();
  });

  it('three CSP routes are offered: hash/nonce, same-origin file, ESM (SdkConfig)', async () => {
    renderInstall();
    await screen.findByLabelText('설치 스니펫');
    expect(screen.getByLabelText('같은 origin 파일 스니펫').textContent).toContain('<script src="/trackmaru-stub.js"');
    expect(screen.getByLabelText('ESM 설정').textContent).toContain(`"storageId": "${SITE_ID}"`);
  });

  it('missing stub artifact → no hand-written snippet, explains why', async () => {
    renderInstall({}, null);
    expect(await screen.findByText(/SDK stub 빌드 산출물을 찾지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByLabelText('설치 스니펫')).not.toBeInTheDocument();
  });

  it('no active key → explains and shows no snippet', async () => {
    const site = ex.siteDetail();
    site.keys = [];
    renderInstall({ getSite: vi.fn(async () => site) });
    expect(await screen.findByText(/활성 키가 없습니다/)).toBeInTheDocument();
    expect(screen.queryByLabelText('설치 스니펫')).not.toBeInTheDocument();
  });

  it.each([
    ['waiting', /아직 수신된 이벤트가 없습니다/],
    ['receiving', /수신 중입니다/],
    ['rejected', /거부되었습니다/],
  ] as const)('install status %s is announced politely', async (state, text) => {
    const user = userEvent.setup();
    const status = { ...ex.installStatus(), state, last_received_at: state === 'receiving' ? '2026-11-20T18:04:05Z' : null };
    renderInstall({ installStatus: vi.fn(async () => status) });
    await screen.findByLabelText('설치 스니펫');
    await user.click(screen.getByRole('button', { name: '수신 확인' }));
    const live = await screen.findByText(text);
    expect(live.closest('[aria-live="polite"]')).not.toBeNull();
    if (state === 'rejected') expect(screen.getByText(/Origin 불일치 4건/)).toBeInTheDocument();
    if (state === 'receiving') expect(screen.getByText(/2026-11-20T18:04:05Z/)).toBeInTheDocument();
  });
});

describe('DSH-m04 stale responses (AGY r1)', () => {
  const OTHER = '00000000-0000-4000-8000-000000000200';
  const detailB = () => {
    const d = ex.siteDetail();
    d.site_id = OTHER;
    d.name = 'Site B';
    return d;
  };
  const base = () => ({ stub: FAKE_STUB, apiOrigin: API, clipboard: { writeText: vi.fn(async () => undefined) } });

  it('switching site A → B: a late A detail never replaces B', async () => {
    const a = deferred<ReturnType<typeof ex.siteDetail>>();
    const b = deferred<ReturnType<typeof ex.siteDetail>>();
    const api = fakeApi({ getSite: vi.fn((id: string) => (id === SITE_ID ? a.promise : b.promise)) });
    const props = { ...base(), api };
    const { rerender } = render(<InstallScreen {...props} siteId={SITE_ID} />);
    rerender(<InstallScreen {...props} siteId={OTHER} />);
    b.resolve(detailB());
    expect((await screen.findByLabelText('설치 스니펫')).textContent).toContain(`data-storage-id="${OTHER}"`);
    a.resolve(ex.siteDetail());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByLabelText('설치 스니펫').textContent).toContain(`data-storage-id="${OTHER}"`);
    expect(screen.getByLabelText('설치 스니펫').textContent).not.toContain(SITE_ID);
  });

  it('a late install-status of the previous site is not shown on the new site', async () => {
    const user = userEvent.setup();
    const st = deferred<ReturnType<typeof ex.installStatus>>();
    const api = fakeApi({
      getSite: vi.fn(async (id: string) => (id === SITE_ID ? ex.siteDetail() : detailB())),
      installStatus: vi.fn(() => st.promise),
    });
    const props = { ...base(), api };
    const { rerender } = render(<InstallScreen {...props} siteId={SITE_ID} />);
    await user.click(await screen.findByRole('button', { name: '수신 확인' }));
    rerender(<InstallScreen {...props} siteId={OTHER} />);
    expect((await screen.findByLabelText('설치 스니펫')).textContent).toContain(`data-storage-id="${OTHER}"`);
    st.resolve(ex.installStatus());
    await new Promise((r) => setTimeout(r, 0));
    const step4 = screen.getByRole('region', { name: '4. 수신 확인' });
    expect(step4.querySelector('[aria-live]')!.textContent).toBe('');
    expect(screen.getByRole('button', { name: '수신 확인' })).toBeEnabled();
  });
});
