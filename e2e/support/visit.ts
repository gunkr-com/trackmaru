// Step runner for the M2 synthetic scenarios (scenarios/types.ts) and the external-network guard.
import type { BrowserContext, Page } from '@playwright/test';
import type { At, Step } from '../scenarios/types.ts';

export interface RunOptions {
  /** Called right before the consent click (pre-consent request checks). */
  beforeConsent?: (choice: 'granted' | 'denied') => void;
  timeoutMs?: number;
}

/** Wait until the page shows `at` (pathname, and a fragment starting with at.hash when given). */
export function waitAt(page: Page, at: At, timeout = 10_000) {
  return page.waitForFunction(([p, h]) => location.pathname === p && (h === null || location.hash.startsWith(h)), [at.path, at.hash ?? null] as const, { timeout });
}

export async function runSteps(page: Page, origin: string, steps: Step[], opts: RunOptions = {}): Promise<void> {
  const timeout = opts.timeoutMs ?? 10_000;
  for (const s of steps) {
    if (s.do === 'open') await page.goto(origin + s.url);
    else if (s.do === 'consent') {
      opts.beforeConsent?.(s.choice);
      await page.click(s.choice === 'granted' ? '#cmp-accept' : '#cmp-decline', { timeout });
    } else if (s.do === 'click') {
      await page.click(s.selector, { timeout });
      if (s.at) await waitAt(page, s.at, timeout);
    } else if (s.do === 'frameClick') await page.frameLocator(s.frame).locator(s.selector).click({ timeout });
    else if (s.do === 'history') {
      await page.evaluate((d) => history.go(d), s.delta);
      await waitAt(page, s.at, timeout);
    } else if (s.do === 'reload') {
      await page.reload();
      await waitAt(page, s.at, timeout);
    } else if (s.do === 'scrollInner')
      await page.evaluate((sel) => {
        const el = document.querySelector(sel)!;
        el.scrollTop = el.scrollHeight;
      }, s.selector);
    else await page.waitForTimeout(s.ms);
  }
}

const LOCAL = /^(127\.0\.0\.1|localhost|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost)$/;

/** Fulfil the given reserved outbound hosts with a local stub page, abort every other non-local request and
 * return the list of aborted URLs (expected empty). Local requests are not intercepted. */
export async function guardNetwork(ctx: BrowserContext, outbound: string[]): Promise<string[]> {
  const blocked: string[] = [];
  await ctx.route(
    (u) => !LOCAL.test(u.hostname),
    (route) => {
      const u = new URL(route.request().url());
      if (outbound.includes(u.hostname)) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>outbound</title><p>outbound stub</p>' });
      blocked.push(u.href);
      return route.abort();
    },
  );
  return blocked;
}

/** Wait until no new record arrived for 1.5 s (a closed context's keepalive requests can land late). */
export async function quiet(s: { records: unknown[] }) {
  let n = -1;
  while (n !== s.records.length) {
    n = s.records.length;
    await new Promise((r) => setTimeout(r, 1500));
  }
}
