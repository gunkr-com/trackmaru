// Display mapping for stored slugs and enums (query-decisions r2 Q8: devices values are stored slugs, null → "unknown";
// the dashboard maps them to display names). Unknown values are shown verbatim as text, never dropped or guessed.
import { describe, expect, it } from 'vitest';
import {
  browserLabel,
  deviceLabel,
  filterSummary,
  goalKindLabel,
  goalRuleSummary,
  osLabel,
  referrerLabel,
  rejectionLabel,
  utmLabel,
  viewportLabel,
} from './labels.ts';

describe('device / browser / os / viewport', () => {
  it.each([
    ['desktop', '데스크톱'],
    ['mobile', '모바일'],
    ['tablet', '태블릿'],
    ['other', '기타'],
    ['unknown', '알 수 없음'],
  ])('device %s → %s', (v, l) => expect(deviceLabel(v)).toBe(l));

  it.each([
    ['chrome', 'Chrome'],
    ['safari', 'Safari'],
    ['firefox', 'Firefox'],
    ['microsoft_edge', 'Microsoft Edge'],
    ['samsung_internet_for_android', 'Samsung Internet'],
    ['unknown', '알 수 없음'],
    ['some_new_browser', 'some_new_browser'],
    ['Chrome', 'Chrome'],
  ])('browser %s → %s', (v, l) => expect(browserLabel(v)).toBe(l));

  it.each([
    ['macos', 'macOS'],
    ['ios', 'iOS'],
    ['windows', 'Windows'],
    ['android', 'Android'],
    ['linux', 'Linux'],
    ['chrome_os', 'ChromeOS'],
    ['unknown', '알 수 없음'],
    ['haiku', 'haiku'],
  ])('os %s → %s', (v, l) => expect(osLabel(v)).toBe(l));

  it.each([
    ['xs', 'xs (576px 미만)'],
    ['sm', 'sm (576–767px)'],
    ['md', 'md (768–991px)'],
    ['lg', 'lg (992–1199px)'],
    ['xl', 'xl (1200px 이상)'],
    ['unknown', '알 수 없음'],
  ])('viewport %s → %s', (v, l) => expect(viewportLabel(v)).toBe(l));
});

describe('sources', () => {
  it('referrer null → 직접 / 유입 정보 없음; host verbatim', () => {
    expect(referrerLabel(null)).toBe('직접 / 유입 정보 없음');
    expect(referrerLabel('search.example')).toBe('search.example');
  });
  it('UTM null → (없음), "" stays distinguishable as (빈 값)', () => {
    expect(utmLabel(null)).toBe('(없음)');
    expect(utmLabel('')).toBe('(빈 값)');
    expect(utmLabel('newsletter')).toBe('newsletter');
  });
});

describe('goals', () => {
  it.each([
    ['intent', '관심 행동'],
    ['channel_move', '채널 이동 클릭'],
    ['completion', '완료 신호'],
    ['content', '콘텐츠'],
  ])('kind %s → %s', (k, l) => expect(goalKindLabel(k as never)).toBe(l));

  it.each([
    [{ type: 'pageview_path', match: 'exact', value: '/thanks' }, '페이지뷰 경로 = /thanks'],
    [{ type: 'pageview_path', match: 'prefix', value: '/projects' }, '페이지뷰 경로가 /projects 로 시작(문자열 접두)'],
    [{ type: 'pageview_path', match: 'pattern', value: '/order/:id' }, '페이지뷰 경로 패턴 /order/:id'],
    [{ type: 'click', kind: 'download', dpath: '/files/*' }, '다운로드 클릭 · 경로 /files/*'],
    [{ type: 'click', kind: 'outbound', host: 'social.example' }, '외부 링크 클릭 · 호스트 social.example'],
    [{ type: 'click', section: 'contact' }, '클릭 · 섹션 contact'],
    [{ type: 'click', scheme: 'mailto', label: 'email' }, '클릭 · mailto · 라벨 email'],
    [{ type: 'form', stage: 'submit' }, '폼 제출 시도'],
    [{ type: 'form', stage: 'success', form: 'contact' }, '폼 제출 성공 · 폼 contact'],
    [{ type: 'custom', name: 'signup' }, '사용자 정의 이벤트 signup'],
    [{ type: 'custom', name: 'plan', attrs: { tier: 'pro', seats: 3 } }, '사용자 정의 이벤트 plan · tier=pro, seats=3'],
  ])('rule %j → %s', (rule, text) => expect(goalRuleSummary(rule as never)).toBe(text));
});

describe('data quality', () => {
  it.each([
    ['origin_denied', 'Origin 불일치'],
    ['rate_limited', '요청 속도 제한'],
    ['quota_exceeded', '할당량 초과'],
    ['unknown_field', '알 수 없는 필드'],
    ['missing_field', '필수 필드 누락'],
    ['invalid_value', '잘못된 값'],
    ['malformed_batch', '형식 오류 배치'],
    ['too_large', '크기 초과'],
  ])('rejection %s → %s', (k, l) => expect(rejectionLabel(k as never)).toBe(l));
});

describe('filterSummary (top bar)', () => {
  it('lists active filters in a fixed order with display names; empty source = direct', () => {
    expect(filterSummary({ device: 'tablet', source: '', path_group: 'blog' })).toEqual(['경로 그룹: blog', '유입: 직접 / 유입 정보 없음', '기기: 태블릿']);
    expect(filterSummary({ source: 'search.example' })).toEqual(['유입: search.example']);
    expect(filterSummary(undefined)).toEqual([]);
  });
});
