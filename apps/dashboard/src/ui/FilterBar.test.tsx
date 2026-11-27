// Shared analysis filters (ADR-015 / query-decisions r2 Q1): path_group = PathRules group name, source = entry
// referrer host exactly ("" = direct), device = entry device_type. Filters are AND and live in the URL.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, LocaleSwitch } from '../i18n/I18n.tsx';
import { axeViolations } from '../test-support/fake-client.ts';
import { FilterBar } from './FilterBar.tsx';

function setup(filters?: Parameters<typeof FilterBar>[0]['filters']) {
  const onApply = vi.fn();
  const utils = render(<FilterBar filters={filters} onApply={onApply} />);
  return { ...utils, onApply, user: userEvent.setup() };
}

describe('FilterBar', () => {
  it('shows the current filters; empty source reads as direct traffic', () => {
    setup({ source: '', device: 'tablet', path_group: 'blog' });
    expect(screen.getByLabelText('경로 그룹')).toHaveValue('blog');
    expect(screen.getByLabelText('유입')).toHaveValue('direct');
    expect(screen.getByLabelText('기기')).toHaveValue('tablet');
  });

  it('apply: trimmed group, host lowercased, 전체 = no filter', async () => {
    const { user, onApply } = setup();
    await user.type(screen.getByLabelText('경로 그룹'), '  blog ');
    await user.selectOptions(screen.getByLabelText('유입'), 'host');
    await user.type(screen.getByLabelText('유입 호스트'), 'Search.Example');
    await user.selectOptions(screen.getByLabelText('기기'), 'mobile');
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(onApply).toHaveBeenCalledWith({ path_group: 'blog', source: 'search.example', device: 'mobile' });
  });

  it('direct source is sent as "" (not dropped)', async () => {
    const { user, onApply } = setup();
    await user.selectOptions(screen.getByLabelText('유입'), 'direct');
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(onApply).toHaveBeenCalledWith({ source: '' });
  });

  it('invalid host describes the host field and leaves the group valid', async () => {
    const { user, onApply } = setup();
    await user.selectOptions(screen.getByLabelText('유입'), 'host');
    await user.type(screen.getByLabelText('유입 호스트'), 'https://x.example/path');
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('호스트 이름만 적으세요');
    expect(screen.getByLabelText('유입 호스트')).toBeInvalid();
    expect(screen.getByLabelText('유입 호스트')).toHaveAccessibleDescription(/호스트 이름만 적으세요/);
    expect(screen.getByLabelText('경로 그룹')).toBeValid();
    expect(onApply).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('유입'), 'direct');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('describes the overlong group in the selected language and preserves both inputs', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const group = 'x'.repeat(65);
    render(
      <I18nProvider initial="ko">
        <LocaleSwitch />
        <FilterBar filters={{ path_group: group, source: 'search.example' }} onApply={onApply} />
      </I18nProvider>,
    );
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(screen.getByLabelText('경로 그룹')).toBeInvalid();
    expect(screen.getByLabelText('경로 그룹')).toHaveAccessibleDescription(/64자까지/);
    expect(screen.getByLabelText('유입 호스트')).toBeValid();

    await user.click(screen.getByRole('button', { name: 'English' }));
    const groupInput = screen.getByLabelText('Path group');
    expect(groupInput).toHaveValue(group);
    expect(groupInput).toHaveAccessibleDescription(/at most 64 characters/);
    expect(screen.getByLabelText('Referrer host')).toHaveValue('search.example');
    expect(onApply).not.toHaveBeenCalled();
  });

  it('필터 해제 only when something is set; axe clean', async () => {
    const { user, onApply, container } = setup({ device: 'desktop' });
    await user.click(screen.getByRole('button', { name: '필터 해제' }));
    expect(onApply).toHaveBeenCalledWith({});
    expect(await axeViolations(container)).toEqual([]);
  });
});
