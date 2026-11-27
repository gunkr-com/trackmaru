// Config history (GET /config-history, owner only): who/when/what as served; summaries are server text.
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations, fakeApi } from '../../test-support/fake-client.ts';
import { SITE_ID } from '../../test-support/examples.ts';
import { ConfigHistory } from './ConfigHistory.tsx';

describe('ConfigHistory', () => {
  it('table of changes: server time (Z = UTC), entity/action labels, summary verbatim; axe clean', async () => {
    const { container } = render(<ConfigHistory api={fakeApi()} siteId={SITE_ID} />);
    const t = await screen.findByRole('table', { name: '설정 이력' });
    const row = within(t).getByRole('row', { name: /2026-11-13T00:00:00Z/ });
    expect(row).toHaveTextContent('목표');
    expect(row).toHaveTextContent('만들기');
    expect(row).toHaveTextContent("goal 'Resume download click' created");
    expect(screen.getByText(/Z는 UTC/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});
