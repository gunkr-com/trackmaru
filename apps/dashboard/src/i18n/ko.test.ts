// Korean messages are the default and keep the exact UX_GUIDE wording the existing screens and tests rely on.
import { describe, expect, it } from 'vitest';
import { ko } from './ko.ts';

describe('Korean messages (default)', () => {
  it('keep the fixed UX sentences verbatim', () => {
    expect(ko.overview.observation).toBe('동의하지 않은 방문은 관측할 수 없습니다. 브라우저 차단이나 전송 실패로 일부 방문이 수집되지 않을 수 있습니다.');
    expect(ko.overview.provisional).toBe('최근 기간은 세션이 끝나지 않아 바뀔 수 있습니다.');
    expect(ko.format.den0).toBe('해당 기간 분모 없음');
    expect(ko.format.noValue).toBe('값 없음');
    expect(ko.format.unavailable).toBe('아직 제공되지 않음');
    expect(ko.format.lowSample).toBe('표본 적음');
    expect(ko.labels.direct).toBe('직접 / 유입 정보 없음');
  });
});
