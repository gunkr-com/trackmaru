// Korean admin messages are the default and keep the exact wording the existing screens and tests use.
import { describe, expect, it } from 'vitest';
import { GOAL_RULE_KO } from '../lib/goal-rule.ts';
import { adminKo, partsText } from './admin-ko.ts';

describe('admin Korean messages (default)', () => {
  it('keep fixed notices verbatim', () => {
    expect(adminKo.general.redeployWarning).toBe('설정 변경은 이미 설치된 스니펫에 자동 반영되지 않습니다. 새 스니펫을 사이트에 다시 배포해 주세요.');
    expect(adminKo.customProps.warning).toBe('개인을 식별하는 값을 넣지 마세요. slug 형식도 이름을 담으면 개인정보가 될 수 있습니다.');
    expect(adminKo.visitorDeletion.accepted).toBe('삭제 요청이 접수되었습니다.');
    expect(adminKo.members.lastOwner).toBe('마지막 owner는 강등하거나 내보낼 수 없습니다. 다른 owner를 먼저 지정하세요.');
  });

  it('goal-rule validation messages are the shared Korean defaults', () => {
    expect(adminKo.goalRule).toBe(GOAL_RULE_KO);
  });

  it('text parts join into the original sentence', () => {
    expect(partsText(adminKo.install.step1Body)).toBe('모든 페이지의 <head>에 아래 스니펫을 그대로 넣으세요. 공백이나 줄바꿈을 더하면 CSP 해시가 맞지 않습니다.');
    expect(partsText(adminKo.install.m2Body('/trackmaru-stub.js'))).toBe(
      'stub 산출물(stub.min.js)을 사이트의 /trackmaru-stub.js로 복사하고, async나 defer 없이 동의 도구보다 먼저 두세요.',
    );
  });

  it('path rule line errors keep the line number prefix', () => {
    expect(adminKo.pathRules.formatBad(3)).toBe('3번째 줄: "normalize 패턴" 또는 "group 이름 패턴" 형식으로 적으세요.');
  });
});
