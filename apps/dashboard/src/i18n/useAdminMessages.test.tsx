// Admin catalog selection follows the app locale (useI18n); kept messages (Said) are resolved at render time, so a
// status or error shown before a locale switch is re-rendered in the new language.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { apiError } from '../test-support/fake-client.ts';
import { adminEn } from './admin-en.ts';
import { adminKo } from './admin-ko.ts';
import { I18nProvider, LocaleSwitch } from './I18n.tsx';
import { adminMessagesFor, changeErrSaid, errSaid, fixed, Parts, said, useAdminMessages, type Said } from './useAdminMessages.tsx';

afterEach(() => window.localStorage.clear());

function Probe({ initial }: { initial: Said }) {
  const l = useAdminMessages();
  const [s] = useState<Said>(initial);
  return (
    <>
      <p data-testid="title">{l.a.sites.title}</p>
      <p data-testid="said">{s.text(l)}</p>
      <p data-testid="parts">
        <Parts parts={l.a.install.step1Body} />
      </p>
    </>
  );
}

describe('useAdminMessages', () => {
  it('selects the catalog by locale', () => {
    expect(adminMessagesFor('ko')).toBe(adminKo);
    expect(adminMessagesFor('en')).toBe(adminEn);
  });

  it('defaults to Korean without a provider', () => {
    render(<Probe initial={fixed((a) => a.general.saved)} />);
    expect(screen.getByTestId('title')).toHaveTextContent('사이트');
    expect(screen.getByTestId('said')).toHaveTextContent('저장했습니다.');
    expect(screen.getByTestId('parts').querySelector('code')).toHaveTextContent('<head>');
  });

  it('a kept message follows a later locale switch', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initial="ko">
        <LocaleSwitch />
        <Probe initial={fixed((a) => a.general.saved)} />
      </I18nProvider>,
    );
    expect(screen.getByTestId('said')).toHaveTextContent('저장했습니다.');
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByTestId('title')).toHaveTextContent('Sites');
    expect(screen.getByTestId('said')).toHaveTextContent('Saved.');
  });

  it('error helpers use the shared localized reasons', () => {
    render(
      <I18nProvider initial="en">
        <Probe initial={errSaid(apiError(429, 'rate_limited'))} />
      </I18nProvider>,
    );
    expect(screen.getByTestId('said').textContent).toMatch(/^[^ㄱ-힝]+$/);
  });

  it('changeErrSaid keeps the failed sentence and the kept note in the active language', () => {
    render(
      <I18nProvider initial="en">
        <Probe initial={changeErrSaid(apiError(403, 'forbidden'), (a) => a.common.saveFailed, { kept: true })} />
      </I18nProvider>,
    );
    expect(screen.getByTestId('said').textContent).toMatch(/^Could not save\./);
    expect(screen.getByTestId('said').textContent).not.toMatch(/[ㄱ-힝]/);
  });

  it('said wraps any resolver', () => {
    render(<Probe initial={said((l) => `${l.locale}`)} />);
    expect(screen.getByTestId('said')).toHaveTextContent('ko');
  });
});
