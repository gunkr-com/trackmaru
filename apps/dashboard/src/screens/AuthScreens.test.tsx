import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, deferred, fakeApi } from '../test-support/fake-client.ts';
import { ex } from '../test-support/examples.ts';
import { LoginScreen, SetupScreen } from './AuthScreens.tsx';

describe('LoginScreen', () => {
  it('labels every field (placeholder never replaces label) and has no axe violations', async () => {
    const { container } = render(<LoginScreen api={fakeApi()} onDone={vi.fn()} />);
    expect(screen.getByLabelText('로그인 ID')).toBeInTheDocument();
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('type', 'password');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('submits once while pending (no double submit) and reports the Me on success', async () => {
    const user = userEvent.setup();
    const d = deferred<ReturnType<typeof ex.me>>();
    const api = fakeApi({ login: vi.fn(() => d.promise) });
    const onDone = vi.fn();
    render(<LoginScreen api={api} onDone={onDone} />);
    await user.type(screen.getByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const busy = screen.getByRole('button', { name: '로그인 중…' });
    expect(busy).toBeDisabled();
    await user.click(busy);
    expect(api.login).toHaveBeenCalledTimes(1);
    expect(api.login).toHaveBeenCalledWith({ login: 'owner.one', password: 'correct horse battery' });
    d.resolve(ex.me());
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith(ex.me()));
  });

  it('failure message does not reveal whether the account exists; password cleared, login kept', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ login: vi.fn(async () => Promise.reject(apiError(401, 'invalid_credentials'))) });
    render(<LoginScreen api={api} onDone={vi.fn()} />);
    await user.type(screen.getByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'wrong password!');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('로그인 ID 또는 비밀번호가 맞지 않습니다.');
    expect(screen.getByLabelText('로그인 ID')).toHaveValue('owner.one');
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(document.body.textContent).not.toContain('wrong password!');
  });

  it('pre-session 403 csrf / 400 validation → generic retry guidance', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ login: vi.fn(async () => Promise.reject(apiError(403, 'csrf'))) });
    render(<LoginScreen api={api} onDone={vi.fn()} />);
    await user.type(screen.getByLabelText('로그인 ID'), 'a');
    await user.type(screen.getByLabelText('비밀번호'), 'b');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/새로고침/);
  });
});

describe('SetupScreen', () => {
  it('setup token and password are password inputs; values never rendered as text', async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    const onDone = vi.fn();
    const { container } = render(<SetupScreen api={api} onDone={onDone} onGoLogin={vi.fn()} />);
    expect(screen.getByLabelText('설정 토큰')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('비밀번호')).toHaveAccessibleDescription(/12자 이상/);
    await user.type(screen.getByLabelText('설정 토큰'), 'tok-secret-value');
    await user.type(screen.getByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '관리자 만들기' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.setup).toHaveBeenCalledWith({ setup_token: 'tok-secret-value', login: 'owner.one', password: 'correct horse battery' });
    expect(container.textContent).not.toContain('tok-secret-value');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('409 setup_closed → setup is not reusable, offers login', async () => {
    const user = userEvent.setup();
    const onGoLogin = vi.fn();
    const api = fakeApi({ setup: vi.fn(async () => Promise.reject(apiError(409, 'setup_closed'))) });
    render(<SetupScreen api={api} onDone={vi.fn()} onGoLogin={onGoLogin} />);
    await user.type(screen.getByLabelText('설정 토큰'), 't');
    await user.type(screen.getByLabelText('로그인 ID'), 'o');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '관리자 만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('최초 설정이 이미 끝났습니다.');
    await user.click(screen.getByRole('button', { name: '로그인으로 이동' }));
    expect(onGoLogin).toHaveBeenCalled();
  });

  it('400 validation_failed with fields marks the field invalid', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ setup: vi.fn(async () => Promise.reject(apiError(400, 'validation_failed', ['/password']))) });
    render(<SetupScreen api={api} onDone={vi.fn()} onGoLogin={vi.fn()} />);
    await user.type(screen.getByLabelText('설정 토큰'), 't');
    await user.type(screen.getByLabelText('로그인 ID'), 'o');
    await user.type(screen.getByLabelText('비밀번호'), 'short');
    await user.click(screen.getByRole('button', { name: '관리자 만들기' }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('aria-invalid', 'true');
  });
});
