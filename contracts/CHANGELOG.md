# Contracts changelog

## 2 — r2 (스크롤 표본 코호트, 2026-11-15. `VERSION` 2, `contract_version` 2, `metrics_version` 2, 내보내기 `format_version` 1 유지)

SDK `0.2.0`이 스크롤 위치를 모든 이벤트가 아니라 100 ms 이상 간격의 이벤트에서만 읽는다(Gun 승인 2026-11-15). 그 값과 이전 값을 한 분포에 섞지 않기 위한 변경이다. 근거: `docs/ADR.md` ADR-018, `_workspace/implementation/sdk-sampling-compat-design.md`, 리뷰 `sdk-sampling-compat-review.md`.

- **비호환(major 2):** `PageRow`에 필수 키 `scroll_sampling`(const 2), `scroll_excluded {sampling_1, unknown}`를 추가한다. 닫힌 schema라 contract 1 응답 검증기와 양방향으로 맞지 않는다. `QueryMeta.contract`와 `ExportHeader.contract`는 const 2다. 조회 소비자(대시보드·CSV)는 서버와 함께 올린다.
- **수집은 직전 major를 함께 받는다:** `IngestBatch.v`는 `enum [1, 2]`(`constants.json` `ingest.accepted_contract_versions`). 이벤트·봉투 필드는 그대로이고 새 필드는 없다. 서버는 받은 `v`를 이벤트의 `contract_version`으로 저장한다(현재 major로 바꾸지 않는다).
- **지표 정의(`metrics_version` 2):** MET-16은 스크롤 표본 2 코호트만 집계한다. `constants.json`에 `metrics.SCROLL_SAMPLE_MS`(100)와 `scroll_sampling {reported: 2, by_sdk_version: {"0.1.0": 1, "0.2.0": 2}}`를 추가한다. 코호트는 선택 스냅숏 행의 `sdk_version` 문자열 정확 일치로 정하고, 등록되지 않은 버전은 미등록이다. MET-16 밖의 지표는 바뀌지 않는다(MET-10은 계속 모든 스냅숏 기준).
- **과거 숫자 영향:** `0.1.0`으로 수집된 인스턴스는 `pages`의 `scroll` 분포에서 빠지고 `scroll_excluded.sampling_1`에 수로 나온다. 저장 행은 고치지 않으며 값은 이벤트 내보내기에 그대로 있다. `0.1.0`만 쓴 사이트는 분포가 비고 제외 수만 보인다. 표본 2는 순간 최고점과 건너뛴 마지막 위치를 놓칠 수 있어 같은 방문이라도 표본 1보다 낮게 나올 수 있다.
- **바뀌지 않는 것:** `events.schema.json`, `common.schema.json`, `admin-api.schema.json`, `fixture.schema.json`, fixture와 사례표, 내보내기 기록 배치(`format_version` 1), 스키마 `$id`·`/api/v1`·`/s/v1/tm.js` 이름(계열 이름이며 major가 아니다).
- 예시: 조회·내보내기 예시의 `contract`/`metrics_version`을 2로, `IngestBatch.json`을 `v: 2`·`sdk: "0.2.0"`으로 바꾸고 `IngestBatch.v1.json`(직전 major, 유효), `IngestBatch.v3.invalid.json`, `PagesResponse.mixed.json`(표본 1·미등록·스냅숏 없음이 섞인 행, 표본 2가 없는 행)을 추가한다. `ExportEventRow.json`은 `0.1.0`·`contract_version` 1 행 그대로 둔다(저장 행은 받은 값을 유지한다).
- 계약 테스트 `tests/r2.test.ts`를 추가하고, `tests/r1d.test.ts`의 버전 고정 단정은 r1d 시점 값이라 r2 테스트로 옮긴다. `generated/*.ts` 재생성.
- 구현 모듈이 따라야 할 것(이 변경에 포함되지 않음): API가 받은 `v` 저장·코호트 분류·자동 annotation 마이그레이션, SDK 표본기와 `0.2.0`, 대시보드 표시.

## 1 — RC1 r1d (M3-09 내보내기, 2026-11-14. `VERSION` 1, `contract_version` 1, `metrics_version` 1, 내보내기 `format_version` 1 유지)

M3-09 구현 중 확인한 계약 공백을 닫는다. 근거: `docs/ADR.md` ADR-017, privacy `privacy-m3-plan-r1.md` M3P-01. 해결표: `_workspace/implementation/contracts-r1d-resolution.md`.

- E5c: `ExportRequest`에 `path`(`SitePath`)를 추가한다. `kind`가 `query_csv`이고 `endpoint`가 `sections`·`transitions`이면 필수이고, 그 밖의 모든 조합(`events`·`config`에 `endpoint`를 함께 보낸 경우 포함)에서는 금지한다(if/then/else). `query_csv` + `sections`·`transitions` 두 요청(이제 path 필요) 말고는 path 없는 기존 조합의 schema 결과를 그대로 유지한다. 이 두 endpoint는 조회 경로가 `pages/{path}/…`인데 내보내기 요청에 path가 없어 enum에 있는 요청을 처리할 수 없었다. `query_csv` 결과는 그 path의 조회 응답 하나다. 나머지 6개 endpoint와 `events`·`config` 요청은 그대로다.
- M3P-01: `query_csv` 문자열 칸의 CSV 수식 보호 규칙(되돌릴 수 있는 `'` 접두, 숫자·boolean 칸 제외)과 사례표 `cases/csv_protect.json`(`fixture.schema.json#/$defs/CsvProtectCases`)을 추가한다. 세 kind 공통 응답 헤더 `Content-Disposition: attachment`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`를 명시한다. "CSV = API" 대조는 숫자 칸 기준이고, 문자열 칸은 되돌리기 뒤에 같다.
- E3a(문서만): `events` 내보내기의 "저장 컬럼 그대로"에 예외 두 가지를 적는다. pageview 행의 `props`는 저장 컬럼에서 다시 조립한 `PageviewProps`이고, 저장 `query`가 null인 행은 `{}`다. 새 데이터는 없다.
- 계약 테스트 `tests/r1d.test.ts`와 참조 구현 `tests/csv-ref.ts`(제품 모듈은 import하지 않는다)를 추가한다. 생성 `generated/*.ts` 재생성.

## 1 — RC1 r1c (문서만, M2 구현 정합, 2026-11-13. wire 필드·스키마 제약·fixture 변경 없음, `VERSION` 1 유지)

동결 정본 문장과 M2 구현·ADR 사이의 차이를 닫는다. 해결표: `_workspace/implementation/contracts-r1c-resolution.md`.

- `events.schema.json` `ClickProps` description(생성 `generated/types.ts` 주석 포함)과 `sdk-api.md` §4: 링크 kind(outbound/download/contact)에 해당하지 않는 요소(같은 사이트 내부 링크, `javascript:` 포함)의 `data-tm-click`은 `tagged`(label, 선택 section), 링크 목적지는 보내지 않는다. 기존 "tagged only for non-link elements" 문장과 §4 "`data-tm-*`만 보낸다"의 충돌 해소(부모 결정 B, ADR-009).
- `sdk-api.md` §7: 이 탭의 `consent('denied')`(namespace 삭제)와 다른 탭 변화로 닫힘(쓰기 0, 공유 키 삭제 없음, `id` → `null`)을 구분하고, 닫힘의 확인 시점·초기화 다시 읽기(값 없음·UUID 아님 → 닫기)·읽기 예외 처리·한계·CMP 책임을 적는다. 확인 시점에 새 page 생성 전을 넣고, 이 탭의 deny는 `anon`을 가장 먼저 지우며, 다른 컨텍스트가 `anon`보다 다른 키를 먼저 지우는 경우의 반영 전 `sess` 쓰기 1건 가능(전송 0)과 동시 첫 동의의 반영 시간 조건, CMP가 키 직접 삭제로 deny 전달을 대신할 수 없음을 적는다(privacy r1c C-1·C-2, P03-R1). privacy P-M2E-03, ADR-009.
- `sdk-api.md` §2 `data-sections`: `off`는 섹션 노출·시간 측정만 끈다. 클릭·폼의 `section` 라벨과 `data-tm-success` 폼 성공 감지는 남는다(privacy OC3).
- `examples/query/GoalMetricsResponse.json`(FX-01 입력에서 목표 G_res·G_soc 두 개만 설정한 사이트의 응답 예시이며 FX-01 목표 전체 응답이 아니다): G_res `by_section` `/projects`·`list` 1/1, G_res `by_visited_page`에 `/` 1/3, G_soc `by_visited_page`에 `/projects` 0/1 추가(MET-20/21 정의값, den ≥ 1 행 모두). `examples/query/DevicesResponse.json`: browser/os를 저장 slug(`chrome`, `macos`)로, viewport `md` → `lg`(FX-01 사람 pageview의 `vw`). query 손계산·실제 HTTP 응답 대조: `_workspace/implementation/contracts-r1c-query-examples-check.md`. 정의·목표 추가 없음.

## 1 — RC1 (M0-05b-r1, 2026-11-13, 동결은 외부 manifest로만 판단)

리뷰 입력: `_workspace/implementation/agy-contract-r1.md`(+addendum), `privacy-contract-r1.md`. 지적별 해결표: `_workspace/evidence/m0-05b-r1-resolution.md`. 동결 전이므로 `VERSION`은 1을 유지한다(이름 변경 포함).

- CON-M01/P-02: 목표 지표 조회 경로 `goals` → `goal-metrics`, 타입 `GoalsResponse`/`GoalsData` → `GoalMetricsResponse`/`GoalMetricsData`, `fields_by_stage.goals` → `goal_metrics`, `ExportRequest.endpoint` `goals` → `goal-metrics`. 관리 `/goals` CRUD는 그대로. 계약 테스트가 (method, path) 중복 0을 검사한다.
- CON-M02/P-01: 세션 전 공개 POST 3개(setup, login, accept-invite)는 엄격 Origin(403 `csrf`) + `application/json`(400 `validation_failed`), CSRF 토큰 없음, 성공 시 새 세션·새 `csrf_token`과 기존 세션 무효화. 로그인 뒤 비GET은 세션 토큰 + Origin + 본문 JSON. `constants.json` `auth.pre_session_endpoints` 등 추가, FX-12 확장.
- P-03/P-04/P-07: SDK가 전송 전에 경로·dpath를 마스킹하고(서버는 2차 방어로 재마스킹), 금지 키 목록을 `data-query-allow`와 `track` 속성에도 적용한다. 정제 규칙(디코딩 1회, `+` 처리, 실패·중첩 인코딩 drop, 부분 일치, hash routing 범위)을 `constants.json` `privacy.sanitize`에 고정하고 실행 사례표 `cases/sanitize.json`(43건)을 추가. FX-07(i)의 SDK 전송 경로를 마스킹 값으로, 원문 경로 서버 방어 사례 (i2) 추가. FX-04 hash routing 기대값 구체화.
- parent E-01: `key`·`storageId`가 없거나 틀리면 스니펫·ESM 모두 추적 비활성 no-op(예외를 호스트로 던지지 않음). r1 초안의 ESM 예외 문구를 바꿨다.
- P-05(Codex 설계 결정): 저장소 namespace를 공개 키에서 **site storage id**(`SiteDetail.site_id`, 스니펫 `data-storage-id`·ESM `storageId` 필수)로 교체. 키 회전과 무관, 전송하지 않음. `common.schema.json#/$defs/SdkConfig`와 `examples/sdk/` 추가. 구현 전이라 이전 namespace 이전 작업은 없다.
- P-06: `SiteSettings.respect_signals`는 스니펫 생성용 값이며 서버가 강제하지 않는다고 명시(재배포 고정 경고). `Sec-GPC` 서버 필드는 추가하지 않는다(미측정).
- P-08/P-09: `id` 명령 상태별 반환값, DNT·GPC 판정식(`sdk.signals`), FX-05 DNT 실행·저장소 문구 정리.
- P-10: stub script Referer 0건은 M1-03에서 처음 검증하고 실패 시 대체 설치 방식만 지원(FX-05 stage_notes).
- P-12: `/metrics`는 별도 포트 loopback 바인드만.
- CON-m01: 머리말 `DRAFT` → `RC1`, "pending/판정 대기" 문구를 Codex 승인으로. CON-m02: `ingest.accepted_content_types`(서버는 text/plain·JSON 수용, SDK는 text/plain만).

## 1 — draft v0 (M0-05a, 2026-11-13, not frozen)

처음 작성. 근거: `_workspace/planning/claude-plan-v2.md` §4–§7, `claude-assumptions-v2.md`, `codex-integration.md`, `_workspace/spikes/*/RESULTS.md`.

계획 대비 계약에서 정한 세부(리뷰 대상):
- custom 이벤트의 속성 객체 이름은 `props.attrs`(계획 §4.2의 "props ≤ 10개"). `props.props` 중첩을 피하려는 이름 변경이다.
- 전송/정제 경계(FX-07(n)): 전송 스키마는 `attrs` 문자열 값(≤ 100자)을 허용하고, 서버가 등록 키·등록 타입 검사로 속성 단위만 버린다. 저장·내보내기 형(`StoredCustomProps`)은 Slug·숫자·불리언만.
- 금지 키는 정확 일치 목록 + 밑줄 세그먼트 패턴(`constants.json` `privacy.forbidden_key_segment_pattern`, `forbidden_query_key_segment_pattern`)으로 custom 키 등록과 `query_allow` 모두에 적용.
- 허용 쿼리 값도 `privacy.value_drop_rules`(이메일·긴 숫자·전화·긴 토큰·JWT)에 맞으면 파라미터를 버린다(SDK·서버 공통).
- 모든 비율 필드는 `den_type`이 고정된 Ratio 형(`RatioSession` 등)을 쓴다.
- `PageRow` 필드별 코호트 고정(P: pageviews·visitors·시간·scroll·coverage / S: entries·exits·exit_rate).
- overview에 `series_hourly`(interval=hour, DST 23/25 버킷, 오프셋 라벨) 추가 — 계획 §5.6의 시간 버킷 요구를 계약에 둔 것.
- 인증: 사이트 범위 owner/viewer, 초대 토큰, 1회용 setup 토큰(D-04).
- SDK 저장소 namespace는 공개 키 전체(부모 경계 지시). 키 회전 시 식별자 초기화. → r1에서 site storage id로 교체.
- V-02/V-03 반영(architect 제안 A, r1에서 Codex 승인 D-05로 표기 변경): 배치 50건·32 KiB 유지, 이탈 1회 전송 ≤ 61,440 B, 큐 1회 drain, `fetch(keepalive, mode:'cors', credentials:'omit', referrerPolicy:'no-referrer')`만 사용(`sendBeacon` 미사용), stub이 삽입하는 script에도 `referrerPolicy='no-referrer'`, Origin 없음·`null`·허용 밖 → 403.
- AGY 사전검사(`_workspace/implementation/agy-contract-precheck.md`) PII-01~03, MET-01~03, TYPE-01 반영.

`metrics_version` 1: `metrics.md` 최초 정의.
