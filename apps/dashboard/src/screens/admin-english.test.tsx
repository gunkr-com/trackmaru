// English locale on the ancillary (admin) screens: auth, sites, install, goal editor and every settings section.
// All product text (visible, aria, validation, loading, errors, confirmations, deletion safety notices) comes from the
// English admin catalog; server/user values (site names, origins, keys, ISO times, summaries) are shown verbatim.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n.tsx';
import { apiError, axeViolations, fakeApi } from '../test-support/fake-client.ts';
import { ex, FAKE_STUB, SITE_ID } from '../test-support/examples.ts';
import { LoginScreen, SetupScreen } from './AuthScreens.tsx';
import { GoalEditScreen } from './GoalEditScreen.tsx';
import { InstallScreen } from './InstallScreen.tsx';
import { SettingsScreen } from './SettingsScreen.tsx';
import { SitesScreen } from './SitesScreen.tsx';

const HANGUL = /[ㄱ-힝]/;
const inEnglish = (ui: ReactElement) => render(<I18nProvider initial="en">{ui}</I18nProvider>);

/** Visible text, accessible names and labels must be free of Korean. */
function koreanLeft(root: HTMLElement): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (HANGUL.test(n.textContent ?? '')) out.push(n.textContent!.trim());
  root.querySelectorAll('*').forEach((el) => {
    for (const a of ['aria-label', 'title', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && HANGUL.test(v)) out.push(`[${a}] ${v}`);
    }
  });
  return out;
}

describe('English auth screens', () => {
  it('login: English form, wrong credentials message, language switch available before login', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ login: vi.fn().mockRejectedValue(apiError(401, 'invalid_credentials')) });
    const { container } = inEnglish(<LoginScreen api={api} onDone={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Language/ })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Login ID'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The login ID or password is incorrect.');
    expect(koreanLeft(container).filter((t) => t !== '한국어')).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('login: the prelogin switch changes the language in place (Korean default)', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initial="ko">
        <LoginScreen api={fakeApi()} onDone={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: '로그인' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('setup: closed setup shows the English notice and the way to log in', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ setup: vi.fn().mockRejectedValue(apiError(409, 'setup_closed')) });
    const { container } = inEnglish(<SetupScreen api={api} onDone={vi.fn()} onGoLogin={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Create the first administrator' })).toBeInTheDocument();
    expect(screen.getByText('Use at least 12 characters.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Setup token'), 't');
    await user.type(screen.getByLabelText('Login ID'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'long-password-1');
    await user.click(screen.getByRole('button', { name: 'Create administrator' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('First-time setup is already complete. A setup token can be used only once.');
    expect(screen.getByRole('button', { name: 'Go to login' })).toBeInTheDocument();
    expect(koreanLeft(container).filter((t) => t !== '한국어')).toEqual([]);
  });
});

describe('English sites screen', () => {
  it('table and create form are English; site values verbatim; required validation in English', async () => {
    const user = userEvent.setup();
    const { container } = inEnglish(<SitesScreen api={fakeApi()} onOpen={vi.fn()} onCreated={vi.fn()} />);
    const table = await screen.findByRole('region', { name: 'Sites table' });
    expect(within(table).getByRole('columnheader', { name: 'Last received' })).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: /Install guide/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create site' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in the required fields.');
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('loading and list error are English', async () => {
    const api = fakeApi({ listSites: vi.fn().mockRejectedValue(apiError(503, 'unavailable')) });
    inEnglish(<SitesScreen api={api} onOpen={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading sites');
    expect(await screen.findByRole('alert')).toHaveTextContent('The server is temporarily unavailable. Try again shortly.');
  });
});

describe('English install screen', () => {
  it('steps, snippet labels, copy feedback and receive check are English; code stays verbatim', async () => {
    const user = userEvent.setup();
    const clipboard = { writeText: vi.fn(async () => undefined) };
    const api = fakeApi({ installStatus: vi.fn(async () => ({ state: 'receiving', last_received_at: '2026-11-20T01:02:03Z' }) as never) });
    const { container } = inEnglish(<InstallScreen api={api} siteId={SITE_ID} stub={FAKE_STUB} apiOrigin="https://api.example" clipboard={clipboard} />);
    expect(await screen.findByRole('heading', { name: '1. Add the snippet' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Install snippet' })).toBeInTheDocument();
    expect(screen.getByText('<head>', { selector: 'code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy snippet' }));
    expect(await screen.findByText('Snippet copied.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check receiving' }));
    expect(await screen.findByText(/Receiving events\. Last received:/)).toBeInTheDocument();
    expect(screen.getByText('2026-11-20T01:02:03Z')).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('all-rejected status lists English reasons with counts', async () => {
    const user = userEvent.setup();
    const rejected = {
      state: 'rejected',
      last_received_at: null,
      recent_rejections: { origin_denied: 3, unknown_field: 0, missing_field: 0, invalid_value: 0, malformed_batch: 0, too_large: 0, rate_limited: 0, quota_exceeded: 0 },
    };
    const api = fakeApi({ installStatus: vi.fn(async () => rejected as never) });
    const { container } = inEnglish(
      <InstallScreen api={api} siteId={SITE_ID} stub={FAKE_STUB} apiOrigin="https://api.example" clipboard={{ writeText: vi.fn(async () => undefined) }} />,
    );
    await user.click(await screen.findByRole('button', { name: 'Check receiving' }));
    expect(await screen.findByText(/were all rejected/)).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
  });

  it('missing stub notice is English', async () => {
    const { container } = inEnglish(<InstallScreen api={fakeApi()} siteId={SITE_ID} stub={null} apiOrigin="https://api.example" clipboard={{ writeText: vi.fn() }} />);
    expect(await screen.findByText('Cannot build the snippet')).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
  });
});

describe('English goal editor', () => {
  it('new goal: labels, hints and client validation are English', async () => {
    const user = userEvent.setup();
    const { container } = inEnglish(<GoalEditScreen api={fakeApi()} siteId={SITE_ID} goalId={null} role="owner" onDone={vi.fn()} />);
    expect(screen.getByRole('form', { name: 'Edit goal' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Use 1 to 80 characters for the name.')).toBeInTheDocument();
    expect(screen.getByLabelText('Path')).toHaveAccessibleDescription(/start with \//);
    await user.selectOptions(screen.getByLabelText('Rule type'), 'custom');
    await user.type(screen.getByLabelText('Event name'), 'BAD NAME');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByLabelText('Event name')).toHaveAccessibleDescription(/Event name/);
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('existing goal: preview and delete confirmation are English; the goal name stays verbatim', async () => {
    const user = userEvent.setup();
    const goal = ex.goal();
    const api = fakeApi({ listGoals: vi.fn(async () => ({ goals: [goal] })) });
    const { container } = inEnglish(<GoalEditScreen api={api} siteId={SITE_ID} goalId={goal.goal_id} role="owner" onDone={vi.fn()} />);
    expect(await screen.findByDisplayValue(goal.name)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Preview recent matches' }));
    expect(await screen.findByText(/^Last 7 days \(.+\): \d+ matches?$/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete goal' }));
    expect(screen.getByText(/cannot be undone/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm delete' })).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
  });

  it('viewer sees the English owner-only notice', () => {
    inEnglish(<GoalEditScreen api={fakeApi()} siteId={SITE_ID} goalId={null} role="viewer" onDone={vi.fn()} />);
    expect(screen.getByText('Only an owner can create or change goals.')).toBeInTheDocument();
  });
});

describe('English settings', () => {
  it('owner: every section is English, server values verbatim, axe clean', async () => {
    const { container } = inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="owner" />);
    await screen.findByRole('form', { name: 'Site settings' });
    await screen.findByRole('region', { name: 'Members table' });
    await screen.findByRole('region', { name: 'Config history table' });
    await screen.findByRole('form', { name: 'Path rules' });
    await screen.findByRole('form', { name: 'Internal IP ranges' });
    await screen.findByRole('heading', { name: 'Custom property keys' });
    expect(screen.getByRole('heading', { name: 'Data export' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Data deletion' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Delete site' })).toBeInTheDocument();
    expect(screen.getByText('pk_AbCdEfGhIjKlMnOpQrStUvWx')).toBeInTheDocument();
    expect(koreanLeft(container)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('viewer: English owner-only captions and read-only values', async () => {
    const { container } = inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="viewer" />);
    expect(screen.getByText('Only an owner can change settings.')).toBeInTheDocument();
    await screen.findByText('Respected');
    await screen.findByRole('heading', { name: 'Path rules' });
    await waitFor(() => expect(koreanLeft(container)).toEqual([]));
  });

  it('general: validation, shrink confirmation and save status are English', async () => {
    const user = userEvent.setup();
    inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="owner" />);
    const form = await screen.findByRole('form', { name: 'Site settings' });
    const days = within(form).getByLabelText('Retention (days)');
    await user.clear(days);
    await user.type(days, '30');
    await user.click(within(form).getByRole('button', { name: 'Save site settings' }));
    expect(within(form).getByText('To shorten retention, confirm that older data will be deleted.')).toBeInTheDocument();
    expect(within(form).getByLabelText(/cannot be undone/)).toBeInTheDocument();
    await user.clear(days);
    await user.type(days, '395');
    await user.click(within(form).getByRole('button', { name: 'Save site settings' }));
    expect(within(form).getByText('Nothing changed.')).toBeInTheDocument();
  });

  it('key rotation confirmation and outcome-unknown warning are English', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ rotateKey: vi.fn().mockRejectedValue(apiError(503, 'unavailable')) });
    inEnglish(<SettingsScreen api={api} siteId={SITE_ID} role="owner" />);
    await user.click(await screen.findByRole('button', { name: 'Rotate key' }));
    expect(screen.getByText(/revoked immediately/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm rotation' }));
    expect(await screen.findByText(/If the key was rotated, the old key is already revoked/)).toBeInTheDocument();
  });

  it('path rule and internal range line errors are English', async () => {
    const user = userEvent.setup();
    inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="owner" />);
    const rules = await screen.findByRole('form', { name: 'Path rules' });
    const ta = within(rules).getByRole('textbox');
    await user.clear(ta);
    await user.type(ta, 'oops');
    await user.click(within(rules).getByRole('button', { name: 'Save path rules' }));
    expect(within(rules).getByText(/^Line 1: /)).toBeInTheDocument();
    const ranges = await screen.findByRole('form', { name: 'Internal IP ranges' });
    const tb = within(ranges).getByRole('textbox');
    await user.clear(tb);
    await user.type(tb, '10.0.0.1');
    await user.click(within(ranges).getByRole('button', { name: 'Save internal IP ranges' }));
    expect(within(ranges).getByText(/^Line 1: Use CIDR notation/)).toBeInTheDocument();
  });

  it('member removal confirmation and last-owner conflict are English', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ removeMember: vi.fn().mockRejectedValue(apiError(409, 'conflict')) });
    inEnglish(<SettingsScreen api={api} siteId={SITE_ID} role="owner" />);
    const m = ex.members().members[0]!;
    await user.click(await screen.findByRole('button', { name: `Remove ${m.login}` }));
    expect(screen.getByText(`Remove ${m.login} from this site.`)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm removal' }));
    expect(await screen.findByText('The last owner cannot be demoted or removed. Make someone else an owner first.')).toBeInTheDocument();
  });

  it('visitor deletion: English validation, irreversible confirmation and accepted notice', async () => {
    const user = userEvent.setup();
    inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="owner" />);
    const form = await screen.findByRole('form', { name: 'Delete visitor data' });
    await user.click(within(form).getByRole('button', { name: 'Request visitor data deletion' }));
    expect(within(form).getByText('The visitor ID is the lowercase UUID created by the SDK.')).toBeInTheDocument();
    expect(within(form).getByText('Confirm that this cannot be undone before sending the request.')).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Visitor ID'), '6f1c2b3a-1d2e-4f30-8a4b-5c6d7e8f9a0b');
    await user.click(within(form).getByLabelText(/cannot be undone/));
    await user.click(within(form).getByRole('button', { name: 'Request visitor data deletion' }));
    expect(await within(form).findByText('Deletion request received.')).toBeInTheDocument();
    expect(within(form).getByText(/pseudonymous/)).toBeInTheDocument();
  });

  it('site deletion: exact-name mismatch and accepted states are English', async () => {
    const user = userEvent.setup();
    const api = fakeApi({ listSites: vi.fn(async () => ({ sites: [] })) });
    inEnglish(<SettingsScreen api={api} siteId={SITE_ID} role="owner" />);
    const form = await screen.findByRole('form', { name: 'Delete site' });
    expect(within(form).getByText(/cannot be undone/)).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Name to confirm deletion'), 'synthetic a');
    await user.click(within(form).getByRole('button', { name: 'Delete site' }));
    expect(within(form).getByText('The site name does not match exactly. Type it with the same case and spaces.')).toBeInTheDocument();
    await user.clear(within(form).getByLabelText('Name to confirm deletion'));
    await user.type(within(form).getByLabelText('Name to confirm deletion'), 'Synthetic A');
    await user.click(within(form).getByRole('button', { name: 'Delete site' }));
    expect(await screen.findByText('Confirmed that the site is gone from the site list.')).toBeInTheDocument();
    expect(screen.getByText('Deletion request received.')).toBeInTheDocument();
  });

  it('data export: range validation in English', async () => {
    const user = userEvent.setup();
    inEnglish(<SettingsScreen api={fakeApi()} siteId={SITE_ID} role="owner" />);
    const form = await screen.findByRole('form', { name: 'Data export' });
    await user.click(within(form).getByLabelText('Query results (CSV)'));
    await user.selectOptions(within(form).getByLabelText('Report'), 'sections');
    await user.click(within(form).getByRole('button', { name: 'Download export file' }));
    expect(within(form).getByText(/Page path must start with \//)).toBeInTheDocument();
  });
});
