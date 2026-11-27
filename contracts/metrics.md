# 지표 정의 — `metrics_version` 2 (contract v2, RC1)

정의가 모듈마다 다르면 숫자가 맞지 않는다. SDK·API·대시보드·QA는 이 문서만 따른다. 상수 값은 `constants.json` `metrics`(가정 A-01~A-07, A-19). 상수나 정의를 바꾸면 `metrics_version` +1과 `CHANGELOG.md` 기록이 필요하다.

## 상수

| 상수 | 값 | 의미 |
|---|---|---|
| `SESSION_IDLE_MS` (SDK) | 1,800,000 | 마지막 **사용자 활동**(입력·pageview) 후 이 시간이 지나면 SDK가 새 `sess`를 만든다. heartbeat·engagement는 활동이 아니다 |
| `SESSION_SPLIT_MS` (서버) | 2,100,000 | 같은 `sess` 안 **모든 이벤트** 간격이 이보다 크면 서버가 세션을 나눈다. SDK 버그·위조·시계 문제 안전장치(의미가 SDK 규칙과 다르다) |
| `MAX_SESSION_MS` | 86,400,000 | 세션 시작부터 이 길이를 넘으면 강제 분할. 조회 lookback·lookahead 상한 |
| `IDLE_MS` | 30,000 | 마지막 입력 후 활성 인정 상한 |
| `EXPOSE_RATIO` | 0.5 | 세로 가시 높이 ≥ 섹션 높이의 50% **또는** ≥ 뷰포트 높이의 50%(경계 포함). 가로 잘림은 보지 않음 |
| `EXPOSE_MIN_RUN_MS` | 1,000 | exposed 판정 연속 시간(조회 시 적용) |
| `ENGAGED_ACTIVE_MS` | 10,000 | engaged 세션 활성 시간 임계 |
| `LOW_SAMPLE_DEN` | 30 | 분모 < 30이면 `low_sample` |
| `HEARTBEAT_MS` | 60,000 | 활성 시간이 늘었을 때만 engagement 스냅숏 |
| `SCROLL_SAMPLE_MS` (SDK) | 100 | 스크롤 표본 2에서 성공한 스크롤 기하 표본 사이의 **최소** 간격. 주기가 아니다(아래 "스크롤 표본 정의") |

## 이벤트 분류

- 상호작용(interactive): `pageview`, `click`, `form`, `custom`(기본). 비상호작용: `engagement`, `custom`(`interactive:false`).
- 이탈·세션 시간은 상호작용 이벤트만 본다. 그래서 engagement·heartbeat·섹션을 추가해도 두 지표가 바뀌지 않는다.
- 봇(`is_bot`)·내부(`is_internal`) 이벤트는 모든 기본 지표에서 제외하고 `meta.exclusions`·데이터 품질에만 센다.

## 시간과 날짜

- `occurred_at`은 `ingest-api.md` §서버 부가값의 보정값.
- 날짜·시간 버킷은 **PostgreSQL만** 계산한다: `(occurred_at AT TIME ZONE site.tz)`. 대시보드·Node는 날짜를 다시 계산하지 않는다(V-09: Node ICU tz 2026a와 DB tzdata 2026f가 `America/Vancouver` 2026-11에서 다른 날짜를 낸다).
- `meta.tzdata`는 DB 함수가 읽은 실제 버전, 모르면 `"unknown"`.
- DST 날은 시간 버킷이 23개 또는 25개이고 라벨에 UTC 오프셋을 붙인다(`HourlyPoint.label`).

## 집합(코호트) — 모든 비율은 분자 ⊆ 분모

기간 `[from, to]`는 사이트 시간대 날짜, 양끝 포함.

| 집합 | 정의 | 지표 |
|---|---|---|
| 세션 코호트 `S` | **시작 시각**이 기간 안인 세션. 그 세션의 이벤트는 `to` 이후 것까지 전부 포함 | MET-01, 02, 04~07, 09, 12, 18, 19, 21 |
| 페이지 인스턴스 `P` | **pageview 시각**이 기간 안인 페이지 인스턴스. 그 인스턴스의 engagement·click·form은 `to` 이후 도착분도 포함 | MET-08, 10, 11, 13~16, 20 |
| 이벤트 `E` | `occurred_at`이 기간 안인 이벤트 | MET-03, 17 (개수만, 비율의 분자로 쓰지 않음) |

- 세션 재구성 읽기 범위: `[from 시작 − MAX_SESSION − SESSION_SPLIT, to 끝 + MAX_SESSION]`. 기간 직전에 시작한 세션을 기간 세션으로 세지 않기 위해서다(FX-02 lookback).
- `meta.provisional = (now < to 끝 + MAX_SESSION)`.
- `den = 0` → `rate: null`, 화면 `—`와 "해당 기간 분모 없음"(0%가 아님).
- 화면은 세션 기준(시작일) 묶음과 이벤트 기준 묶음을 나눠 보여 준다(`session_basis` / `event_basis`).

## 정의

| ID | 지표 | 정의 |
|---|---|---|
| MET-01 | 세션 | `(site_id, sess)` 이벤트를 `occurred_at`(동률은 `event_id`)으로 정렬하고, 간격 > `SESSION_SPLIT_MS`이거나 구간 시작부터 `MAX_SESSION_MS` 초과면 나눈 구간. **pageview ≥ 1인 구간만** 센다(없으면 orphan). 시작 시각의 사이트 날짜에 귀속 |
| MET-02 | 방문자 | `S`의 고유 `anon_id`. 기간 방문자는 일별 합이 아니다. 기기·브라우저·저장소 삭제마다 다른 방문자 |
| MET-03 | 페이지뷰 | `E`의 `pageview` 수. 이벤트 날짜 귀속 |
| MET-04 | 이탈 세션 | pageview 정확히 1개 + 그 밖 상호작용 0개. 이탈률 = 이탈 / `S` |
| MET-05 | 한 페이지 세션 | pageview 1개(클릭 무관) / `S` |
| MET-06 | engaged 세션 | pageview ≥ 2 **또는** pageview 외 상호작용 ≥ 1 **또는** 세션 활성 시간 ≥ `ENGAGED_ACTIVE_MS` |
| MET-07 | 세션 시간(span) | 상호작용 이벤트 마지막 − 처음(1개면 0). 중앙값. engagement 미포함 |
| MET-08 | 페이지 활성·가시 시간 | 페이지 인스턴스의 최대 `seq` engagement의 `active_ms`·`visible_ms`. 스냅숏 없으면 **값 없음(null)**, 분모에서 빠지고 coverage에 반영. `final=false`면 하한값 |
| MET-09 | 세션 활성 시간 | 세션 페이지 인스턴스 `active_ms` 합(포커스 배타성 가정, FX-03에서 검증). 값 있는 페이지가 없으면 null |
| MET-10 | engagement coverage | 스냅숏 ≥ 1인 `P` 인스턴스 / `P` (`den_type: page_instance`) |
| MET-11 | seq gap | Σ(인스턴스 `max(seq)` − 받은 고유 seq 수) / Σ `max(seq)` (`den_type: seq_slot`). 유실 추정 |
| MET-12 | 진입·종료 | 세션 첫·마지막 pageview 경로. 종료율 = 그 경로가 마지막인 세션 / 그 경로 pageview가 있는 세션 |
| MET-13 | 섹션 inventory | 섹션을 목록에 포함한 스냅숏이 있는 `P` 인스턴스 수. 섹션 지표 기본 분모 |
| MET-14 | seen / exposed / glimpsed | seen=`seen:true`, exposed=`max_run_ms ≥ EXPOSE_MIN_RUN_MS`, glimpsed=seen∧¬exposed. 비율 분모 inventory, glimpsed 비율 분모 seen. 인스턴스당 최대 1 |
| MET-15 | 섹션 노출 시간 | exposed 인스턴스의 `vis_ms`·`act_ms` 중앙값 |
| MET-16 | 스크롤 깊이(표본 최대값) | **스크롤 표본 2 코호트만**: 선택 스냅숏의 `sdk_version`이 표본 2로 등록된 인스턴스의 `scroll_pct`를 0–24/25–49/50–74/75–99/100 구간 분포로. 표본 1·미등록 인스턴스는 분포에 넣지 않고 제외 수로 표시한다(아래 "스크롤 표본 정의"). 섹션 노출과 별개 |
| MET-17 | 목표 이벤트 수 | `E`에서 목표 규칙에 맞는 이벤트 수. 분자로 쓰지 않음 |
| MET-18 | 세션 전환율 | `S` 중 세션 전체 이벤트에서 목표 ≥ 1인 세션 / `S` |
| MET-19 | 방문자 전환율 | `S`의 방문자 중 `S` 세션에서 목표 ≥ 1 / `S`의 방문자 |
| MET-20 | 섹션 노출 대비 전환 | `P`에서 섹션 안 클릭으로 정의된 목표: 섹션 exposed ∧ 같은 인스턴스에 목표 클릭 / 섹션 exposed 인스턴스. 노출 없이 클릭이면 분자에서 빼고 `click_without_exposure` |
| MET-21 | 콘텐츠 연관 전환 | 경로(그룹) X를 본 `S` 세션 중 X 이후 목표가 있는 세션 / X를 본 세션. 연관이며 인과 아님 |
| MET-22, 23 | 퍼널·리텐션 | M5. 계약 v1 범위 밖 |

목표 규칙(`admin-api` `GoalRule`)은 조회 시점에 저장 이벤트에 적용한다(소급). 수집되지 않은 행동은 소급할 수 없다.

## 스크롤 표본 정의 (`metrics_version` 2)

`scroll_pct`는 한 페이지 인스턴스에서 SDK가 읽은 스크롤 위치 표본의 최대값이다. 어떤 표본을 읽는지가 SDK 빌드마다 다르므로, MET-16은 표본 정의가 같은 인스턴스끼리만 집계한다.

| 표본 id | 읽는 시점 | SDK 빌드(`constants.json` `scroll_sampling.by_sdk_version`) |
|---|---|---|
| 1 | 페이지 시작 1회 + 자격이 있는 모든 스크롤 이벤트 (`metrics_version` 1 정의) | `0.1.0` |
| 2 | 페이지 시작 1회 + 그 페이지의 첫 자격 스크롤 이벤트 + 이후에는 직전 성공 표본에서 `SCROLL_SAMPLE_MS`(100 ms) 이상 지난 스크롤 이벤트 | `0.2.0` |
| 미등록(unknown) | 확인되지 않음 | 그 밖의 모든 문자열(`0.0.0-dev` 포함) |

- **표본 2가 놓치는 것.** 표본은 스크롤 이벤트가 올 때만 읽는다(leading edge). 타이머·`requestAnimationFrame`·마지막 위치·이탈 시점 읽기는 없다. 그래서 두 표본 사이에 지나간 순간 최고점은 기록되지 않고, 건너뛴 **마지막 위치**는 방문자가 그 자리에 계속 머물러도 끝까지 기록되지 않을 수 있다. 100 ms는 표본 사이의 최소 간격이며, 100 ms마다 읽는다는 뜻도 오차 상한도 아니다. 같은 이벤트 흐름에서 표본 2의 값은 표본 1의 값보다 클 수 없다.
- **코호트 판정.** 조회는 인스턴스의 선택 스냅숏(최대 `seq`, 같으면 가장 작은 `event_id`: `scroll_pct`를 주는 바로 그 행)에 저장된 `sdk_version`을 `scroll_sampling.by_sdk_version`에서 **문자열 정확 일치**로 찾는다. 범위·접두 규칙은 없다. pageview 행, 날짜, 봉투 major(`contract_version`)로 판정하지 않는다.
- **보고 대상.** 서버는 `scroll_sampling.reported`(2) 코호트만 `PageRow.scroll`에 집계하고, 표본 1과 미등록 인스턴스 수를 `PageRow.scroll_excluded`에 적는다. 표본 id가 다른 구간 수를 더하지 않는다. `scroll.den + scroll_excluded.sampling_1 + scroll_excluded.unknown = engagement_coverage.num`.
- **다른 지표는 그대로다.** MET-08 시간 중앙값과 MET-10 engagement coverage는 SDK 빌드와 무관하게 모든 스냅숏을 쓴다. MET-10은 표본 2 coverage가 아니다.
- **`sdk_version`은 검증된 값이 아니다.** 클라이언트가 봉투 `sdk`로 보낸 주장이며 수집 키는 공개다. 다른 이벤트 필드와 같은 신뢰 수준이다.
- **버전 규칙.** 지표의 표본 집단을 바꾸는 SDK 변경은 SDK 빌드 버전을 바꿔야 하고, 한 버전 문자열은 하나의 표본 정의에만 묶인다. 표본 2를 유지하는 새 빌드는 등록표에 추가한다(호환 변경, `CHANGELOG.md` 기록).
- **과거 데이터.** `metrics_version` 2는 서버가 적용하는 정의의 버전이다. 저장된 행을 새 표본으로 다시 표시하거나 고치지 않는다. `0.1.0`으로 수집된 인스턴스는 조회에서 `scroll_excluded.sampling_1`로만 보이고, 값 자체는 이벤트 내보내기에 그대로 있다.

## 화면 문구 경계

"채널 이동 클릭"(예약·문의 완료 아님), "다운로드 클릭"(열람 아님), "노출(1초 이상 화면 표시)"(정독 아님), "활성 시간(추정)", "수집된 방문"(동의·차단·전송 성공 범위), "스크롤 깊이 · 표본 v2"(이벤트가 발생할 때 100ms 이상 간격으로 읽은 표본의 최대값. 순간 최고점과 마지막 위치를 놓칠 수 있다. 정독 아님). 동의하지 않은 방문은 관측할 수 없어 동의율도 계산할 수 없다.
