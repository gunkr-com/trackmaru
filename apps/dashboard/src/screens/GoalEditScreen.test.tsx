// Goal editor (admin goals CRUD + preview, owner only). Rules apply retroactively at query time.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, deferred, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { GoalEditScreen } from './GoalEditScreen.tsx';

const G = '00000000-0000-4000-8000-000000000200';

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof GoalEditScreen>[0]> = {}) {
  const api = fakeApi({ listGoals: vi.fn(async () => ({ goals: [ex.goal()] })), ...over });
  const onDone = vi.fn();
  const utils = render(<GoalEditScreen api={api} siteId={SITE_ID} goalId={null} role="owner" onDone={onDone} onOpen={vi.fn()} {...props} />);
  return { ...utils, api, onDone, user: userEvent.setup() };
}

describe('GoalEditScreen', () => {
  it('viewer: explanation only, no form, no requests that change anything', async () => {
    const { api } = setup({}, { role: 'viewer' });
    expect(await screen.findByText('목표는 owner만 만들거나 바꿀 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(api.previewGoal).not.toHaveBeenCalled();
  });

  it('new pageview goal: prefix help, preview shows matches in the last 7 days with a 0 warning, save creates', async () => {
    const { user, api, onDone, container } = setup();
    await user.type(screen.getByLabelText('이름'), 'Projects visit');
    await user.selectOptions(screen.getByLabelText('종류'), 'content');
    await user.selectOptions(screen.getByLabelText('일치 방식'), 'prefix');
    expect(screen.getByText(/\/projects는 \/projectsx에도 맞습니다/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('경로'), '/projects');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(api.previewGoal).toHaveBeenCalledWith(SITE_ID, { rule: { type: 'pageview_path', match: 'prefix', value: '/projects' } });
    expect(await screen.findByText('최근 7일(2026-11-14 ~ 2026-11-20) 일치 0건')).toBeInTheDocument();
    expect(screen.getByText(/최근 7일 동안 일치한 이벤트가 없습니다/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(api.createGoal).toHaveBeenCalledWith(SITE_ID, { name: 'Projects visit', kind: 'content', rule: { type: 'pageview_path', match: 'prefix', value: '/projects' } });
    expect(onDone).toHaveBeenCalledWith(`/sites/${SITE_ID}/goals`);
  });

  it('kind and rule types use UX wording (채널 이동 클릭, 폼 제출 시도/성공)', async () => {
    const { user } = setup();
    expect(screen.getByRole('option', { name: '채널 이동 클릭 (channel_move)' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('규칙 유형'), 'form');
    expect(screen.getByRole('option', { name: '폼 제출 시도' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '폼 제출 성공' })).toBeInTheDocument();
  });

  it('client validation blocks sending and points at the field', async () => {
    const { user, api } = setup();
    await user.type(screen.getByLabelText('이름'), 'x');
    await user.type(screen.getByLabelText('경로'), 'thanks');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('경로는 /로 시작하고 ?·#·공백이 없어야 합니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('경로')).toHaveAttribute('aria-invalid', 'true');
    expect(api.createGoal).not.toHaveBeenCalled();
  });

  it('server 400 keeps the input, shows the error; no double submit while saving', async () => {
    const d = deferred<never>();
    const createGoal = vi.fn(() => d.promise);
    const { user } = setup({ createGoal });
    await user.type(screen.getByLabelText('이름'), 'Thanks');
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('button', { name: '저장하는 중…' })).toBeDisabled();
    d.reject(apiError(400, 'validation_failed', ['/rule/value']));
    expect(await screen.findByRole('alert')).toHaveTextContent('저장하지 못했습니다');
    expect(screen.getByLabelText('경로')).toHaveValue('/thanks');
    expect(createGoal).toHaveBeenCalledTimes(1);
  });

  it('edit: loads the goal into the form and saves with PATCH', async () => {
    const { user, api, onDone } = setup({}, { goalId: G });
    expect(await screen.findByLabelText('이름')).toHaveValue('Resume download click');
    expect(screen.getByLabelText('규칙 유형')).toHaveValue('click');
    expect(screen.getByLabelText('클릭 종류')).toHaveValue('download');
    expect(screen.getByLabelText('링크 경로')).toHaveValue('/files/resume*');
    await user.clear(screen.getByLabelText('이름'));
    await user.type(screen.getByLabelText('이름'), 'Resume download');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(api.updateGoal).toHaveBeenCalledWith(SITE_ID, G, { name: 'Resume download', kind: 'intent', rule: { type: 'click', kind: 'download', dpath: '/files/resume*' } });
    expect(onDone).toHaveBeenCalledWith(`/sites/${SITE_ID}/goals`);
  });

  it('edit: unknown goal → not found message with a link back', async () => {
    setup({}, { goalId: '00000000-0000-4000-8000-000000000999' });
    expect(await screen.findByText('목표를 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '목표 목록으로' })).toHaveAttribute('href', `/sites/${SITE_ID}/goals`);
  });

  it('delete asks for confirmation, then deletes', async () => {
    const { user, api, onDone } = setup({}, { goalId: G });
    await screen.findByLabelText('이름');
    await user.click(screen.getByRole('button', { name: '목표 삭제' }));
    expect(api.deleteGoal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '삭제 확인' }));
    expect(api.deleteGoal).toHaveBeenCalledWith(SITE_ID, G);
    expect(onDone).toHaveBeenCalledWith(`/sites/${SITE_ID}/goals`);
  });

  it('privacy O-A3: fixed notice not to put personal data in goal names (they stay in automatic change markers)', () => {
    setup();
    expect(screen.getByText('목표 이름에 개인정보를 넣지 마세요. 목표를 지워도 이름은 자동 변경 표시에 남습니다.')).toBeInTheDocument();
  });

  it('explains retroactive rules and custom-attr matching', async () => {
    const { user } = setup();
    expect(screen.getByText(/목표 규칙은 조회할 때 저장된 이벤트에 적용됩니다\(소급\)/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('규칙 유형'), 'custom');
    expect(screen.getByText(/등록된 속성 키만 저장되므로/)).toBeInTheDocument();
    expect(screen.getByText(/문자열은 "따옴표"로 감싸세요/)).toBeInTheDocument();
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 goal save / delete', () => {
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('save %#', async (err, re) => {
    const { user } = setup({ createGoal: vi.fn(async () => Promise.reject(err)) });
    await user.type(screen.getByLabelText('이름'), 'Thanks');
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
    expect(screen.getByLabelText('경로')).toHaveValue('/thanks');
  });
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('delete %#', async (err, re) => {
    const { user } = setup({ deleteGoal: vi.fn(async () => Promise.reject(err)) }, { goalId: G });
    await screen.findByLabelText('이름');
    await user.click(screen.getByRole('button', { name: '목표 삭제' }));
    await user.click(screen.getByRole('button', { name: '삭제 확인' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});

// DSH-M2-PREV01: the preview belongs to the rule it was asked for. Changing any rule field hides it (and its 0 warning
// or failure message); an answer for an older rule is never shown. The goal name and kind are not part of the rule.
describe('DSH-M2-PREV01 preview follows the current rule', () => {
  const MATCH3 = '최근 7일(2026-11-14 ~ 2026-11-20) 일치 3건';
  const three = () => vi.fn(async () => ({ matches_7d: 3, from: '2026-11-14', to: '2026-11-20' }));

  it('editing the path after a preview hides the old count', async () => {
    const { user } = setup({ previewGoal: three() });
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(MATCH3)).toBeInTheDocument();
    await user.type(screen.getByLabelText('경로'), '-other');
    expect(screen.queryByText(/일치 3건/)).toBeNull();
  });

  it('match mode and custom attrs changes also hide it; goal name/kind do not', async () => {
    const { user } = setup({ previewGoal: three() });
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(MATCH3)).toBeInTheDocument();
    await user.type(screen.getByLabelText('이름'), 'Thanks');
    await user.selectOptions(screen.getByLabelText('종류'), 'content');
    expect(screen.getByText(MATCH3)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('일치 방식'), 'prefix');
    expect(screen.queryByText(MATCH3)).toBeNull();

    await user.selectOptions(screen.getByLabelText('규칙 유형'), 'custom');
    await user.type(screen.getByLabelText('이벤트 이름'), 'signup');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(MATCH3)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^속성 조건/), 'plan=pro');
    expect(screen.queryByText(MATCH3)).toBeNull();
  });

  it('0-match warning disappears when the rule changes', async () => {
    const { user } = setup();
    await user.type(screen.getByLabelText('경로'), '/projects');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(/최근 7일 동안 일치한 이벤트가 없습니다/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('경로'), 'x');
    expect(screen.queryByText(/최근 7일 동안 일치한 이벤트가 없습니다/)).toBeNull();
  });

  it('an answer that arrives after the rule changed is not shown', async () => {
    const d = deferred<{ matches_7d: number; from: string; to: string }>();
    const { user } = setup({ previewGoal: vi.fn(() => d.promise) });
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    await user.type(screen.getByLabelText('경로'), '-other');
    d.resolve({ matches_7d: 3, from: '2026-11-14', to: '2026-11-20' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/일치 3건/)).toBeNull();
  });

  it('a failed preview message is cleared by the next successful preview and by a rule change', async () => {
    const previewGoal = vi.fn().mockRejectedValueOnce(apiError(503, 'unavailable')).mockResolvedValue({ matches_7d: 3, from: '2026-11-14', to: '2026-11-20' });
    const { user } = setup({ previewGoal });
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(/미리보기를 불러오지 못했습니다/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(MATCH3)).toBeInTheDocument();
    expect(screen.queryByText(/미리보기를 불러오지 못했습니다/)).toBeNull();

    previewGoal.mockRejectedValueOnce(apiError(503, 'unavailable'));
    await user.type(screen.getByLabelText('경로'), '2');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(/미리보기를 불러오지 못했습니다/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('경로'), '3');
    expect(screen.queryByText(/미리보기를 불러오지 못했습니다/)).toBeNull();
  });
});

describe('DSH-M2-PREV01 overlapping previews', () => {
  it('an older answer arriving after a newer one does not replace it', async () => {
    const first = deferred<{ matches_7d: number; from: string; to: string }>();
    const previewGoal = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ matches_7d: 9, from: '2026-11-14', to: '2026-11-20' });
    const { user } = setup({ previewGoal });
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    await user.click(screen.getByRole('button', { name: '최근 일치 미리보기' }));
    expect(await screen.findByText(/일치 9건/)).toBeInTheDocument();
    first.resolve({ matches_7d: 3, from: '2026-11-14', to: '2026-11-20' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/일치 9건/)).toBeInTheDocument();
    expect(screen.queryByText(/일치 3건/)).toBeNull();
  });
});
