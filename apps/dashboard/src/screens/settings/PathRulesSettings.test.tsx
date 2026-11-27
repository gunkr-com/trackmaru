// Path rules (GET owner+viewer, PUT owner). Ordered; first matching normalize rule wins; groups name paths for the
// path_group filter; applied retroactively at query time (admin-api.md 경로 규칙).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { SITE_ID } from '../../test-support/examples.ts';
import { PathRulesSettings } from './PathRulesSettings.tsx';

function setup(role: 'owner' | 'viewer' = 'owner', over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const utils = render(<PathRulesSettings api={api} siteId={SITE_ID} role={role} />);
  return { ...utils, api, user: userEvent.setup() };
}

describe('PathRulesSettings', () => {
  it('viewer: ordered read-only list', async () => {
    setup('viewer');
    expect(await screen.findByText('1. 정규화 /order/:id')).toBeInTheDocument();
    expect(screen.getByText('2. 그룹 projects: /projects/*')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('owner edits one rule per line and saves in order; explains order, retroactivity and personal names in paths', async () => {
    const { user, api, container } = setup();
    const box = await screen.findByLabelText('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
    expect(box).toHaveValue('normalize /order/:id\ngroup projects /projects/*');
    expect(screen.getByText(/처음 맞는 정규화 규칙 하나/)).toBeInTheDocument();
    expect(screen.getByText(/저장된 이벤트에도 조회할 때 소급 적용/)).toBeInTheDocument();
    expect(screen.getByText(/경로에 사람 이름이 들어가는 사이트는/)).toBeInTheDocument();
    await user.type(box, '{enter}group blog /blog/*');
    await user.click(screen.getByRole('button', { name: '경로 규칙 저장' }));
    expect(api.putPathRules).toHaveBeenCalledWith(SITE_ID, {
      rules: [
        { kind: 'normalize', pattern: '/order/:id' },
        { kind: 'group', name: 'projects', pattern: '/projects/*' },
        { kind: 'group', name: 'blog', pattern: '/blog/*' },
      ],
    });
    expect(await screen.findByText('경로 규칙을 저장했습니다.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('invalid lines are reported with the line number; nothing sent', async () => {
    const { user, api } = setup();
    const box = await screen.findByLabelText('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
    await user.clear(box);
    await user.type(box, 'normalize /order/{{}id}{enter}group Bad Name /x');
    await user.click(screen.getByRole('button', { name: '경로 규칙 저장' }));
    expect(screen.getByText(/1번째 줄/)).toBeInTheDocument();
    expect(api.putPathRules).not.toHaveBeenCalled();
  });

  it('server error keeps the text', async () => {
    const { user } = setup('owner', { putPathRules: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/rules/0/pattern']))) });
    const box = await screen.findByLabelText('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
    await user.click(screen.getByRole('button', { name: '경로 규칙 저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('저장하지 못했습니다');
    expect(box).toHaveValue('normalize /order/:id\ngroup projects /projects/*');
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 path rules save', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('%#', async (err, re) => {
    const { user } = setup('owner', { putPathRules: vi.fn(async () => Promise.reject(err)) });
    await screen.findByLabelText('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
    await user.click(screen.getByRole('button', { name: '경로 규칙 저장' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});
