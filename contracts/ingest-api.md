# 수집 API — `POST /api/v1/collect` (contract v2, RC1)

스키마: `ingest-api.schema.json`(`IngestBatch`, `IngestAccepted`, `IngestError`), 이벤트는 `events.schema.json#/$defs/Event`. 상수: `constants.json` `ingest`, `event`, `privacy`, `sdk.transport`. V-02/V-03 결과 반영값(전송 방식·배치·이탈 예산·Origin 정책)은 Codex 승인(D-05)이다. 동결 여부는 외부 manifest(`_workspace/freeze_contracts.sha`)로만 판단한다.

## 요청

- `Content-Type`(`constants.json` `ingest.accepted_content_types`): `text/plain;charset=UTF-8` 또는 `application/json`. 다른 타입 → 400 `malformed_batch`. **SDK는 `text/plain;charset=UTF-8`만 보낸다**(CORS 단순 요청이라 preflight 없음). `application/json`은 SDK가 아닌 호출자·테스트용이며 preflight가 필요하다(CON-m02, Codex 결정).
- SDK 전송 방식(V-02/V-03, `constants.json` `sdk.transport`): `fetch(url, {method:'POST', keepalive:true, mode:'cors', credentials:'omit', referrerPolicy:'no-referrer'})`, 본문은 문자열. `sendBeacon`은 쓰지 않는다(Referer에 쿼리 포함 전체 URL이 실리고 끌 수 없음, no-cors Origin이 `null`일 수 있음). 페이지 이탈 한 번의 전송 합계 ≤ 61,440 B.
- 본문: `IngestBatch` = `{k, v, sdk, sent_at, events[1..50]}`. **`site_id`는 보내지 않는다.** 서버가 공개 키 `k`로 사이트를 정한다.
- `v`는 클라이언트가 빌드된 계약 major다. 서버는 `constants.json` `ingest.accepted_contract_versions`(`[1, 2]`)만 받는다: 2가 현재 major, 1은 직전 major이며 한 릴리스 동안 함께 받는다(`README.md` 변경 절차 2). 두 major의 이벤트 형태는 같다. 그 밖의 값·형식은 지금처럼 봉투 검증 실패(400 `malformed_batch`)다. 경로 `/api/v1`은 API 계열 이름이며 `v`와 무관하다.
- 공개 키는 비밀이 아니고 인증도 아니다. Origin 검사도 브라우저 밖에서는 위조된다(FX-07(d): 위조 요청은 202로 저장되며 데이터 진위를 보장하지 않는다).

## 처리 순서 (구현은 이 순서를 지킨다)

| # | 단계 | 실패 시 |
|---|---|---|
| 1 | 운영 상태: 삭제 원장 시작 검사가 fail-closed면 | 503 `unavailable` |
| 2 | 본문 크기 > `max_body_bytes`(32 KiB, V-02 측정: keepalive 요청당 64 KiB 한도 안) — 스트림을 상한까지만 읽는다 | 413 `too_large` |
| 3 | JSON 파싱 | 400 `malformed_batch` |
| 4 | `events` 개수 > `max_events_per_batch`(50) | 413 `too_large` |
| 5 | 봉투 스키마 `IngestBatch`(이벤트 내용은 아직 보지 않음) | 400 `malformed_batch` |
| 6 | 키 → 사이트. 없는 키·회전으로 폐기된 키·삭제된 사이트 | 403 `key_or_origin` |
| 7 | `Origin`이 사이트 허용 Origin 목록에 있는가. 불일치 → 데이터 품질 `rejected.origin_denied` +1 | 403 `key_or_origin` |
| 7a | `Origin` 헤더가 없거나 값이 `null`: 403 `key_or_origin`, `rejected.origin_denied` +1. 근거: SDK는 `fetch(mode:'cors')`로만 보내며 V-03에서 측정한 모든 엔진이 이 모드에 실제 Origin을 붙였다(Referrer-Policy가 `no-referrer`여도). **Codex 승인(D-05)** | 403 |
| 8 | 속도 제한: 키 버킷 + `HMAC(peer, 메모리 회전 솔트)` 버킷, 사이트 일 할당량 | 429 `rate_limited` / `quota_exceeded`, `Retry-After` 초 |
| 9 | 이벤트별 **전송 검증**: `Event` 스키마. 실패한 이벤트만 거부하고 나머지는 계속 | `rejected[i]` 사유: `unknown_field`(정의 밖 필드, 예: `site_id`), `missing_field`, `invalid_value` |
| 10 | 이벤트별 **정제(거부하지 않음)**: 아래 §정제 | 속성 단위로 버리고 데이터 품질에 집계 |
| 11 | 서버 부가값: `received_at`, `occurred_at`, UA 축약, 봇·내부 판정, `flags` | - |
| 12 | `INSERT … ON CONFLICT (site_id, event_id) DO NOTHING` | 같은 사이트·같은 `id`는 1행(배치 안 중복·재전송 포함). 다른 사이트의 같은 UUID는 별개 행 |
| 13 | 202 `IngestAccepted` `{accepted, rejected[]}`. `accepted`는 유효 이벤트 수(멱등 중복 포함) | - |

거부 사유 매핑: Ajv 오류 keyword가 `additionalProperties`면 `unknown_field`, `required`면 `missing_field`, 그 밖은 `invalid_value`. 한 이벤트에 여럿이면 이 순서로 첫 번째.

## 전송 검증과 정제의 경계 (FX-07(n))

- **전송 스키마는 구조만 막는다.** custom `attrs`는 키 패턴 `^[a-z0-9_]{1,32}$`, 최대 10개, 값은 문자열(≤ 100자)·숫자·불리언이면 통과한다. 자유 문자열 값이 있다고 이벤트 전체를 거부하지 않는다.
- **정제는 서버가 저장 직전에 한다.** custom `attrs`의 각 속성은 다음일 때만 저장한다.
  1. 키가 그 사이트 `custom_prop_keys`에 등록되어 있다. 아니면 그 속성만 버리고 `prop_unregistered` +1(미등록이 먼저 판정된다).
  2. 값이 등록 타입과 맞는다: `slug`는 `common#/$defs/Slug`(공백·`@` 없음, 9자리 이상 연속 숫자 없음), `number`는 유한수, `bool`은 불리언. 아니면 그 속성만 버리고 `prop_invalid` +1.
  - 이벤트는 202로 수락하고 `rejected`에 넣지 않는다. 저장된 `props.attrs`에는 통과한 속성만 남는다(저장·내보내기 형은 `export.schema.json#/$defs/StoredCustomProps`: 값은 Slug·숫자·불리언만).
- **구조 위반은 이벤트 전체 거부다.** `attrs`의 키가 패턴 밖(대문자 등)이거나, 11개 이상이거나, 문자열이 100자를 넘거나, 값이 객체·배열이면 전송 스키마 위반으로 그 이벤트를 `invalid_value`로 거부한다. 정상 SDK는 이런 이벤트를 만들지 않는다.
- 금지 키(`constants.json` `privacy.forbidden_custom_prop_keys`: email, phone, name, password, token, ip 등)는 **등록 자체가 거부**된다(`admin-api` `CustomPropKeyCreate` 스키마 + 400 `forbidden_prop_key`). 그래서 금지 키 값은 항상 미등록으로 버려진다.
- SDK도 slug가 아닌 문자열 값과 금지 키(정확 일치 + `forbidden_key_segment_pattern`)를 보내지 않는다(1차 방어, `sdk-api.md` §3). 서버 정제는 2차 방어다.
- 잔여 한계: 운영자가 사람 이름을 slug로 바꿔 넣는 것(예: `hong_gildong`)은 막지 못한다. 등록 화면·운영 문서에 고정 경고.

## 정제 (그 밖의 필드)

규칙 원문은 `constants.json` `privacy.sanitize`(SDK와 같은 값), 실행 사례는 `cases/sanitize.json`(API 테스트는 `server_*` 사례를 모두 통과해야 한다). 정규식은 모두 플래그 없는 `new RegExp(source).test(value)` 부분 일치다.

| 필드 | 서버 처리 |
|---|---|
| `path` | SDK가 이미 마스킹해서 보낸다(`sdk-api.md` §4a). 서버는 2차 방어로 같은 규칙을 다시 적용한다: `/`로 나눠 세그먼트마다 `decodeURIComponent` 한 번, 실패하거나 `%HH`가 남으면 `[token]`, 아니면 `path_segment_rules` 순서대로 첫 일치 규칙의 토큰(`[id]` `[token]` `[email]` `[num]` `[phone]`)으로 세그먼트 전체를 바꾼다. 바뀌지 않은 세그먼트는 받은 텍스트 그대로. SDK 출력에는 멱등이다. 이어서 사이트 `normalize` 경로 규칙. 마스킹이 하나라도 일어나면 `masked_path_events` +1 (FX-07 (i2): SDK를 거치지 않은 원문 경로) |
| `props.q` | 값은 SDK가 디코딩한 JSON 문자열로 온다. **서버는 다시 디코딩하지 않는다.** `utm_*` 5개 + 사이트 `settings.query_allow`에 있는 키만 남긴다(목록 밖 키 제거는 마스킹으로 세지 않음). 남은 값에 `%HH`가 있거나(중첩 인코딩) `privacy.value_drop_rules`(이메일, 9자리 이상 숫자, 전화번호형, 32자 이상 토큰, JWT) 중 하나에 부분 일치하면 그 파라미터를 버리고 `masked_path_events` +1. 잔여 한계: 이름 같은 자유 텍스트는 탐지하지 못한다 |
| `props.ref` | 호스트 형식(스키마). 사이트 허용 Origin의 호스트와 같으면 `null`로 바꾼다(내부 이동) |
| `click.dpath` | `path`와 같은 세그먼트 재마스킹 |
| `section`, `label`, `form`, `name` | 스키마의 Slug 패턴이 전부(추가 처리 없음) |

## 서버 부가값

- `contract_version` = 검증을 통과한 **받은 `v`** 그대로(1 또는 2). 서버의 현재 major로 바꿔 저장하지 않는다. `sdk_version` = 받은 `sdk` 그대로. 둘 다 클라이언트가 보낸 주장이며, 스크롤 표본 판정은 `sdk_version`만 쓴다(`metrics.md`).

- `occurred_at = ts + (received_at − sent_at)`(배치 단위 시계 보정). 결과가 `[received_at − 24h, received_at + 60s]` 밖이면 `received_at`을 쓰고 `flags`에 `clock_adjusted`.
- UA: `bowser`로 브라우저 계열·major, OS 계열, 기기 유형(`desktop|mobile|tablet|other|unknown`)만 남기고 원문은 버린다(V-06).
- 봇: `isbot(UA)` → `is_bot`, `bot_reason='ua'`. UA가 비었거나 없으면 `bot_reason='ua_missing'`(isbot('')는 false라 자체 규칙). 비율 이상 규칙은 `flags`에 `suspicious`(M2-06). SDK가 보내는 봇 신호 필드는 없다.
- 내부: 피어 주소가 사이트 `internal_ranges`에 들면 `is_internal`. 판정은 메모리에서만.
- 피어 주소: `@hono/node-server/conninfo`의 `getConnInfo`. 소켓 주소가 `TRUST_PROXY` CIDR 안일 때만 `X-Forwarded-For`를 오른쪽부터 읽어 첫 비신뢰 hop을 쓴다(V-11ip). **피어 주소는 DB·로그·응답·오류 메시지에 쓰지 않는다**(FX-07(m)).

## CORS

- 이 경로만 CORS를 연다. 허용 Origin이면 `Access-Control-Allow-Origin: <그 Origin>`, `Vary: Origin`, credentials 없음. `OPTIONS` preflight는 `application/json`(SDK 밖 호출자) 요청용으로 같은 Origin 허용 목록 검사, credentials 없음.
- 다른 API는 CORS 헤더를 내지 않는다.

## 응답

| 상태 | 본문 |
|---|---|
| 202 | `IngestAccepted` |
| 400 | `{"error":"malformed_batch"}` |
| 403 | `{"error":"key_or_origin"}` (없는 키와 Origin 불일치를 구분하지 않음) |
| 413 | `{"error":"too_large"}` |
| 429 | `{"error":"rate_limited"}` 또는 `{"error":"quota_exceeded"}` + `Retry-After` |
| 503 | `{"error":"unavailable"}` |

SDK는 4xx(429 제외)를 재시도하지 않는다. 429·503·네트워크 실패는 같은 `id`로 한 번만 재시도한다.
