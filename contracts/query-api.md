# 조회 API (contract v2, RC1)

스키마: `query-api.schema.json`. 지표 정의: `metrics.md`. 예시: `examples/query/`.

## 공통

- `GET /api/v1/sites/{site_id}/<endpoint>?<QueryParams>`. 같은 origin, 세션 쿠키(`tm_session`). CORS 헤더 없음.
- 권한: 그 사이트의 `owner` 또는 `viewer`. 비구성원·없는 사이트는 같은 404 `not_found`. 미인증 401 `unauthenticated`. 원장 fail-closed 503 `unavailable`.
- `QueryParams`: `from`, `to`(필수, 사이트 시간대 날짜, 양끝 포함, 최대 400일), `compare=previous`(M2, 같은 길이 직전 기간), `interval=day|hour`(hour는 7일 이하), 필터 `path_group`, `source`, `device`(M2), `limit`(행, ≤ 500), `top`(상위 N, ≤ 100). 스키마 밖 파라미터·범위 위반 → 400 `validation_failed`.
- 응답 `{meta, data}`. 엔드포인트 이름과 타입은 1:1이다(`goal-metrics` → `GoalMetricsResponse`/`GoalMetricsData`, `constants.json` `query.fields_by_stage.goal_metrics`). 모든 객체는 `additionalProperties: false`.
- 모든 비율은 필드마다 고정된 `den_type`의 Ratio(`RatioSession`, `RatioVisitor`, `RatioPageInstance`, `RatioSectionInventory`, `RatioSectionSeen`, `RatioSectionExposed`, `RatioEvent`, `RatioSeqSlot`). `den = 0`이면 `rate: null`(화면 `—`). 대시보드는 표시만 하고 다시 계산하지 않는다.
- 날짜 문자열은 DB가 계산한 값 그대로 그린다.

## `meta`

| 필드 | 의미 |
|---|---|
| `tz`, `tzdata` | 사이트 시간대, 시작 시 DB 함수로 확인한 tzdata 버전(확인 불가면 `"unknown"`) |
| `contract`, `metrics_version` | 2, 2 |
| `stage` | 서버가 구현한 필드 단계(`M1`/`M2`) |
| `unavailable` | 이 단계에서 아직 구현되지 않아 `null`인 필드의 점 경로 목록 |
| `provisional` | `now < to 끝 + MAX_SESSION`이면 true: 세션 기준 숫자가 아직 바뀔 수 있음 |
| `exclusions` | 기본 조회에서 뺀 봇·내부 이벤트 수(E) |
| `coverage` | engagement coverage(P), seq gap(P). M1에서는 `null`이고 `unavailable`에 `meta.coverage` |
| `compare`, `filters` | 비교 기간, 적용된 필터 |

## 단계별 null 규칙 (`constants.json` `query.fields_by_stage`)

- 스키마는 M2 필드까지 모두 **필수 키**다. 미구현 필드는 키를 빼지 않고 `null`을 넣고 `meta.unavailable`에 적는다. 키 누락은 스키마 위반이다(`examples/query/OverviewResponse.m1-missing-null-field.invalid.json`).
- M1 서버에는 M2 전용 엔드포인트(pages, sections, transitions, sources, devices, goal-metrics, data-quality, annotations) 라우트가 없으므로 404 `not_found`다. 대시보드는 `overview`의 `meta.stage`가 `M1`이면 해당 화면을 숨긴다.
- `0`과 `null`은 다르다. `null`은 "값 없음/미구현", `0`은 실제 0.

## 엔드포인트

| 경로 | 단계 | data | 코호트 |
|---|---|---|---|
| `overview` | M1 일부 + M2 | `OverviewData` = `session_basis`(S), `event_basis`(E), `series`(일별: 세션·방문자는 S의 시작일, 페이지뷰는 E의 이벤트일), `series_hourly`(interval=hour, DST 23/25개, 라벨에 오프셋), `compare` | S / E |
| `pages` | M2 | `PageRow[]` (`scroll`은 스크롤 표본 2 코호트만. 아래 "`pages`의 MET-16 코호트") | 필드별 고정: pageviews·visitors·시간·scroll·coverage는 P, entries·exits·exit_rate는 S(`exits == exit_rate.num`) |
| `pages/{path}/sections` | M2 | `SectionsData`. `{path}`는 정규화 경로를 `encodeURIComponent`한 값 | P |
| `pages/{path}/transitions` | M2 | 이전·다음 경로 상위 N, 진입·종료 수 | S |
| `sources` | M2 | referrer 호스트(null=직접), UTM | S(진입 pageview 기준) |
| `devices` | M2 | 기기 유형·브라우저·OS·뷰포트 구간 | S(진입 pageview 기준) |
| `goal-metrics` | M2 | `GoalMetricsData`: 목표별 events(E, 개수만), sessions(S), visitors(S의 방문자), 섹션 노출 대비(P), 진입·방문 페이지별(S). 목표 설정 목록·CRUD는 `admin-api.md`의 `/goals`(경로가 겹치지 않게 분리) | 필드별 |
| `data-quality` | M2 | 거부 사유별 수, 봇·내부·의심, orphan, 마스킹, custom 속성 드롭, 노출 없는 클릭, coverage, seq gap, memory ID, 시계 보정 | 필드 설명 |
| `annotations` | M2 | 기간 안 annotation 목록(생성·삭제는 `admin-api.md`) | - |

내보내기 CSV(`?format=csv`가 아니라 `GET …/export?kind=query_csv`)는 `export.md`.

## `pages`의 MET-16 코호트 (contract v2)

`meta.contract`는 이 서버가 구현한 계약 major, `meta.metrics_version`은 이 서버가 적용하는 `metrics.md` 버전이다. 둘 다 저장된 행이 어떻게 수집됐는지를 뜻하지 않는다.

- `PageRow.scroll`은 선택 스냅숏의 `sdk_version`이 스크롤 표본 2로 등록된 P 인스턴스만 센다. `scroll_sampling`은 그 코호트의 표본 id(항상 2)다.
- `scroll_excluded.sampling_1`은 표본 1 빌드, `scroll_excluded.unknown`은 미등록 빌드의 스냅숏을 가진 인스턴스 수다. 스냅숏이 없는 인스턴스는 여기에 들어가지 않는다(`engagement_coverage.den − num`).
- 행 불변식: `scroll.den + scroll_excluded.sampling_1 + scroll_excluded.unknown = engagement_coverage.num`. 필터(`path_group`·`source`·`device`)를 걸어도 필터된 P에 대해 성립한다.
- `engagement_coverage`(MET-10)와 시간 중앙값은 SDK 빌드와 무관하게 모든 스냅숏을 쓴다. `engagement_coverage`는 표본 2 coverage가 아니다.
- `scroll.den`이 0이고 제외 수가 있으면 "표본 2 데이터 없음"이다. "스냅숏 없음"으로 표시하지 않는다.
- 이 두 필드는 닫힌 스키마의 필수 키다. contract v1 응답 검증기는 v2 응답을 받지 못하고 그 반대도 같다. 조회 소비자(대시보드, CSV 내보내기)는 서버와 함께 올린다.
