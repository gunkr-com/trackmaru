import { describe, expect, it } from 'vitest';
import { ERROR_SCENARIOS, FEATURE_CHECKS, main, runFile, sdkConsoleLines } from './run.ts';

describe('runner (no browser in unit tests)', () => {
  it('--dry-run returns the plan and launches nothing', async () => {
    let launched = 0;
    const r = await main(['--dry-run', '--engines', 'chromium,webkit', '--out', 'o', '--env', 'darwin'], { launch: async () => (launched++, null as never) });
    expect(launched).toBe(0);
    expect(r.plan).toHaveLength(15);
    expect(r.plan[0]).toMatchObject({ engine: 'chromium', cpu: 1, bundle: 0, order: ['A', 'B', 'C', 'D'] });
  });

  it('raw run files are grouped by engine × env × cpu', () => {
    expect(runFile('/x', { engine: 'webkit', env: 'linux', cpu: 1, bundle: 2, mode: 'C' })).toBe('/x/webkit-linux-cpu1/bundle3-C.json');
  });

  it('error-injection scenarios cover harness §5', () => {
    expect(ERROR_SCENARIOS.map((s) => s.name)).toEqual([
      'IntersectionObserver throws',
      'ResizeObserver throws',
      'MutationObserver throws',
      'localStorage throws',
      'fetch throws synchronously',
      'fetch rejects',
      'collect 500',
      'collect 400',
      'collect 413',
      'tm.js 404',
      'document.hasFocus throws',
      'host overrides history.pushState',
    ]);
    for (const s of ERROR_SCENARIOS) expect(s.init === null || typeof s.init === 'string').toBe(true);
  });

  it('feature checks: B keeps success detection with sections empty; D sends sections', () => {
    expect(FEATURE_CHECKS).toEqual([
      { mode: 'B', expect: { success: true, sectionsEmpty: true } },
      { mode: 'D', expect: { success: true, sectionsEmpty: false } },
    ]);
  });
});

// Verbatim from the Linux A0 canonical run (final-linux-a0-20261114T1826Z, errors.json, firefox 'tm.js 404').
const FF_ORB = 'warning: [JavaScript Warning: "A resource is blocked by OpaqueResponseBlocking, please check browser console for details." {file: "http://127.0.0.1:40747/s/v1/tm.js" line: 0}]';
const FF_SCRIPT = 'warning: [JavaScript Warning: "Loading failed for the <script> with source “http://127.0.0.1:40747/s/v1/tm.js”." {file: "http://127.0.0.1:33097/errors?debug=0" line: 1}]';
const CR_500 = 'error: Failed to load resource: the server responded with a status of 500 (Internal Server Error)';
const CR_404 = 'error: Failed to load resource: the server responded with a status of 404 (Not Found)';
const SDK_WARN = 'warning: [trackmaru] storage unavailable';

describe('error-scenario console classification (browser resource failures vs SDK output)', () => {
  it('regression: the original rule is unchanged for every scenario and engine', () => {
    for (const sc of ERROR_SCENARIOS) {
      for (const e of ['chromium', 'firefox', 'webkit'] as const) {
        expect(sdkConsoleLines(sc.name, e, [CR_500, CR_404])).toEqual([]);
        expect(sdkConsoleLines(sc.name, e, [SDK_WARN, 'error: boom'])).toEqual([SDK_WARN, 'error: boom']);
      }
    }
  });

  it('regression: the Firefox tm.js lines are not hidden in any other scenario or engine', () => {
    for (const sc of ERROR_SCENARIOS) {
      for (const e of ['chromium', 'firefox', 'webkit'] as const) {
        if (sc.name === 'tm.js 404' && e === 'firefox') continue;
        expect(sdkConsoleLines(sc.name, e, [FF_ORB, FF_SCRIPT])).toEqual([FF_ORB, FF_SCRIPT]);
      }
    }
  });

  it('firefox tm.js 404: only the exact native ORB and script-load warnings for /s/v1/tm.js are classified as browser output', () => {
    expect(sdkConsoleLines('tm.js 404', 'firefox', [FF_ORB, FF_SCRIPT])).toEqual([]);
    expect(sdkConsoleLines('tm.js 404', 'firefox', [FF_ORB, SDK_WARN, FF_SCRIPT])).toEqual([SDK_WARN]);
  });

  it('firefox tm.js 404: near-miss lines stay SDK output', () => {
    const near = [
      FF_ORB.replace('/s/v1/tm.js', '/s/v1/other.js'),
      FF_SCRIPT.replace('/s/v1/tm.js', '/x/tm.js'),
      FF_ORB.replace('warning:', 'error:'),
      FF_ORB.replace('127.0.0.1', 'evil.example'),
      FF_SCRIPT + ' extra',
      'warning: [trackmaru] ' + FF_ORB,
    ];
    expect(sdkConsoleLines('tm.js 404', 'firefox', near)).toEqual(near);
  });
});
