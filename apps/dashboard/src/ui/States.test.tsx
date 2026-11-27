import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError } from '../test-support/fake-client.ts';
import { changeErrorMessage, ErrorBlock, errorMessage, LoadingBlock, Notice } from './States.tsx';

describe('LoadingBlock', () => {
  it('is aria-busy and shows no numbers', () => {
    const { container } = render(<LoadingBlock label="개요를 불러오는 중" />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(container.textContent).not.toMatch(/\d/);
  });
});

describe('errorMessage (UX 상태별 다음 행동)', () => {
  it.each([
    [apiError(0, null), /서버에 연결하지 못했습니다/],
    [apiError(401, 'unauthenticated'), /로그인/],
    [apiError(503, 'unavailable'), /일시적으로 사용할 수 없습니다/],
    [apiError(404, 'not_found'), /찾을 수 없습니다/],
    [apiError(403, 'forbidden'), /권한이 없습니다/],
    [apiError(403, 'csrf'), /새로고침/],
    [apiError(429, 'rate_limited'), /잠시 후/],
    [apiError(500, 'internal'), /문제가 생겼습니다/],
  ])('%#', (err, re) => {
    expect(errorMessage(err)).toMatch(re);
  });
});

describe('ErrorBlock', () => {
  it('announces the error and retries', async () => {
    const onRetry = vi.fn();
    render(<ErrorBlock error={apiError(503, 'unavailable')} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/일시적으로/);
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('Notice', () => {
  it('renders title + text, tone not conveyed by colour alone', () => {
    render(
      <Notice tone="warn" title="잠정 수치">
        본문
      </Notice>,
    );
    expect(screen.getByText('잠정 수치')).toBeInTheDocument();
    expect(screen.getByText('본문')).toBeInTheDocument();
  });
});

describe('changeErrorMessage (DSH-M2-ERR01)', () => {
  it.each([
    [apiError(403, 'csrf'), /^저장하지 못했습니다\. 입력은 그대로 두었습니다\. 보안 확인에 실패했습니다\. 페이지를 새로고침/],
    [apiError(403, 'forbidden'), /^저장하지 못했습니다\. 입력은 그대로 두었습니다\. 이 작업을 할 권한이 없습니다/],
    [apiError(429, 'rate_limited'), /^저장하지 못했습니다\..*잠시 후/],
    [apiError(400, 'validation_failed'), /^저장하지 못했습니다\..*입력값을 확인하세요/],
  ])('definite failure %#: action + kept input + reason', (err, re) => {
    expect(changeErrorMessage(err, '저장하지 못했습니다.', { kept: true })).toMatch(re);
  });
  it.each([[apiError(0, null)], [apiError(500, 'internal')], [apiError(503, 'unavailable')], [new Error('boom')]])('outcome unknown %#: no definite failure claim', (err) => {
    const m = changeErrorMessage(err, '저장하지 못했습니다.', { kept: true });
    expect(m).toMatch(/반영되었는지 알 수 없습니다/);
    expect(m).toMatch(/새로고침/);
    expect(m).not.toMatch(/하지 못했습니다/);
    expect(m).toMatch(/입력은 그대로 두었습니다/);
  });
  it('without kept input the sentence is not added', () => {
    expect(changeErrorMessage(apiError(403, 'csrf'), '삭제하지 못했습니다.')).not.toMatch(/입력은/);
  });
});
