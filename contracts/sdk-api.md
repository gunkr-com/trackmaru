# SDK 설치·공개 API 계약 (사이트 운영자 ↔ SDK, contract v2, RC1)

사이트 운영자가 쓰는 스니펫·속성·명령과 SDK가 브라우저에 남기는 것의 전체 목록이다. 개인정보 처리방침 작성용 목록(M3-08)의 원본이기도 하다. 이벤트 형식은 `events.schema.json`, 전송은 `ingest-api.md`, 설정 형식은 `common.schema.json#/$defs/SdkConfig`(예시 `examples/sdk/`).

## 1. 스니펫 (기본: 인라인 stub + 동의 후 로드)

stub은 명령 큐와 동의 게이트만 가진다. **동의 전에는 분석 서버로 어떤 요청도 보내지 않는다**(스크립트·설정·수집 모두 0건). 원격 설정 요청은 없다.

- **복사용 stub은 SDK 패키지의 빌드 산출물(`packages/sdk` → `dist/stub.min.js` 내용과 그 `sha256-…`)만 쓴다.** 설치 화면과 운영 문서는 이 산출물을 그대로 보여 주며, FX-05를 통과한 버전만 배포한다. 이 문서에 손으로 쓴 예시 코드를 두지 않는 이유는 예시와 실제 stub이 어긋나는 것을 막기 위해서다.
- 설치 화면은 `SiteDetail`에서 스니펫을 만든다: `data-key` = 활성 키의 `public_key`, `data-storage-id` = `site_id`, `data-respect-signals` = `settings.respect_signals`, `data-query-allow` = `settings.query_allow`.
- stub이 지켜야 할 동작(SDK 워커가 구현, FX-05가 검증):
  1. `window.trackmaru(command, ...args)`는 호출을 큐에 넣기만 한다. 공개된 `load` 함수는 **없다**. 스크립트 삽입 함수는 stub 클로저 안에만 있어 사이트 코드가 직접 불러 동의 게이트를 우회할 수 없다.
  2. `consent('granted')`를 받으면 **먼저** 신호를 검사한다: `data-respect-signals`(스니펫 속성, 기본 `true`)가 true이고 GPC 또는 DNT가 켜져 있으면 상태를 `blocked_by_signal`로 두고 **SDK script 요청을 만들지 않는다**. 판정식은 `constants.json` `sdk.signals`로 고정한다: GPC = `navigator.globalPrivacyControl === true`, DNT = `navigator.doNotTrack === '1' || window.doNotTrack === '1'`(그 밖의 값은 꺼짐). 신호가 없거나 respect가 false일 때만 script를 삽입한다(SDK가 로드된 뒤 검사하면 FX-05 위반).
  3. 삽입하는 script 요소: `async`, **`referrerPolicy = 'no-referrer'`**, `src = <data-api>/s/v1/tm.js`, `data-key`·`data-storage-id`와 §2 속성 전달. 페이지 Referrer-Policy가 `unsafe-url`이거나 같은 origin이면 script 요청 Referer에 쿼리 포함 전체 URL이 실리기 때문이다(V-03). FX-05가 script 요청의 Referer 0건을 단언한다. 이 단언은 선행 측정이 없고(V-03은 `fetch`만 측정) **M1-03에서 처음 검증**한다. 어떤 엔진에서 실패하면 그 릴리스는 설치 방식 (2) 같은 origin stub 복사와 (3) npm ESM만 지원하고, 그 엔진을 추적 한계로 기록한다(PASS로 보고하지 않음).
  4. `consent('denied')`: 큐를 비우고, **이 사이트 namespace(`tm_<storage id>_*`)의 저장소 키만** 지운다. 같은 origin의 다른 사이트 식별자는 건드리지 않는다.
  5. 이미 삽입된 뒤의 `granted`는 무시한다(중복 로드 없음).
  6. `data-key` 또는 `data-storage-id`가 없거나 형식이 틀리면 추적을 끈다(no-op): 동의와 관계없이 네트워크 0, 저장 0(`data-debug=on`이면 콘솔 오류).
- 엄격한 CSP: (1) 공개된 stub 해시 또는 사이트 nonce를 `script-src`에 추가, (2) stub 산출물을 운영자 사이트의 같은 origin 정적 파일로 복사(1st-party라 분석 서버 요청 아님), (3) npm ESM(`@trackmaru/sdk`, 같은 동의·신호 게이트 내장). 동의 후 `script-src`와 `connect-src`에 분석 호스트 허용이 필요하다. SYN-C는 (2)로 검증한다.
- npm ESM으로 번들한 경우에도 SDK가 같은 동의·신호 게이트를 한 번 더 지킨다. ESM 초기화는 `SdkConfig` 객체를 받으며 `key`나 `storageId`가 없거나 틀리면 스니펫과 똑같이 **추적 비활성 no-op 인스턴스**를 돌려준다(네트워크 0, 저장 0, `debug`일 때만 콘솔 오류).
- 오류 격리: SDK의 공개 API·핸들러는 호스트 페이지로 예외를 던지지 않는다(stub 명령, ESM 초기화, 이벤트 핸들러 모두 내부에서 처리하고 조용히 실패, `debug`일 때만 콘솔).

## 2. 스크립트 속성 (`data-*`, 설치 시 고정. 원격 설정 없음)

| 속성 | `SdkConfig` | 값 | 기본 | 의미 |
|---|---|---|---|---|
| `data-key` | `key` | 공개 키 `pk_…` | 필수 | 사이트 식별(`k`로 전송). 비밀이 아님 |
| `data-storage-id` | `storageId` | 사이트 UUID(`SiteDetail.site_id`) | 필수 | 브라우저 저장소 namespace(§5). **전송하지 않는다**(서버는 `k`로만 사이트를 정한다). 키 회전과 무관하게 고정 |
| `data-api` | `api` | origin | 스크립트 origin | 수집 서버 origin(`/api/v1/collect`) |
| `data-query-allow` | `queryAllow` | 쉼표 구분 키 | 없음 | `utm_*` 외 허용 쿼리 키. SDK는 각 키에 `constants.json` `privacy.forbidden_custom_prop_keys` 정확 일치와 `privacy.forbidden_query_key_segment_pattern`을 적용해 걸린 키와 형식(`^[a-z0-9_]{1,32}$`) 밖 키를 **무시한다**(수집 안 함, debug면 콘솔 경고). 서버도 사이트 설정으로 다시 거른다 |
| `data-hash-routing` | `hashRouting` | `on` | off | `#/`로 시작하는 fragment를 경로로 취급(SYN-C). 규칙은 §4a |
| `data-sections` | `sections` | `off` | on | 섹션 노출·시간 측정 끄기(재배포 없는 롤백 수단). 클릭·폼 이벤트의 `section` 라벨(가장 가까운 `data-tm-section`)과 `data-tm-success` 폼 성공 감지는 이 값과 무관하게 동작한다 |
| `data-heartbeat` | `heartbeat` | `off` | on | heartbeat 끄기 |
| `data-auto-detect` | `autoDetect` | `off` | on | `MutationObserver` 동적 마킹 감지 끄기(V-13 대체안) |
| `data-respect-signals` | `respectSignals` | `false` | `true` | GPC·DNT가 있으면 동의를 무시(`blocked_by_signal`). **실제로 적용되는 값은 설치된 이 속성뿐이다.** 사이트 설정 `respect_signals`는 설치 화면이 이 속성을 만들 때 쓰는 값이며 서버는 강제하지 않는다. 설정을 바꾸면 스니펫을 다시 배포해야 적용된다(설치 화면 고정 경고) |
| `data-debug` | `debug` | `on` | off | 오류를 콘솔에 남김(그 밖에는 조용히 실패) |

## 3. 명령 (`trackmaru(command, ...args)`)

| 명령 | 인자 | 동작 |
|---|---|---|
| `consent` | `'granted'` \| `'denied'` | granted: 신호 검사(§1-2) 후 SDK 로드 또는 활성화, 새 page 인스턴스와 pageview 생성(동의 전 이벤트는 버림, 소급 없음). denied/철회: 큐 폐기, **이 사이트 namespace `tm_<storage id>_*`만** 삭제, 이후 전송 0. 이미 보낸 요청은 되돌릴 수 없다 |
| `track` | `name`(Slug), `attrs?`(객체), `options?`(`{interactive?: boolean}`) | `custom` 이벤트. SDK는 다음 속성을 **보내지 않고 버린다**(1차 방어): 키가 `custom_attr_key_pattern` 밖이거나 `privacy.forbidden_custom_prop_keys`에 있거나 `privacy.forbidden_key_segment_pattern`에 맞는 것, slug가 아닌 문자열 값, 유한수가 아닌 숫자, 그 밖의 타입, 살아남은 속성 10개 초과분. 서버는 등록 키만 저장(2차). 사례: `cases/sanitize.json` A01~A03 |
| `ignore` | `true` \| `false` | 이 브라우저의 전송 중지/재개(운영자 내부 트래픽용). `tm_<storage id>_ignore` 저장 — 동의 후에만 저장 |
| `id` | `callback(anonId \| null)` | 방문자 자기 ID 확인(삭제 요청용). `pending`·`denied`·`blocked_by_signal` → `null`. 동의 후 저장 가능 → 저장된 방문자 ID. 동의 후 저장 차단 → 메모리 ID(이벤트에 `idp:"memory"`로 실리는 값과 같아 삭제 요청에 쓸 수 있지만, 페이지를 떠나면 사라진다는 한계를 안내) |
| `scan` | 없음 | `data-tm-section`·`data-tm-success` 수동 재탐색 |

철회하면 방문자 ID가 지워지므로, 서버 데이터 삭제를 요청하려는 방문자는 **철회 전에** `id`로 확인해야 한다. 운영 문서와 CMP 연동 예시(M3-08 고지 목록)에 이 순서를 적는다.

## 4. 마크업 속성 (사이트 HTML)

`data-tm-section="<slug>"`, `data-tm-click="<slug>"`, `data-tm-form="<slug>"`, `data-tm-success="<form slug>"`. 값이 Slug 패턴 밖이면 SDK가 무시한다. 클릭은 4종 자동(외부 링크 호스트, 다운로드 경로, `mailto:`/`tel:` scheme, 폼 제출 시도) + `data-tm-*`만 보낸다. 외부·다운로드·연락처 중 어느 링크 kind에도 해당하지 않는 요소(같은 사이트 내부 링크, `javascript:` 링크 포함)에 `data-tm-click`이 있으면 `tagged`로 라벨(+`section`)만 보내고 링크 목적지는 보내지 않는다. 요소 텍스트·`id`·클래스·좌표·입력값·입력 이름은 보내지 않는다.

## 4a. URL 정제 (전송 전, 서버와 같은 규칙)

규칙 원문은 `constants.json` `privacy.sanitize`, 실행 사례는 `cases/sanitize.json`(SDK 단위 테스트는 `sdk_*` 사례를 모두 통과해야 한다).

- 단계: raw(브라우저 URL 그대로, 퍼센트 인코딩) → decoded(판정용으로 정확히 한 번 디코딩) → normalized(전송값).
- `path`: `location.pathname`을 `/`로 나눠 세그먼트마다 `decodeURIComponent` 한 번(`+`는 그대로). 디코딩 실패나 디코딩 뒤에도 `%HH`가 남으면(중첩 인코딩) `[token]`. 그 밖에는 `privacy.sanitize.path_segment_rules` 순서대로 첫 일치 규칙이 세그먼트 전체를 `[id]`·`[token]`·`[email]`·`[num]`·`[phone]`으로 바꾼다. 바뀌지 않은 세그먼트는 raw 텍스트를 그대로 쓴다. 날짜형 세그먼트가 `[phone]`이 되는 과마스킹은 알려진 한계다(개인정보 쪽으로 기울임).
- `click.dpath`: 링크 `href`의 pathname에 같은 경로 규칙(쿼리·fragment 제외).
- `q`: `location.search`만 읽는다. `&`로 나누고 첫 `=`에서 키·값을 가른 뒤 `+`를 공백으로 바꾸고 `decodeURIComponent` 한 번(`URLSearchParams` 금지). 키 디코딩 실패 쌍은 무시, 같은 키는 첫 번째만 판정. `utm_*` + 유효 `data-query-allow` 키만 남기고, 값 디코딩 실패·`%HH` 잔존·100자 초과·`privacy.value_drop_rules` 부분 일치(플래그 없는 `RegExp.test`)면 그 파라미터를 버린다. 최대 8개.
- hash routing(`data-hash-routing=on`): `location.hash`가 `#/`로 시작할 때만 `#` 뒤부터 첫 `?`·`&`·`=` 앞까지를 route로 쓰고 path = `location.pathname`(끝 `/` 제거) + route. 나머지 fragment는 버리며 fragment 안의 쿼리는 **수집하지 않는다**. 그 밖의 fragment는 무시한다. hash routing이 꺼져 있으면 fragment를 항상 무시한다.

## 5. 브라우저에 남는 것 (동의 후에만)

저장소 키는 `tm_<storage id>_<name>`이다(`constants.json` `sdk.storage_namespace` = `site_storage_id`). storage id는 사이트 UUID(`data-storage-id`)이며 키 회전과 무관하게 고정이다. 같은 origin에 두 사이트가 있어도 식별자를 공유하지 않는다. 키를 회전해도 namespace가 같아 방문자 연속성이 유지되고, 이전 키 아래에 남는 식별자가 없다. storage id는 브라우저 안에서만 쓰며 수집 요청에 넣지 않는다.

| 키 | 저장소 | 내용 | 수명 |
|---|---|---|---|
| `tm_<storage id>_anon` | localStorage | 방문자 UUID v4 | 동의 철회·삭제 전까지 |
| `tm_<storage id>_sess` | localStorage | `{sess, last_activity_at}` | 비활동 30분 후 교체 |
| `tm_<storage id>_ignore` | localStorage | `1` | `ignore(false)`까지 |

쿠키·sessionStorage·IndexedDB는 쓰지 않는다. localStorage가 막히면 메모리만 쓰고 이벤트 `idp: "memory"`를 보낸다. 동의 상태 자체는 SDK가 저장하지 않는다(사이트의 CMP가 매 페이지 `consent`를 호출한다).

## 6. 네트워크 (동의 후에만)

| 요청 | 방식 |
|---|---|
| SDK 스크립트 | `GET <data-api>/s/v1/tm.js`, `referrerPolicy: no-referrer` |
| 수집 | `fetch(<data-api>/api/v1/collect, {method:'POST', keepalive:true, mode:'cors', credentials:'omit', referrerPolicy:'no-referrer'})`, 본문 `text/plain;charset=UTF-8` 문자열. SDK는 `application/json`을 보내지 않는다(서버가 받더라도) |

- **`sendBeacon`은 기본에서도 대체 경로로도 쓰지 않는다.** 측정 근거(V-03, `_workspace/spikes/V-03/RESULTS.md`): `sendBeacon`은 Referer를 끌 수 없어 같은 origin·`unsafe-url` 정책에서 쿼리 포함 전체 URL을 싣고, 페이지가 `no-referrer`/`same-origin`이면 Firefox·WebKit에서 `Origin: null`이 되어 Origin 검사에서 403으로 사라진다. `fetch(mode:'cors')`는 측정한 모든 엔진에서 실제 Origin을 보냈고 Referer 0건이었다.
- 이탈 처리(V-02): `pagehide`가 `visibilitychange(hidden)`보다 먼저 올 수 있다. 둘 중 **먼저 온 이벤트에서 큐를 한 번만 비우고**, 뒤 핸들러는 그 뒤 새로 생긴 이벤트만 보낸다. 이탈 한 번의 전송 합계 ≤ 61,440 B(Chromium·WebKit keepalive in-flight 64 KiB 공유·지연 해제). 배치 ≤ 50건·≤ 32 KiB. `unload`는 등록하지 않는다(V-04a: `unload` 리스너는 bfcache 복원을 막는다). bfcache 복원 판정은 `pageshow.persisted`만 쓴다.
- 실패(네트워크·429·503): 이벤트를 메모리에 두고 같은 `id`로 한 번만 재시도. 서버는 멱등.
- 이 전송·이탈·Origin 동작(Codex 승인, D-05)은 실제 SDK로 다시 검증해야 한다(M1-03의 FX-04/05, M1-07). spike 통과로 대신하지 않는다.

## 7. 동의 상태

`pending`(기본) → `granted` | `denied` | `blocked_by_signal`(GPC/DNT + `data-respect-signals` true). `pending`·`denied`·`blocked_by_signal`에서는 네트워크 0, 이 사이트 namespace(`tm_<storage id>_*`) 저장소 키 0. `data-key`·`data-storage-id`(ESM은 `key`·`storageId`)가 없거나 틀린 설치는 상태와 무관하게 네트워크 0·저장 0이며 예외도 밖으로 나가지 않는다.

철회의 두 경로를 구분한다. (1) 이 탭이 받은 `consent('denied')`: 큐를 버리고 이 사이트 namespace(`tm_<storage id>_*`) 키를 지운다(위 `denied` 규칙). 이때 `tm_<storage id>_anon`을 가장 먼저 지운다(다른 탭이 `anon`이 남은 채 `ignore` 삭제 같은 다른 키 변화만 먼저 보는 구간을 만들지 않기 위해). (2) 다른 탭의 변화로 닫힘(닫는 쪽만 강화): 동의는 탭(문서)마다 정해지고 탭 사이 전파를 보장하지 않는다. 그 위에서 지속 저장 모드의 SDK는 이 사이트 `tm_<storage id>_anon` 값이 이 탭이 쓰던 값과 달라진 것(값 없음, 다른 UUID, UUID가 아님, 세션 중 읽기 예외)을 확인하면 그 탭에서 닫힌다: 큐 폐기, 타이머 중지, 전송 0, 저장소 쓰기 0, `id` → `null`. 이때 공유 저장소 키는 지우지 않는다(다른 탭이 다시 동의해 만든 값을 지우지 않기 위해). 확인 시점은 저장소 쓰기 직전, 전송 직전(예약 전송·재시도·이탈 전송 포함), 이벤트 생성 전, 새 page 생성 전(bfcache 복원·SPA 이동·`ignore` 해제로 만드는 새 page), `id` 호출, 그리고 이 사이트 namespace 키가 바뀌었다는 localStorage `storage` 이벤트(`ignore`가 먼저 오는 경우, anon 값 변경, `clear` 포함) 수신 때다. 이벤트는 알림일 뿐이고 판단은 항상 anon 저장값을 다시 읽어서 한다(`ignore` 처리보다 먼저). 닫힌 탭은 이 탭이 다시 `consent('granted')`를 받기 전까지 닫혀 있고 다른 탭의 동의로 다시 열리지 않는다. 동의 초기화: 저장된 방문자 ID가 있으면 그 값을 쓴다. 새로 쓴 직후 다시 읽어 값이 없거나 UUID가 아니면 즉시 닫고(다시 만들지 않음), 유효한 다른 UUID일 때만 그 값을 따른다. 초기화 때 저장소 예외는 메모리 모드로 진행하고, 지속 모드 세션 중 anon 읽기 예외는 닫는다. 저장소 쓰기만 실패하는 것은 철회로 보지 않는다. 한계: 메모리 모드(저장 차단)는 신호가 없어 탭별로만 동작한다. origin이 다른 페이지(예: `www`와 apex)는 저장소가 달라 전파되지 않는다. 신호를 받기 전에 이미 보낸 요청은 취소할 수 없다. 두 탭이 거의 동시에(저장소 반영 시간 안에 겹치면) 처음 동의하면 한 탭이 닫힐 수 있다. SDK 밖 코드나 사용자 도구 같은 다른 컨텍스트가 이 namespace에서 `anon`보다 다른 키(예: `ignore`)를 먼저 지우면, 브라우저가 `anon` 삭제를 반영하기 전 짧은 구간에 다른 탭이 그 변화를 정상 변경(예: `ignore` 해제)과 구별할 수 없어 세션 키(`sess`) 쓰기 1건이 생길 수 있다(측정에서 전송 0). `anon` 삭제가 보인 시점부터 닫힌다. 사이트의 CMP는 열린 모든 탭에 `consent('denied')`를 전달해야 한다. 저장소 키를 직접 지우는 것은 이를 대신하지 않는다.

## 8. 스크롤 깊이 표본과 SDK 버전 (contract v2, `metrics.md` "스크롤 표본 정의")

- SDK `0.2.0`부터 스크롤 위치(`scrollY`·`innerHeight`·문서 높이)를 다음 시점에만 읽는다: 페이지 인스턴스 시작 1회, 그 인스턴스의 첫 자격 스크롤 이벤트, 이후에는 직전 성공 표본에서 `SCROLL_SAMPLE_MS`(100 ms) 이상 지난 스크롤 이벤트. 인스턴스가 바뀌면(경로 전환, bfcache 복원 등) 다시 시작한다.
- 읽기는 스크롤 이벤트가 올 때만 일어난다. 타이머·`requestAnimationFrame`·마지막 위치·숨김·이탈 시점 읽기를 추가하지 않는다. 건너뛴 스크롤 이벤트에서도 동의·ignore 확인, 가시성·포커스 확인, 활성 시간·섹션 입력 처리, 세션 갱신은 전과 같은 순서로 한다.
- 결과: `scroll_pct`는 표본 최대값이다. 표본 사이의 순간 최고점과 건너뛴 마지막 위치는 기록되지 않을 수 있다.
- 봉투: `sdk`는 빌드 버전(`0.2.0`), `v`는 2. 이벤트와 봉투의 필드는 contract v1과 같고 새 필드는 없다.
- 지표의 표본 집단을 바꾸는 SDK 변경은 빌드 버전을 바꾼다. 한 버전 문자열을 다른 표본 정의에 다시 쓰지 않는다.
- 스크립트 경로 `/s/v1/tm.js`와 스니펫은 설치 계열 이름이며 바뀌지 않는다.
