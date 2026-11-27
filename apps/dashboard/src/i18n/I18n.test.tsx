// App-wide locale (Korean default, English option): explicit message objects, remembered choice, document lang.
// No DOM post-processing: components read their strings from the provider.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider, LOCALE_STORAGE_KEY, LocaleSwitch, readStoredLocale, useI18n } from './I18n.tsx';

function Probe() {
  const { locale, m } = useI18n();
  return (
    <p>
      <span data-testid="locale">{locale}</span> <span data-testid="title">{m.overview.title}</span>
    </p>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.lang = 'ko';
});
afterEach(() => window.localStorage.clear());

describe('I18nProvider', () => {
  it('without a provider components read Korean (default; existing screens and tests unchanged)', () => {
    render(<Probe />);
    expect(screen.getByTestId('locale')).toHaveTextContent('ko');
    expect(screen.getByTestId('title')).toHaveTextContent('개요');
  });

  it('defaults to Korean with nothing stored and sets document lang', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('title')).toHaveTextContent('개요');
    expect(document.documentElement.lang).toBe('ko');
  });

  it('switching to English re-renders with English messages, remembers it and sets lang="en"', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <LocaleSwitch />
        <Probe />
      </I18nProvider>,
    );
    const en = screen.getByRole('button', { name: 'English' });
    expect(en).toHaveAttribute('aria-pressed', 'false');
    await user.click(en);
    expect(screen.getByTestId('title')).toHaveTextContent('Overview');
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    // The switch group keeps a bilingual name so it can be found in either language.
    expect(screen.getByRole('group', { name: /Language/ })).toBeInTheDocument();
  });

  it('a remembered English choice is restored on the next start', () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('title')).toHaveTextContent('Overview');
    expect(document.documentElement.lang).toBe('en');
  });

  it('an unknown stored value or a throwing storage falls back to Korean', () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'fr');
    expect(readStoredLocale(window.localStorage)).toBe('ko');
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    expect(readStoredLocale(broken)).toBe('ko');
    expect(readStoredLocale(null)).toBe('ko');
  });

  it('an explicit initial locale wins (tests, previews)', () => {
    render(
      <I18nProvider initial="en">
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('locale')).toHaveTextContent('en');
  });
});
