// "Points to check" list: renders the attention items from lib/attention with the server values, in the active locale.
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18n.tsx';
import { AttentionList } from './AttentionList.tsx';

const items = [
  { id: 'lowSample' as const, sessions: 1 },
  { id: 'coverage' as const, ratio: { num: 3, den: 4, den_type: 'page_instance' as const, low_sample: true, rate: 0.75 } },
  { id: 'rejected' as const, reasons: [{ key: 'too_large' as const, count: 5 }, { key: 'origin_denied' as const, count: 1 }] },
];

describe('AttentionList', () => {
  it('Korean: one list item per point with server fractions, a named region and an optional link', () => {
    render(<AttentionList items={items} link={{ href: '/q', label: '데이터 품질 보기' }} />);
    const box = screen.getByRole('region', { name: '확인할 점' });
    const li = within(box).getAllByRole('listitem');
    expect(li).toHaveLength(3);
    expect(li[0]).toHaveTextContent('표본 적음: 이 기간 세션 1개입니다.');
    expect(li[1]).toHaveTextContent('3/4 (75.0%)');
    expect(li[2]).toHaveTextContent('크기 초과 5건, Origin 불일치 1건');
    expect(within(box).getByRole('link', { name: '데이터 품질 보기' })).toHaveAttribute('href', '/q');
  });

  it('English and empty', () => {
    render(
      <I18nProvider initial="en">
        <AttentionList items={[]} />
      </I18nProvider>,
    );
    expect(screen.getByRole('region', { name: 'Points to check' })).toHaveTextContent('The response for this period has no flags to point out.');
  });
});
