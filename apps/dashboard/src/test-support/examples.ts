// Contract example JSON (contracts/examples/*) typed with the generated contract types.
// Examples are validated by the contracts package's own tests; here they are only re-typed.
import type {
  AuthState,
  ConfigHistory,
  CustomPropKeyList,
  DeletionAccepted,
  Goal,
  GoalList,
  GoalPreview,
  InstallStatus,
  InternalRanges,
  Me,
  MemberInvited,
  MemberList,
  PathRules,
  SiteCreated,
  SiteDetail,
  SiteKey,
  SiteList,
} from '@trackmaru/contracts/admin';
import type {
  AnnotationsResponse,
  DataQualityResponse,
  DevicesResponse,
  GoalMetricsResponse,
  OverviewResponse,
  PagesResponse,
  SectionsResponse,
  SourcesResponse,
  TransitionsResponse,
} from '@trackmaru/contracts/query';
import configHistoryJson from '@trackmaru/contracts/examples/admin/ConfigHistory.json';
import deletionAcceptedJson from '@trackmaru/contracts/examples/admin/DeletionAccepted.json';
import customPropKeyListJson from '@trackmaru/contracts/examples/admin/CustomPropKeyList.json';
import goalJson from '@trackmaru/contracts/examples/admin/Goal.json';
import goalListJson from '@trackmaru/contracts/examples/admin/GoalList.json';
import goalPreviewJson from '@trackmaru/contracts/examples/admin/GoalPreview.json';
import internalRangesJson from '@trackmaru/contracts/examples/admin/InternalRanges.json';
import memberInvitedJson from '@trackmaru/contracts/examples/admin/MemberInvited.json';
import memberListJson from '@trackmaru/contracts/examples/admin/MemberList.json';
import pathRulesJson from '@trackmaru/contracts/examples/admin/PathRules.json';
import siteKeyJson from '@trackmaru/contracts/examples/admin/SiteKey.json';
import annotationsJson from '@trackmaru/contracts/examples/query/AnnotationsResponse.json';
import dataQualityJson from '@trackmaru/contracts/examples/query/DataQualityResponse.json';
import devicesJson from '@trackmaru/contracts/examples/query/DevicesResponse.json';
import goalMetricsJson from '@trackmaru/contracts/examples/query/GoalMetricsResponse.json';
import pagesJson from '@trackmaru/contracts/examples/query/PagesResponse.json';
import pagesMixedJson from '@trackmaru/contracts/examples/query/PagesResponse.mixed.json';
import sectionsJson from '@trackmaru/contracts/examples/query/SectionsResponse.json';
import sourcesJson from '@trackmaru/contracts/examples/query/SourcesResponse.json';
import transitionsJson from '@trackmaru/contracts/examples/query/TransitionsResponse.json';
import authStateJson from '@trackmaru/contracts/examples/admin/AuthState.json';
import installStatusJson from '@trackmaru/contracts/examples/admin/InstallStatus.json';
import meJson from '@trackmaru/contracts/examples/admin/Me.json';
import siteCreatedJson from '@trackmaru/contracts/examples/admin/SiteCreated.json';
import siteDetailJson from '@trackmaru/contracts/examples/admin/SiteDetail.json';
import siteListJson from '@trackmaru/contracts/examples/admin/SiteList.json';
import overviewJson from '@trackmaru/contracts/examples/query/OverviewResponse.json';
import overviewM1Json from '@trackmaru/contracts/examples/query/OverviewResponse.m1.json';

function clone<T>(value: unknown): T {
  return structuredClone(value) as T;
}

export const ex = {
  authState: () => clone<AuthState>(authStateJson),
  me: () => clone<Me>(meJson),
  siteList: () => clone<SiteList>(siteListJson),
  siteDetail: () => clone<SiteDetail>(siteDetailJson),
  siteCreated: () => clone<SiteCreated>(siteCreatedJson),
  installStatus: () => clone<InstallStatus>(installStatusJson),
  overviewM1: () => clone<OverviewResponse>(overviewM1Json),
  overviewM2: () => clone<OverviewResponse>(overviewJson),
  // M2 query (examples are mock data, not value canon: query-decisions r2 parent report 1·2)
  pages: () => clone<PagesResponse>(pagesJson),
  /** Contract example with all three scroll cohorts, a missing snapshot, and an old-only path (den 0). */
  pagesMixed: () => clone<PagesResponse>(pagesMixedJson),
  sections: () => clone<SectionsResponse>(sectionsJson),
  transitions: () => clone<TransitionsResponse>(transitionsJson),
  sources: () => clone<SourcesResponse>(sourcesJson),
  devices: () => clone<DevicesResponse>(devicesJson),
  goalMetrics: () => clone<GoalMetricsResponse>(goalMetricsJson),
  dataQuality: () => clone<DataQualityResponse>(dataQualityJson),
  annotations: () => clone<AnnotationsResponse>(annotationsJson),
  // M2 admin
  goal: () => clone<Goal>(goalJson),
  goalList: () => clone<GoalList>(goalListJson),
  goalPreview: () => clone<GoalPreview>(goalPreviewJson),
  pathRules: () => clone<PathRules>(pathRulesJson),
  internalRanges: () => clone<InternalRanges>(internalRangesJson),
  customPropKeys: () => clone<CustomPropKeyList>(customPropKeyListJson),
  members: () => clone<MemberList>(memberListJson),
  memberInvited: () => clone<MemberInvited>(memberInvitedJson),
  configHistory: () => clone<ConfigHistory>(configHistoryJson),
  siteKey: () => clone<SiteKey>(siteKeyJson),
  // M3
  deletionAccepted: () => clone<DeletionAccepted>(deletionAcceptedJson),
};

export const SITE_ID = '00000000-0000-4000-8000-000000000100';

/** Fake stub artifact with the same shape as @trackmaru/sdk/stub.json (code is NOT the real stub). */
export const FAKE_STUB = {
  code: '!function(){/*fake-stub-for-tests*/}();',
  integrity: 'sha256-6d3/pJA2v4B8co7rL8GpYyq2hU9BjAlIyNicDq9IhYI=', // real sha256 of the fake code
  version: '0.0.0-test',
  bytes: 39,
};
