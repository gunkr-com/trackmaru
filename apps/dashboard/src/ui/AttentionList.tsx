// "Points to check" card: the items from lib/attention.ts (server flags and non-zero counts only) as plain sentences
// with the server's numbers. It states what was observed; it does not rate the site as good or bad.
import { useId, type MouseEvent } from 'react';
import { useI18n } from '../i18n/I18n.tsx';
import type { Messages } from '../i18n/ko.ts';
import type { AttentionItem } from '../lib/attention.ts';
import { ratioParts } from '../lib/format.ts';

export function attentionText(item: AttentionItem, m: Messages): string {
  const a = m.attention;
  const r = (x: Parameters<typeof ratioParts>[0]) => ratioParts(x, m).text;
  switch (item.id) {
    case 'provisional':
      return m.attention.provisional;
    case 'lowSample':
      return a.lowSample(item.sessions);
    case 'coverage':
      return a.coverage(r(item.ratio));
    case 'seqGap':
      return a.seqGap(r(item.ratio));
    case 'memoryId':
      return a.memoryId(r(item.ratio));
    case 'excluded':
      return a.excluded(item.bot, item.internal);
    case 'unavailable':
      return a.unavailable(item.count);
    case 'rejected':
      return a.rejected(item.reasons.map((x) => a.rejectedItem(m.labels.rejection[x.key], x.count)).join(', '));
    case 'suspicious':
      return a.suspicious(item.count);
    case 'orphan':
      return a.orphan(item.count);
    case 'propDropped':
      return a.propDropped(item.unregistered, item.invalid);
    case 'clickWithoutExposure':
      return a.clickWithoutExposure(item.count);
    case 'clockAdjusted':
      return a.clockAdjusted(r(item.ratio));
  }
}

type Props = {
  items: AttentionItem[];
  link?: { href: string; label: string; onOpen?: (href: string) => void } | undefined;
};

export function AttentionList({ items, link }: Props) {
  const { m } = useI18n();
  const id = useId();
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!link?.onOpen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    link.onOpen(link.href);
  };
  return (
    <section className="card attention" aria-labelledby={id}>
      <h2 id={id}>{m.attention.title}</h2>
      <p className="caption">{m.attention.caption}</p>
      {items.length === 0 ? (
        <p className="muted">{m.attention.none}</p>
      ) : (
        <ul className="attention-list">
          {items.map((item) => (
            <li key={item.id} className={`attention-item attention-${item.id}`}>
              {attentionText(item, m)}
            </li>
          ))}
        </ul>
      )}
      {link ? (
        <p>
          <a href={link.href} onClick={follow}>
            {link.label}
          </a>
        </p>
      ) : null}
    </section>
  );
}
