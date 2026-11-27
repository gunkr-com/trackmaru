// Data quality (query data-quality, M2). Filters are accepted by the server but not applied (meta.filters null,
// query-decisions r2 Q1), so the screen sends only the period and says so. Rejections count by receive date (Q9).
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi, FORBIDDEN_WORDS } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { QualityScreen } from './QualityScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function setup(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<Parameters<typeof QualityScreen>[0]> = {}) {
  const api = fakeApi(over);
  const utils = render(<QualityScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} {...props} />);
  return { ...utils, api };
}

describe('QualityScreen', () => {
  it('sends only the period; with URL filters it explains they do not apply here', async () => {
    const { api } = setup({}, { options: { filters: { device: 'mobile' } } });
    await screen.findByRole('table', { name: '거부 사유' });
    expect(api.dataQuality).toHaveBeenCalledWith(SITE_ID, RANGE);
    expect(screen.getByText('데이터 품질에는 필터가 적용되지 않습니다. 사이트 전체 값입니다.')).toBeInTheDocument();
  });

  it('fixed observation notice (C-15); no claims of complete PII removal', async () => {
    setup();
    await screen.findByRole('table', { name: '거부 사유' });
    expect(screen.getByText('동의하지 않은 방문은 관측할 수 없습니다. 브라우저 차단이나 전송 실패로 일부 방문이 수집되지 않을 수 있습니다.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/PII|보장|완전히 제거/);
    for (const w of FORBIDDEN_WORDS) expect(document.body.textContent).not.toContain(w);
  });

  it('rejections: all 8 reasons with counts, counted by receive date; axe clean', async () => {
    const res = ex.dataQuality();
    res.data.rejected.origin_denied = 4;
    const { container } = setup({ dataQuality: vi.fn(async () => res) });
    const t = await screen.findByRole('table', { name: '거부 사유' });
    expect(within(t).getAllByRole('row')).toHaveLength(9);
    expect(within(t).getByRole('row', { name: 'Origin 불일치 4' })).toBeInTheDocument();
    expect(within(t).getByRole('row', { name: '할당량 초과 0' })).toBeInTheDocument();
    expect(screen.getByText(/거부는 저장된 이벤트가 없어 받은 날\(수신일\) 기준으로 셉니다/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  // DSH-M2-DQ01 (ADR-008 M2-06(b), query-decisions A1 r4): only bot and internal events are excluded from the default
  // metrics. Suspicious events are only flagged (kept in the metrics, NAT false positives possible). suspicious /
  // orphan / clock-adjusted are counted without bot·internal; the collection counters include bot·internal.
  it('event counts (E): excluded (bot, internal) apart from flags that stay in the metrics; 0 is a real 0', async () => {
    setup();
    const ex1 = await screen.findByRole('region', { name: '기본 지표에서 제외된 이벤트 (이벤트 기준)' });
    expect(within(ex1).getByRole('group', { name: '봇 이벤트' })).toHaveTextContent('1');
    expect(within(ex1).getByRole('group', { name: '내부 트래픽 이벤트' })).toHaveTextContent('0');
    expect(within(ex1).getByText('봇·내부 트래픽은 모든 기본 지표에서 빠지고 여기에만 셉니다.')).toBeInTheDocument();
    expect(within(ex1).queryByRole('group', { name: '의심 이벤트' })).toBeNull();

    const fl = screen.getByRole('region', { name: '의심·정제 신호 (이벤트 기준)' });
    expect(within(fl).getByText(/제외 대상이 아닙니다\(제외는 봇·내부만\)/)).toBeInTheDocument();
    const sus = within(fl).getByRole('group', { name: '의심 이벤트' });
    expect(sus).toHaveTextContent('0');
    expect(sus).toHaveTextContent('기본 지표에서 빼지 않고 표시만 합니다');
    expect(sus).toHaveTextContent('NAT');
    expect(sus).toHaveTextContent('봇·내부를 뺀 수');
    expect(within(fl).getByRole('group', { name: '세션에 속하지 못한 이벤트' })).toHaveTextContent('봇·내부를 뺀 수');
    expect(within(fl).getByRole('group', { name: '경로 마스킹·쿼리 값 제거 이벤트' })).toHaveTextContent('봇·내부 포함 수집 기준');
    expect(within(fl).getByRole('group', { name: '미등록 속성 키 폐기 (키 수)' })).toHaveTextContent('봇·내부 포함 수집 기준');
    expect(within(fl).getByRole('group', { name: '형식 오류 속성 폐기 (키 수)' })).toHaveTextContent('봇·내부 포함 수집 기준');
    expect(screen.getByRole('group', { name: '노출 없이 섹션 목표 클릭 (인스턴스·섹션 쌍)' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '시계 보정 이벤트 비율 (이벤트 기준)' })).toHaveTextContent('봇·내부를 뺀 이벤트 기준');
    expect(screen.getByText(/거부는 저장된 이벤트가 없어 받은 날\(수신일\) 기준으로 셉니다/)).toHaveTextContent('봇·내부 분류가 없습니다');
  });

  it('ratios with their denominator types (P, seq slot, visitor, event)', async () => {
    setup();
    await screen.findByRole('table', { name: '거부 사유' });
    expect(screen.getByRole('group', { name: '체류 스냅숏 비율 (페이지 인스턴스 기준)' })).toHaveTextContent('4/4 (100.0%)');
    expect(screen.getByRole('group', { name: '전송 누락 추정 (전송 순번 기준)' })).toHaveTextContent('0/10 (0.0%)');
    expect(screen.getByRole('group', { name: '메모리 ID 방문자 비율 (방문자 기준)' })).toHaveTextContent('0/2 (0.0%)');
    expect(screen.getByRole('group', { name: '시계 보정 이벤트 비율 (이벤트 기준)' })).toHaveTextContent('0/10 (0.0%)');
    expect(screen.getByText(/메모리 ID는 브라우저 저장소를 쓸 수 없어 세션 동안만 유지된 ID입니다/)).toBeInTheDocument();
  });

  it('error offers retry', async () => {
    const dataQuality = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(ex.dataQuality());
    setup({ dataQuality });
    (await screen.findByRole('button', { name: '다시 시도' })).click();
    expect(await screen.findByRole('table', { name: '거부 사유' })).toBeInTheDocument();
  });
});
