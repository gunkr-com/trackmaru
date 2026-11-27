// Click kind rule (plan-v2 §4.2 RV1-M06, events.schema ClickProps) and form props (FormProps). The nearest
// a[href] decides the kind: another host name → outbound (host only), same host name + a download extension on
// the last path segment → download (sanitized dpath, ext), mailto:/tel: → contact (scheme only). data-tm-click on
// the element or an ancestor adds `label` without changing the kind; with no kind it makes a `tagged` click.
// section = nearest data-tm-section. Only slug attribute values and the URL parts above are read: never text,
// id, class, coordinates, input values or names.
import { DOWNLOAD_EXTS, HOST_RE } from './constants.ts';
import { isSlug, sanitizeDpath } from './sanitize.ts';

type Props = Record<string, string>;

/** Slug value of the nearest element carrying `attr` (an invalid value there is not looked past). */
function slugOf(el: Element, attr: string): string | undefined {
  const v = el.closest(`[${attr}]`)?.getAttribute(attr);
  return isSlug(v) ? v : undefined;
}
function withSection(p: Props, el: Element): Props {
  const s = slugOf(el, 'data-tm-section');
  if (s) p.section = s;
  return p;
}

function linkKind(a: HTMLAnchorElement, ownHost: string): Props | null {
  let u: URL;
  try {
    u = new URL(a.href);
  } catch {
    return null;
  }
  if (u.protocol === 'mailto:' || u.protocol === 'tel:') return { kind: 'contact', scheme: u.protocol.slice(0, -1) };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== ownHost.toLowerCase()) return HOST_RE.test(host) ? { kind: 'outbound', host } : null;
  const seg = u.pathname.slice(u.pathname.lastIndexOf('/') + 1);
  const dot = seg.lastIndexOf('.');
  const ext = dot > 0 ? seg.slice(dot + 1).toLowerCase() : '';
  const dpath = DOWNLOAD_EXTS.includes(ext) ? sanitizeDpath(a.href) : null;
  return dpath ? { kind: 'download', dpath, ext } : null;
}

export function classifyClick(target: EventTarget | Node | null, ownHost: string): Props | null {
  const node = target as Node | null;
  const el = node && node.nodeType === 3 ? node.parentElement : (node as Element | null);
  if (!el || typeof el.closest !== 'function') return null;
  const a = el.closest('a[href]') as HTMLAnchorElement | null;
  const p = a ? linkKind(a, ownHost) : null;
  const label = slugOf(el, 'data-tm-click');
  if (!p && !label) return null;
  const out: Props = p ?? { kind: 'tagged' };
  if (label) out.label = label;
  return withSection(out, el);
}

/** submit: label from data-tm-form on the form or an ancestor. success: label = the data-tm-success value. */
export function formProps(el: Element, stage: 'submit' | 'success', label?: string): Props {
  const p: Props = { stage };
  const form = stage === 'submit' ? slugOf(el, 'data-tm-form') : isSlug(label) ? label : undefined;
  if (form) p.form = form;
  return withSection(p, el);
}
