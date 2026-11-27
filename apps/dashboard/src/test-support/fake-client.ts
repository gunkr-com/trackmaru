// Injected fake API client for screen tests (no request interception library; architect decision).
import { vi } from 'vitest';
import axe from 'axe-core';
import type { ApiClient } from '../api/client.ts';
import { ApiRequestError } from '../api/client.ts';
import { ex } from './examples.ts';

export function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  let csrf: string | null = null;
  const api: ApiClient = {
    authState: vi.fn(async () => ex.authState()),
    me: vi.fn(async () => ex.me()),
    setup: vi.fn(async () => ex.me()),
    login: vi.fn(async () => ex.me()),
    logout: vi.fn(async () => undefined),
    listSites: vi.fn(async () => ex.siteList()),
    createSite: vi.fn(async () => ex.siteCreated()),
    getSite: vi.fn(async () => ex.siteDetail()),
    installStatus: vi.fn(async () => ex.installStatus()),
    overview: vi.fn(async () => ex.overviewM1()),
    pages: vi.fn(async () => ex.pages()),
    sections: vi.fn(async () => ex.sections()),
    transitions: vi.fn(async () => ex.transitions()),
    sources: vi.fn(async () => ex.sources()),
    devices: vi.fn(async () => ex.devices()),
    goalMetrics: vi.fn(async () => ex.goalMetrics()),
    dataQuality: vi.fn(async () => ex.dataQuality()),
    annotations: vi.fn(async () => ex.annotations()),
    updateSite: vi.fn(async () => ex.siteDetail()),
    putOrigins: vi.fn(async () => ex.siteDetail()),
    rotateKey: vi.fn(async () => ex.siteKey()),
    listGoals: vi.fn(async () => ex.goalList()),
    createGoal: vi.fn(async () => ex.goal()),
    updateGoal: vi.fn(async () => ex.goal()),
    deleteGoal: vi.fn(async () => undefined),
    previewGoal: vi.fn(async () => ex.goalPreview()),
    getPathRules: vi.fn(async () => ex.pathRules()),
    putPathRules: vi.fn(async () => ex.pathRules()),
    getInternalRanges: vi.fn(async () => ex.internalRanges()),
    putInternalRanges: vi.fn(async () => ex.internalRanges()),
    listCustomPropKeys: vi.fn(async () => ex.customPropKeys()),
    createCustomPropKey: vi.fn(async () => ex.customPropKeys().keys[0]!),
    deleteCustomPropKey: vi.fn(async () => undefined),
    listMembers: vi.fn(async () => ex.members()),
    inviteMember: vi.fn(async () => ex.memberInvited()),
    updateMemberRole: vi.fn(async () => ex.members()),
    removeMember: vi.fn(async () => undefined),
    configHistory: vi.fn(async () => ex.configHistory()),
    createAnnotation: vi.fn(async () => ex.annotations().data.annotations[0]!),
    deleteAnnotation: vi.fn(async () => undefined),
    deleteSite: vi.fn(async () => ex.deletionAccepted()),
    requestVisitorDeletion: vi.fn(async () => ex.deletionAccepted()),
    exportData: vi.fn(async () => ({ blob: new Blob(['{}'], { type: 'application/json' }), filename: 'trackmaru-config.json' })),
    setCsrf: (t: string | null) => {
      csrf = t;
    },
    getCsrf: () => csrf,
    ...overrides,
  };
  return api;
}

export const apiError = (status: number, error: string | null, fields?: string[]) =>
  new ApiRequestError(status, error === null ? null : ({ error, ...(fields ? { fields } : {}) } as never));

/** Resolves only when released, to observe loading states. */
export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** axe in jsdom: color-contrast is browser-only (V-10); region is checked on full pages in Playwright. */
export async function axeViolations(container: Element) {
  const res = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/** UX §10.4 / 교정표: words that must never appear in rendered UI. */
export const FORBIDDEN_WORDS = ['읽음', '정독', '문의 완료', '예약', '이력서 열람 완료', '실제 체류 시간', '전체 방문', '개선 효과', '재방문', '국가'];
