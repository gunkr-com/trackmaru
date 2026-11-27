// Install screen (contracts/sdk-api.md §1·§2, UX 설치). The snippet is generated from SiteDetail and the SDK's
// built stub artifact; nothing here is hand-written stub code. Install status: GET …/install-status.
import type { InstallStatus, SiteDetail } from '@trackmaru/contracts/admin';
import type { RejectionCounts } from '@trackmaru/contracts/query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api/client.ts';
import { activeKey, buildFileSnippet, buildInlineSnippet, consentLines, cspSource, esmConfig } from '../install/snippet.ts';
import type { StubArtifact } from '../install/stub-artifact.ts';
import { fixed, Parts, useAdminMessages, type Said } from '../i18n/useAdminMessages.tsx';
import { formatCount } from '../lib/format.ts';
import { REJECTION_KEYS, rejectionLabel } from '../lib/labels.ts';
import { ErrorBlock, errorMessage, LoadingBlock, Notice } from '../ui/States.tsx';

export type ClipboardLike = { writeText(text: string): Promise<void> };

const FILE_PATH = '/trackmaru-stub.js';


function CodeBlock({ label, code }: { label: string; code: string }) {
  return (
    <pre className="code" role="region" aria-label={label} tabIndex={0}>
      <code>{code}</code>
    </pre>
  );
}

function StatusResult({ status }: { status: InstallStatus }) {
  const { a, m } = useAdminMessages();
  if (status.state === 'waiting') return <p>{a.install.waiting}</p>;
  if (status.state === 'receiving') {
    return (
      <p>
        {a.install.receivingLead}
        <span className="num">{status.last_received_at ?? '—'}</span>
        {a.install.receivingTail}
      </p>
    );
  }
  const reasons = (REJECTION_KEYS as Array<keyof RejectionCounts>).filter((k) => status.recent_rejections[k] > 0);
  return (
    <div>
      <p>{a.install.rejectedAll}</p>
      <ul>
        {reasons.map((k) => (
          <li key={k}>{a.install.rejectionCount(rejectionLabel(k, m), formatCount(status.recent_rejections[k]))}</li>
        ))}
      </ul>
      {status.recent_rejections.origin_denied > 0 ? <p className="muted">{a.install.originHint}</p> : null}
    </div>
  );
}

function InstallBody({
  site,
  stub,
  apiOrigin,
  clipboard,
  onCheck,
  check,
}: {
  site: SiteDetail;
  stub: StubArtifact | null;
  apiOrigin: string;
  clipboard: ClipboardLike;
  onCheck: () => void;
  check: { kind: 'idle' } | { kind: 'checking' } | { kind: 'done'; status: InstallStatus } | { kind: 'error'; error: unknown };
}) {
  const l = useAdminMessages();
  const { a } = l;
  const [copyMsg, setCopyMsg] = useState<Said | null>(null);
  const key = activeKey(site);
  const consent = consentLines();

  if (!stub) {
    return (
      <Notice tone="error" title={a.install.noStubTitle}>
        {a.install.noStubBody}
      </Notice>
    );
  }
  if (!key) {
    return (
      <Notice tone="warn" title={a.install.noKeyTitle}>
        {a.install.noKeyBody}
      </Notice>
    );
  }

  const snippet = buildInlineSnippet(site, stub, apiOrigin);

  async function copy() {
    try {
      await clipboard.writeText(snippet);
      setCopyMsg(fixed((x) => x.install.copied));
    } catch {
      setCopyMsg(fixed((x) => x.install.copyFailed));
    }
  }

  return (
    <>
      <section className="card stack" aria-labelledby="install-step1">
        <h2 id="install-step1">{a.install.step1}</h2>
        <p>
          <Parts parts={a.install.step1Body} />
        </p>
        <CodeBlock label={a.install.snippet} code={snippet} />
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={copy}>
            {a.install.copy}
          </button>
          <span aria-live="polite" className="muted">
            {copyMsg?.text(l) ?? ''}
          </span>
        </div>
        <p className="caption">
          {a.install.stubCaption(stub.version, formatCount(stub.bytes))}
        </p>
      </section>

      <section className="card stack" aria-labelledby="install-step2">
        <h2 id="install-step2">{a.install.step2}</h2>
        <p>{a.install.step2Body}</p>
        <ul className="plain">
          <li>
            {a.install.grant}
            <code>{consent.grant}</code>
          </li>
          <li>
            {a.install.deny}
            <code>{consent.deny}</code>
          </li>
        </ul>
        <p className="caption">{a.install.withdrawCaption}</p>
      </section>

      <section className="card stack" aria-labelledby="install-step3">
        <h2 id="install-step3">{a.install.step3}</h2>
        <h3>{a.install.m1}</h3>
        <p>
          <Parts parts={a.install.m1Body(cspSource(stub), apiOrigin)} />
        </p>
        <h3>{a.install.m2}</h3>
        <p>
          <Parts parts={a.install.m2Body(FILE_PATH)} />
        </p>
        <CodeBlock label={a.install.fileSnippet} code={buildFileSnippet(site, FILE_PATH, apiOrigin)} />
        <h3>{a.install.m3}</h3>
        <p>{a.install.m3Body}</p>
        <CodeBlock label={a.install.esmConfig} code={JSON.stringify(esmConfig(site, apiOrigin), null, 2)} />
      </section>

      <section className="card stack" aria-labelledby="install-step4">
        <h2 id="install-step4">{a.install.step4}</h2>
        <div className="row">
          <button type="button" className="btn btn-secondary" onClick={onCheck} disabled={check.kind === 'checking'}>
            {a.install.check}
          </button>
        </div>
        <div aria-live="polite">
          {check.kind === 'checking' ? <p className="muted">{a.install.checking}</p> : null}
          {check.kind === 'done' ? <StatusResult status={check.status} /> : null}
          {check.kind === 'error' ? <p>{errorMessage(check.error, l.m)}</p> : null}
        </div>
      </section>
    </>
  );
}

type InstallProps = {
  api: ApiClient;
  siteId: string;
  stub: StubArtifact | null;
  apiOrigin: string;
  clipboard: ClipboardLike;
};

// Keyed by site: switching sites starts from a clean state, so nothing of the previous site (detail, install
// check) can be shown for the new one (DSH-m04).
export function InstallScreen(props: InstallProps) {
  return <InstallScreenForSite key={props.siteId} {...props} />;
}

function InstallScreenForSite({ api, siteId, stub, apiOrigin, clipboard }: InstallProps) {
  const { a } = useAdminMessages();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; site: SiteDetail }>({ kind: 'loading' });
  const [check, setCheck] = useState<{ kind: 'idle' } | { kind: 'checking' } | { kind: 'done'; status: InstallStatus } | { kind: 'error'; error: unknown }>({
    kind: 'idle',
  });

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(() => {
    setState({ kind: 'loading' });
    let live = true;
    api.getSite(siteId).then(
      (site) => {
        if (live) setState({ kind: 'ready', site });
      },
      (error: unknown) => {
        if (live) setState({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId]);

  useEffect(load, [load]);

  const onCheck = () => {
    setCheck({ kind: 'checking' });
    api.installStatus(siteId).then(
      (status) => {
        if (alive.current) setCheck({ kind: 'done', status });
      },
      (error: unknown) => {
        if (alive.current) setCheck({ kind: 'error', error });
      },
    );
  };

  return (
    <>
      <div className="page-head">
        <h1>{a.install.title}</h1>
      </div>
      <Notice tone="warn" title={a.install.redeployTitle}>
        {a.install.redeployBody}
      </Notice>
      {state.kind === 'loading' ? <LoadingBlock label={a.install.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={load} /> : null}
      {state.kind === 'ready' ? (
        <InstallBody site={state.site} stub={stub} apiOrigin={apiOrigin} clipboard={clipboard} onCheck={onCheck} check={check} />
      ) : null}
    </>
  );
}
