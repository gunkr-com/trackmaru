# 인증·관리 API (contract v2, RC1)

스키마: `admin-api.schema.json`. 예시: `examples/admin/`. 같은 origin 전용, CORS 헤더 없음.

## 공통 규칙

- 세션: 로그인 성공 시 쿠키 `tm_session`(`HttpOnly; Secure; SameSite=Strict; Path=/`). 개발용 `http://localhost`에서만 `Secure` 생략을 허용한다. 서버 측 세션 테이블, 유휴 만료 12시간·절대 만료 7일(`constants.json` `auth`).
- CSRF·요청 형식(`constants.json` `auth`). 검사 순서는 Origin → 토큰 → Content-Type → 본문 스키마다.

  | 요청 | 대상 | 필수 | 실패 |
  |---|---|---|---|
  | 세션 전 공개 POST | `auth.pre_session_endpoints`: `POST /api/v1/auth/setup`, `/auth/login`, `/auth/accept-invite` | `Origin`이 서버 자신의 origin과 정확히 같다(없음·`null`·다름 거부). 본문 `Content-Type: application/json`. `X-CSRF-Token`은 요구하지 않는다(세션이 아직 없으므로, 보내도 무시) | Origin 403 `csrf`, 다른 Content-Type·없음 400 `validation_failed` |
  | 로그인된 상태 변경 | 그 밖의 GET·HEAD 아닌 모든 요청(`logout` 포함) | 유효 세션 + 그 세션에 묶인 `X-CSRF-Token`(`Me.csrf_token`) + 같은 `Origin`. 본문이 있으면 `application/json`, 본문 없는 요청(`DELETE`, `logout`)은 본문을 보내지 않는다 | Origin·토큰 403 `csrf`, Content-Type 400 `validation_failed` |

  관리 API는 CORS를 열지 않으므로 교차 출처에서 `application/json` 요청은 preflight에서 막힌다. 이것과 엄격 Origin 검사가 로그인 CSRF(공격자 계정으로 로그인시키기)를 막는다. 세 공개 POST가 성공하면 **항상 새 세션 ID와 새 `csrf_token`을 발급**하고, 요청에 딸려 온 기존 `tm_session`은 무효화한다(session fixation 방지). FX-12.
- 권한: 사이트 범위 역할 `owner`(설정 변경 가능)·`viewer`(조회만). 비구성원·없는 사이트 → 404 `not_found`(구분하지 않음). viewer가 owner 전용 경로 → 403 `forbidden`. 인스턴스 전역 관리자 개념은 없다(사이트 생성은 로그인 사용자 누구나, 만든 사람이 owner).
- 오류 본문 `ApiError` `{error, message?, fields?}`. 스키마 검증 실패 400 `validation_failed`(`fields`에 위치). 금지 custom 키·금지 쿼리 키 400 `forbidden_prop_key`. 원장 fail-closed 503 `unavailable`.
- 비밀번호는 argon2id로 해시. 로그인 실패는 이유를 구분하지 않는 401 `invalid_credentials`, 로그인 시도 속도 제한 429.
- 상태를 바꾸는 사이트 설정 요청은 `site_config_history`에 기록되고(누가·언제·무엇), 시간대·목표·경로 규칙·키 회전 변경은 `config_change` annotation을 자동으로 만든다.

## 경로

| 메서드·경로 | 요청 | 응답 | 역할 | 단계 |
|---|---|---|---|---|
| `GET /api/v1/auth/state` | - | `AuthState` | 공개 | M1 |
| `POST /api/v1/auth/setup` | `SetupRequest` | 201 `Me` + 새 쿠키. 이미 사용됨 409 `setup_closed` | 공개, 세션 전 규칙(1회용 토큰: 서버 CLI `trackmaru setup-token`이 출력, 해시만 저장) | M1 |
| `POST /api/v1/auth/login` | `LoginRequest` | 200 `Me` + 새 쿠키 | 공개, 세션 전 규칙 | M1 |
| `POST /api/v1/auth/logout` | - | 204, 세션 무효화 | 로그인 | M1 |
| `GET /api/v1/auth/me` | - | `Me` | 로그인 | M1 |
| `POST /api/v1/auth/accept-invite` | `AcceptInviteRequest` | 200 `Me` + 새 쿠키 | 공개, 세션 전 규칙(초대 토큰) | M1 |
| `GET /api/v1/sites` | - | `SiteList`(구성원인 사이트만) | 로그인 | M1 |
| `POST /api/v1/sites` | `SiteCreate` | 201 `SiteCreated`(첫 공개 키 포함) | 로그인 | M1 |
| `GET /api/v1/sites/{id}` | - | `SiteDetail` | owner, viewer | M1 |
| `PATCH /api/v1/sites/{id}` | `SiteUpdate` | `SiteDetail` | owner | M1(이름·시간대·`respect_signals`), M2(`query_allow`), M3(`retention_days` 적용 작업). `respect_signals`는 스니펫 생성용 값이라 바꾸면 스니펫을 다시 배포해야 적용된다(서버는 GPC/DNT를 강제하지 않음). `query_allow`는 서버 필터에 즉시 적용되지만, 키를 추가하면 SDK가 그 키를 보내도록 스니펫 `data-query-allow`도 다시 배포해야 한다. 두 경우 모두 설치 화면 고정 경고 |
| `DELETE /api/v1/sites/{id}` | `SiteDeleteRequest` | 202 `DeletionAccepted`(원장 선기록 + DB 커밋 후) | owner | M3 |
| `POST /api/v1/sites/{id}/keys` | `KeyRotateRequest` | 201 `SiteKey`. 스니펫의 `data-key`만 바뀌고 `data-storage-id`(= `site_id`)는 그대로라 방문자 식별자가 이어진다 | owner | M1 |
| `PUT /api/v1/sites/{id}/origins` | `OriginsPut` | `SiteDetail` | owner | M1 |
| `GET /api/v1/sites/{id}/install-status` | - | `InstallStatus` | owner, viewer | M1 |
| `GET /api/v1/sites/{id}/goals` | - | `GoalList` | owner, viewer | M2 |
| `POST /api/v1/sites/{id}/goals` | `GoalCreate` | 201 `Goal` | owner | M2 |
| `PATCH /api/v1/sites/{id}/goals/{goal_id}` | `GoalUpdate` | `Goal` | owner | M2 |
| `DELETE /api/v1/sites/{id}/goals/{goal_id}` | - | 204 | owner | M2 |
| `POST /api/v1/sites/{id}/goals/preview` | `GoalPreviewRequest` | `GoalPreview` | owner | M2 |
| `GET`·`PUT /api/v1/sites/{id}/path-rules` | `PathRules` | `PathRules` | GET owner·viewer, PUT owner | M2 |
| `GET`·`PUT /api/v1/sites/{id}/internal-ranges` | `InternalRanges` | `InternalRanges` | owner | M2 |
| `GET /api/v1/sites/{id}/custom-prop-keys` | - | `CustomPropKeyList` | owner, viewer | M2 |
| `POST /api/v1/sites/{id}/custom-prop-keys` | `CustomPropKeyCreate` | 201 `CustomPropKey`. 금지 키 400 `forbidden_prop_key` | owner | M2 |
| `DELETE /api/v1/sites/{id}/custom-prop-keys/{key}` | - | 204(이후 그 키는 미등록으로 버려짐. 저장된 과거 값은 보존 기간까지 남음) | owner | M2 |
| `GET /api/v1/sites/{id}/members` | - | `MemberList` | owner | M1 |
| `POST /api/v1/sites/{id}/members` | `MemberInvite` | 201 `MemberInvited`(토큰 1회 표시, 7일 만료) | owner | M1 |
| `PATCH /api/v1/sites/{id}/members/{user_id}` | `MemberRoleUpdate` | `MemberList` | owner. 마지막 owner 강등 409 `conflict` | M1 |
| `DELETE /api/v1/sites/{id}/members/{user_id}` | - | 204. 마지막 owner 409 | owner | M1 |
| `POST /api/v1/sites/{id}/visitor-deletions` | `VisitorDeletionRequest` | 202 `DeletionAccepted` | owner | M3 |
| `GET /api/v1/sites/{id}/config-history` | - | `ConfigHistory` | owner | M2 |
| `POST /api/v1/sites/{id}/annotations` | `AnnotationCreate` | 201 `Annotation`(kind `manual`) | owner | M2 |
| `DELETE /api/v1/sites/{id}/annotations/{annotation_id}` | - | 204(manual만) | owner | M2 |
| `GET /api/v1/sites/{id}/export` | `ExportRequest`(쿼리) | `export.md` | owner | M3 |

## 목표 규칙 (`GoalRule`)

- `pageview_path`: 정규화 경로에 `exact`/`prefix`/`pattern`(경로 규칙 문법: `:name` 한 세그먼트, 끝 `*` 나머지).
- `click`: `kind`, `host`, `dpath`(끝 `*`면 접두), `scheme`, `label`, `section` 중 있는 것 모두 일치(AND). type 외 최소 하나.
- `form`: `stage` + 선택 `form` 라벨.
- `custom`: `name` + 선택 `attrs` 일치(등록 키만 저장되므로 미등록 키 조건은 일치하지 않는다).
- 목표 `kind`(`intent`/`channel_move`/`completion`/`content`)는 표시 문구용이다(`channel_move` → "채널 이동 클릭").

## 경로 규칙 (`PathRules`)

순서대로 평가. `normalize`는 처음 맞는 규칙 하나로 경로를 패턴 문자열로 바꾼다(`/order/:id`). `group`은 이름을 붙인다(조회 `path_group` 필터, 페이지 행 `group`). 저장 이벤트에 소급 적용한다(규칙은 조회 시 계산).

## 운영 엔드포인트

| 경로 | 응답 | 노출 |
|---|---|---|
| `GET /healthz` | `Healthz` | 공개 |
| `GET /readyz` | `Readyz`(DB·마이그레이션·원장 상태). not_ready면 503 | 공개(세부 오류 메시지 없음) |
| `GET /metrics` | 운영 지표(Prometheus 텍스트, 계약 v1 범위 밖 형식). 라벨은 라우트 템플릿·상태 코드만(피어 주소·UA·실제 경로·키·사이트 이름 없음). 출력에 IP 0건을 로그 테스트와 같은 방식으로 검사 | 별도 포트의 loopback(`127.0.0.1`/`::1`) 바인드만. 관리 API 포트에는 없다. 인스턴스 전역 관리자 개념이 없으므로 원격 인증 노출 방식은 v1에 없다 |
