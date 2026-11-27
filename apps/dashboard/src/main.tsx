import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { createApiClient } from './api/client.ts';
import { I18nProvider } from './i18n/I18n.tsx';
import { STUB } from './install/stub-source.ts';
import './styles.css';

const root = document.getElementById('root');
if (root) {
  // The dashboard, admin/query API and SDK are served from the same origin (ADR-001), so the collect origin
  // written into snippets is this page's origin.
  const api = createApiClient({ fetch: (input, init) => globalThis.fetch(input, init) });
  createRoot(root).render(
    <StrictMode>
      <I18nProvider>
        <App api={api} stub={STUB} apiOrigin={window.location.origin} />
      </I18nProvider>
    </StrictMode>,
  );
}
