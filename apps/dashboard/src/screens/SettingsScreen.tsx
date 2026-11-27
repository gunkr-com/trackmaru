// Settings (UX 설정). owner changes; viewer reads site, origins, keys, path rules and custom prop keys.
// members, internal-ranges and config-history are owner-only even for GET (admin-api.md), so viewers neither see
// those sections nor send those requests. M3: export, visitor deletion and site deletion are owner-only as well; the
// site deletion zone comes last and, once the site is gone, the app leaves this screen (no reload of a deleted site).
import { useState } from 'react';
import type { ApiClient } from '../api/client.ts';
import { useAdminMessages } from '../i18n/useAdminMessages.tsx';
import { useResource } from '../lib/resource.ts';
import { ErrorBlock, LoadingBlock } from '../ui/States.tsx';
import { ConfigHistory } from './settings/ConfigHistory.tsx';
import { CustomPropsSettings } from './settings/CustomPropsSettings.tsx';
import { DataExport } from './settings/DataExport.tsx';
import { GeneralSettings } from './settings/GeneralSettings.tsx';
import { InternalRangesSettings } from './settings/InternalRangesSettings.tsx';
import { MembersSettings } from './settings/MembersSettings.tsx';
import { OriginsKeys } from './settings/OriginsKeys.tsx';
import { PathRulesSettings } from './settings/PathRulesSettings.tsx';
import { SiteDeletion } from './settings/SiteDeletion.tsx';
import { VisitorDeletion } from './settings/VisitorDeletion.tsx';

type Props = {
  api: ApiClient;
  siteId: string;
  role: 'owner' | 'viewer';
  onSiteChanged?: () => void;
  /** Current user and the app's access refresh after a change of one's own role or membership (QA O-2). */
  selfId?: string;
  onAccessChanged?: () => void;
  /** The site was deleted and the list confirmed it: leave for the site list. */
  onSiteDeleted?: () => void;
};

export function SettingsScreen({ api, siteId, role, onSiteChanged, selfId, onAccessChanged, onSiteDeleted }: Props) {
  const { a } = useAdminMessages();
  const site = useResource(() => api.getSite(siteId), [api, siteId]);
  // QA O-4: every successful change is recorded server-side, so the history section reloads.
  const [historyKey, setHistoryKey] = useState(0);
  const changed = () => setHistoryKey((n) => n + 1);
  const saved = () => {
    site.reload();
    onSiteChanged?.();
    changed();
  };
  const owner = role === 'owner';
  // After a save the site reloads; the sections keep showing the last value meanwhile (no remount, status kept).
  const current = site.state.kind === 'ready' ? site.state.value : site.state.kind === 'loading' ? site.state.stale : undefined;

  return (
    <>
      {owner ? null : (
        <>
          <p className="caption">{a.settings.ownerOnlyChange}</p>
          <p className="caption">{a.settings.ownerOnlyView}</p>
          <p className="caption">{a.settings.ownerOnlyData}</p>
        </>
      )}
      {current === undefined && site.state.kind === 'loading' ? <LoadingBlock label={a.settings.loading} /> : null}
      {site.state.kind === 'error' ? <ErrorBlock error={site.state.error} onRetry={site.reload} /> : null}
      {current !== undefined ? (
        <>
          {/* keyed by site only: after a save the form keeps what was typed (= saved) and its status message */}
          <GeneralSettings key={`g-${siteId}`} api={api} site={current} role={role} onSaved={saved} />
          <OriginsKeys key={`o-${siteId}`} api={api} site={current} role={role} onSaved={saved} />
        </>
      ) : null}
      <PathRulesSettings api={api} siteId={siteId} role={role} onChanged={changed} />
      <CustomPropsSettings api={api} siteId={siteId} role={role} onChanged={changed} />
      {owner ? (
        <>
          <InternalRangesSettings api={api} siteId={siteId} onChanged={changed} />
          <MembersSettings api={api} siteId={siteId} selfId={selfId} onSelfChanged={onAccessChanged} onChanged={changed} />
          <ConfigHistory api={api} siteId={siteId} refresh={historyKey} />
          {current !== undefined ? (
            <>
              <DataExport key={`e-${siteId}`} api={api} site={current} />
              <VisitorDeletion key={`v-${siteId}`} api={api} siteId={siteId} />
              <SiteDeletion key={`d-${siteId}`} api={api} site={current} onGone={() => onSiteDeleted?.()} />
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
