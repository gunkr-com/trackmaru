# Trackmaru contracts v1 (RC1)

SDK(`packages/sdk`), 수집·조회·관리 API(`apps/api`), 대시보드(`apps/dashboard`), E2E(`e2e/`, `examples/`)는 **이 디렉터리로만** 맞물린다. 계약에 없는 필드를 보내거나 받지 않는다. 변경은 architect만 한다(구현자는 요청만).

- 상태: **RC1 (M0-05b-r1)**. 독립 리뷰·privacy 리뷰 r1 지적을 반영한 리뷰 후보. 동결(M0-05c)은 Codex만 하며, **동결 여부는 외부 manifest(`_workspace/freeze_contracts.sha`)로만 판단한다.** 이 디렉터리의 머리말은 동결 때 바꾸지 않는다.
- V-02/V-03 반영값(배치·이탈 예산·`fetch(mode:'cors')` 전송·Origin 없음/`null` 403)은 Codex 승인(D-05)이다. 이후 V 결과가 계약을 바꿔야 하면 동결 전에 반영한다.
- 정본 순서: `*.schema.json`(기계 검증) → `*.md`(의미·처리 순서) → `generated/*.ts`(파생, 손으로 고치지 않음).

## 파일

| 파일 | 내용 |
|---|---|
| `VERSION` | 계약 major(정수) |
| `CHANGELOG.md` | 버전별 변경점·이유, 지표 정의 변경 이력 |
| `constants.json` | 공유 상수(배치 한도, 지표 상수, 금지 키, 단계별 필드). `generated/constants.ts`의 원본 |
| `common.schema.json` | 공통 원시형: UUID, Slug, SitePath, Host, Ratio, ApiError 등 |
| `events.schema.json` | SDK 이벤트 5종(`Event` 판별 유니온) |
| `ingest-api.schema.json` + `ingest-api.md` | `POST /api/v1/collect` 봉투·응답·처리 순서·전송/정제 경계 |
| `query-api.schema.json` + `query-api.md` | 조회 API 응답(overview~annotations), meta, 단계별 null 규칙 |
| `admin-api.schema.json` + `admin-api.md` | 인증·사이트·키·Origin·목표·경로 규칙·내부 CIDR·custom 키·구성원·삭제·이력·설치 확인·운영 엔드포인트 |
| `export.schema.json` + `export.md` | 내보내기 형식(JSONL·설정 JSON·CSV) |
| `sdk-api.md` | 사이트 운영자 ↔ SDK 계약: 스니펫, 속성(`SdkConfig`), 명령, URL 정제, 저장소 키, 동의 상태 |
| `cases/sanitize.json` | SDK·서버 공용 URL·속성 정제 사례표(`fixture.schema.json#/$defs/SanitizeCases`). 규칙 원문은 `constants.json` `privacy.sanitize`. SDK 테스트는 `sdk_*`, API 테스트는 `server_*` 사례를 모두 통과해야 한다 |
| `metrics.md` | 지표 정의(MET-01~21), 코호트 S/P/E, 상수, `metrics_version` |
| `fixture.schema.json` + `fixtures/FX-*.json` | 공용 fixture와 손계산 기대값(API·SDK·대시보드·QA 공용) |
| `examples/<area>/<Def>[.<variant>].json` | 정의별 예시 페이로드. `*.invalid.json`은 무효여야 하는 예. 대시보드 목 데이터로 쓴다. `examples/sdk/`는 `common.schema.json#/$defs/SdkConfig` |
| `generated/*.ts` | `scripts/generate.mjs`가 만든 TS 타입·상수(결정적, 타임스탬프 없음, 동결 해시 대상) |
| `tests/*.test.ts` | 계약 자체 테스트 |
| `scripts/generate.mjs` | 생성기 |

## import 진입점 (패키지 이름 `@trackmaru/contracts`)

| 진입점 | 내용 | 소비 모듈 |
|---|---|---|
| `@trackmaru/contracts/events` | `Event`, `PageviewEvent`…`CustomEvent`, `*Props`, `SectionSnapshot`, `CustomAttrValue`, `SdkConfig`, 공통 원시형 | sdk(타입만), api, dashboard(스니펫 생성), e2e |
| `@trackmaru/contracts/constants` | `CONSTANTS`, `METRICS`, `INGEST`, `EVENT`, `INTERACTIVE_TYPES`, `PRIVACY`, `QUERY`, `AUTH`, `SDK` | sdk, api, dashboard, e2e |
| `@trackmaru/contracts/ingest` | `IngestBatch`, `IngestAccepted`, `IngestRejection`, `IngestRejectReason`, `IngestError` | sdk(타입만), api, e2e |
| `@trackmaru/contracts/query` | `QueryParams`, `QueryMeta`, `*Response`, `*Data`, `Ratio`, `NullableRatio` 등 | api, dashboard, e2e |
| `@trackmaru/contracts/admin` | 인증·관리 요청/응답 타입 전부, `GoalRule`, `PathRule` | api, dashboard, e2e |
| `@trackmaru/contracts/export` | `ExportHeader`, `ExportEventRow`, `ConfigExport`, `ExportRequest` | api, e2e |
| `@trackmaru/contracts/fixtures` | `Fixture*`·`SanitizeCase(s)` 타입, `FIXTURE_IDS` | api 테스트, sdk 브라우저 테스트, dashboard 렌더 테스트, e2e |
| `@trackmaru/contracts/cases/sanitize.json` | 정제 사례표 | sdk 단위 테스트, api 단위 테스트 |
| `@trackmaru/contracts` | 위 전부(타입) + 상수 | 편의용 |
| `@trackmaru/contracts/schemas/<file>.schema.json` | JSON Schema 원본(Ajv 2020으로 로드, `$id`가 URN) | api(런타임 검증), e2e(페이로드 검증) |
| `@trackmaru/contracts/fixtures/FX-NN.json` | fixture 데이터 | 테스트 전반 |
| `@trackmaru/contracts/examples/<area>/<file>.json` | 예시 페이로드 | dashboard 목, api 계약 테스트 |

규칙:
- 모듈 안에 이벤트·DTO 타입을 다시 정의하지 않는다. QA는 중복 정의를 결함으로 본다.
- SDK 번들에는 Ajv·스키마를 넣지 않는다. `constants`만 값으로 import하고 나머지는 `import type`.
- API는 모든 `*.schema.json`을 한 Ajv 2020 인스턴스(`strict: true`, `ajv-formats`)에 `addSchema`해서 URN `$ref`를 푼다(`tests/helpers.ts`와 같은 방식).

## 생성·검증

```
pnpm --filter @trackmaru/contracts generate   # generated/*.ts 재생성 (M0-07 이후)
pnpm --filter @trackmaru/contracts test       # 계약 자체 테스트
```
M0-07 뼈대 전에는 `_workspace/contract-selftest/run.sh [generate]`가 Drive 밖 임시 디렉터리에서 같은 테스트와 TypeScript 6.0.3 strict 타입 검사를 돌린다.

## 변경 절차

1. 호환 변경(선택 필드 추가): `VERSION` 유지, `CHANGELOG.md` 기록.
2. 비호환 변경(필드 삭제·의미 변경·필수화, 닫힌 응답 schema에 필수 키 추가 포함): `VERSION` +1, 서버는 직전 major를 한 릴리스 동안 함께 받는다. "함께 받는다"는 수집 봉투(`IngestBatch.v`)에 대한 것이다. 조회·내보내기 응답은 현재 major 하나만 내며, 그 소비자는 서버와 함께 올린다.
3. 지표 정의·상수 변경: `metrics_version` +1, `CHANGELOG.md`에 과거 숫자 영향 기록, 자동 annotation(`definition_change`). 이 annotation은 서버에 새 정의를 설치한 시각(마이그레이션 시각)에 기존 사이트마다 하나 넣는다. 사이트의 SDK가 바뀐 시각이 아니다.
4. 새 수집 항목은 privacy 검토 필수. 동결 후 변경은 architect → privacy 재검토 → Codex 재동결 → 영향 모듈 재검증.

## 이름과 버전 (contract v2)

- 스키마 `$id` 접두 `urn:trackmaru:contracts:v1:`, API 경로 접두 `/api/v1`, 스크립트 경로 `/s/v1/tm.js`는 스키마·API·설치 **계열** 이름이다. **협상된 계약 major가 아니다.** major가 올라가도 이름을 바꾸지 않고, 바뀌지 않은 스키마를 복제하지 않는다. Ajv 인스턴스 하나에 `$id`마다 스키마 하나다.
- 계약 major는 `VERSION` = `constants.json` `contract_version` = 응답 `meta.contract` = 내보내기 헤더 `contract`다(현재 2). 저장 이벤트의 `contract_version`은 그 이벤트를 받을 때의 봉투 major이고, `metrics_version`은 지표 정의 버전, 내보내기 `format_version`은 기록 배치 버전이다. 네 값을 서로 대신 쓰지 않는다.
- fixture 재생: `fixtures/FX-*.json`에는 봉투가 없다. 테스트가 이벤트를 수집 API로 재생할 때 붙이는 `sdk: "0.2.0"`, `v: 2`는 **골라 붙인 합성 코호트**다. fixture 값은 손으로 쓴 것이며 새 표본기가 만든 값이 아니다. 이 표시는 기대값을 보고 대상 코호트(스크롤 표본 2)에 두기 위한 것일 뿐이고, 표본 1(`0.1.0`)·미등록 버전 사례는 따로 명시해서 시험한다.
