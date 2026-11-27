// M3-09 export (export.md, ExportRequest; t1xs interpretation r1). Owner only (SettingsScreen hides it for viewers).
// r1d: query_csv sections/transitions need a normalized page path (SitePath), every other request sends none.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExportFile } from '../../api/client.ts';
import { apiError, axeViolations, deferred, fakeApi } from '../../test-support/fake-client.ts';
import { ex, SITE_ID } from '../../test-support/examples.ts';
import { DataExport, saveFile } from './DataExport.tsx';

// 2026-11-20 12:00Z = 2026-11-20 04:00 in America/Los_Angeles (the example site's zone).
const NOW = () => new Date('2026-11-20T12:00:00Z');

function setup(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const save = vi.fn<(f: ExportFile) => void>();
  const utils = render(<DataExport api={api} site={ex.siteDetail()} now={NOW} save={save} />);
  return { ...utils, api, save, user: userEvent.setup() };
}

const BTN = '내보내기 파일 받기';

describe('DataExport', () => {
  it('events (default): last 7 days in the site zone, one request, the file is saved; privacy notes; axe clean', async () => {
    const file = { blob: new Blob(['x']), filename: 'trackmaru-events-2026-11-14-2026-11-20.jsonl' };
    const { user, api, save, container } = setup({ exportData: vi.fn(async () => file) });
    expect(screen.getByRole('heading', { name: '데이터 내보내기' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '이벤트 (JSONL)' })).toBeChecked();
    expect(screen.getByLabelText('시작일')).toHaveValue('2026-11-14');
    expect(screen.getByLabelText('종료일')).toHaveValue('2026-11-20');
    expect(screen.getByText(/원본 IP·원본 UA·원본 URL은 저장하지 않으므로 파일에도 없습니다/)).toBeInTheDocument();
    // t1tw: consistent with the documented limit (an export started after the deletion was accepted excludes it;
    // files received earlier are managed separately).
    expect(screen.getByText(/삭제 요청이 접수된 뒤 시작한 내보내기에는 삭제된 방문자의 데이터가 들어가지 않습니다. 그 전에 받은 파일은 따로 관리해야 합니다/)).toBeInTheDocument();
    expect(screen.queryByText(/삭제된 방문자·사이트의 데이터는 들어가지 않습니다/)).toBeNull();
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenCalledWith(SITE_ID, { kind: 'events', from: '2026-11-14', to: '2026-11-20' });
    expect(save).toHaveBeenCalledWith(file);
    expect(await screen.findByText('파일을 받았습니다: trackmaru-events-2026-11-14-2026-11-20.jsonl')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('config: no dates, request {kind: config}', async () => {
    const { user, api } = setup();
    await user.click(screen.getByRole('radio', { name: '설정 (JSON)' }));
    expect(screen.queryByLabelText('시작일')).toBeNull();
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenCalledWith(SITE_ID, { kind: 'config' });
  });

  it('query_csv: all eight contract endpoints; request carries endpoint + dates, no path', async () => {
    const { user, api } = setup();
    await user.click(screen.getByRole('radio', { name: '조회 결과 (CSV)' }));
    const sel = screen.getByLabelText('조회 화면');
    const values = Array.from((sel as HTMLSelectElement).options).map((o) => o.value);
    expect(values).toEqual(['overview', 'pages', 'sections', 'transitions', 'sources', 'devices', 'goal-metrics', 'data-quality']);
    expect(screen.queryByLabelText('페이지 경로')).toBeNull();
    await user.selectOptions(sel, 'pages');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenCalledWith(SITE_ID, { kind: 'query_csv', endpoint: 'pages', from: '2026-11-14', to: '2026-11-20' });
  });

  it('invalid range → field error, no request, inputs kept', async () => {
    const { user, api } = setup();
    await user.clear(screen.getByLabelText('시작일'));
    await user.type(screen.getByLabelText('시작일'), '2026-11-21');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).not.toHaveBeenCalled();
    expect(screen.getByText('시작일은 종료일보다 늦을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('시작일')).toHaveValue('2026-11-21');
  });

  it('pending: button disabled, a second click sends nothing', async () => {
    const d = deferred<ExportFile>();
    const { user, api } = setup({ exportData: vi.fn(() => d.promise) });
    const btn = screen.getByRole('button', { name: BTN });
    await user.click(btn);
    expect(btn).toBeDisabled();
    await user.click(btn);
    expect(api.exportData).toHaveBeenCalledTimes(1);
    d.resolve({ blob: new Blob(['x']), filename: 'f.jsonl' });
    expect(await screen.findByText('파일을 받았습니다: f.jsonl')).toBeInTheDocument();
    expect(btn).toBeEnabled();
  });

  it.each([
    [apiError(403, 'forbidden'), /내보내지 못했습니다. 이 작업을 할 권한이 없습니다/],
    [apiError(403, 'csrf'), /보안 확인에 실패했습니다/],
    [apiError(503, 'unavailable'), /서버를 일시적으로 사용할 수 없습니다/],
    [apiError(0, null), /서버에 연결하지 못했습니다/],
  ])('error %# → alert, nothing saved, inputs kept', async (err, msg) => {
    const { user, save } = setup({ exportData: vi.fn(async () => Promise.reject(err)) });
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(msg);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByLabelText('시작일')).toHaveValue('2026-11-14');
  });

  it('server 400 with fields marks that field', async () => {
    const { user } = setup({ exportData: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/to']))) });
    await user.click(screen.getByRole('button', { name: BTN }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('종료일')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('시작일')).not.toHaveAttribute('aria-invalid');
  });

  it('stream broken after 200 (client status 0) → failure shown, nothing saved, status not "received"', async () => {
    const { user, save } = setup({ exportData: vi.fn(async () => Promise.reject(apiError(0, null))) });
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/내보내지 못했습니다/);
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText(/파일을 받았습니다/)).toBeNull();
  });

  it('stale result: unmounted (site/route changed) before the answer → no file is saved', async () => {
    const d = deferred<ExportFile>();
    const { user, save, unmount } = setup({ exportData: vi.fn(() => d.promise) });
    await user.click(screen.getByRole('button', { name: BTN }));
    unmount();
    d.resolve({ blob: new Blob(['x']), filename: 'f.jsonl' });
    await Promise.resolve();
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('saveFile', () => {
  afterEach(() => vi.restoreAllMocks());

  it('saves through a temporary object URL with the download name, then revokes it', () => {
    vi.useFakeTimers();
    const create = vi.fn(() => 'blob:local/1');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const clicked: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    const blob = new Blob(['x']);
    saveFile({ blob, filename: 'trackmaru-config.json' });
    expect(create).toHaveBeenCalledWith(blob);
    expect(clicked).toEqual([{ href: 'blob:local/1', download: 'trackmaru-config.json' }]);
    expect(document.querySelector('a[download]')).toBeNull();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:local/1');
    vi.useRealTimers();
  });
});

describe('DataExport r1d page path (query_csv sections / transitions)', () => {
  const PATH = '페이지 경로';
  const PATH_ERR = '페이지 경로는 /로 시작하고 ?·#·공백 없이 512자까지 적으세요.';
  async function pick(user: ReturnType<typeof userEvent.setup>, endpoint: string) {
    await user.click(screen.getByRole('radio', { name: '조회 결과 (CSV)' }));
    await user.selectOptions(screen.getByLabelText('조회 화면'), endpoint);
  }

  it.each(['sections', 'transitions'])('%s: normalized path required and sent as path; axe clean', async (endpoint) => {
    const { user, api, container } = setup();
    await pick(user, endpoint);
    expect(screen.getByLabelText(PATH)).toBeInTheDocument();
    expect(screen.getByText(/페이지 화면에 보이는 정규화 경로를 그대로 적으세요/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(PATH), '/order/:id');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenCalledWith(SITE_ID, { kind: 'query_csv', endpoint, from: '2026-11-14', to: '2026-11-20', path: '/order/:id' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    ['empty', ''],
    ['no leading slash', 'order/1'],
    ['query', '/a?b=1'],
    ['fragment', '/a#top'],
    ['inner space', '/a b'],
    ['over 512', `/${'a'.repeat(512)}`],
  ])('invalid path (%s) → field error, no request, input kept', async (_n, v) => {
    const { user, api } = setup();
    await pick(user, 'sections');
    if (v) await user.type(screen.getByLabelText(PATH), v);
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).not.toHaveBeenCalled();
    expect(screen.getByLabelText(PATH)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(PATH_ERR)).toBeInTheDocument();
    expect(screen.getByLabelText(PATH)).toHaveValue(v);
  });

  it('surrounding spaces are trimmed before validation and sending', async () => {
    const { user, api } = setup();
    await pick(user, 'transitions');
    await user.type(screen.getByLabelText(PATH), '  /pricing ');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenCalledWith(SITE_ID, expect.objectContaining({ path: '/pricing' }));
  });

  it('a path typed for sections is not sent after switching to another endpoint or kind', async () => {
    const { user, api } = setup();
    await pick(user, 'sections');
    await user.type(screen.getByLabelText(PATH), '/pricing');
    await user.selectOptions(screen.getByLabelText('조회 화면'), 'pages');
    expect(screen.queryByLabelText(PATH)).toBeNull();
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenLastCalledWith(SITE_ID, { kind: 'query_csv', endpoint: 'pages', from: '2026-11-14', to: '2026-11-20' });
    await user.click(screen.getByRole('radio', { name: '이벤트 (JSONL)' }));
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(api.exportData).toHaveBeenLastCalledWith(SITE_ID, { kind: 'events', from: '2026-11-14', to: '2026-11-20' });
  });

  it('server 400 /path marks the path field, input kept', async () => {
    const { user } = setup({ exportData: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/path']))) });
    await pick(user, 'sections');
    await user.type(screen.getByLabelText(PATH), '/pricing');
    await user.click(screen.getByRole('button', { name: BTN }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/내보내지 못했습니다. 입력값을 확인하세요/);
    expect(screen.getByLabelText(PATH)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(PATH)).toHaveValue('/pricing');
  });
});
