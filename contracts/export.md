# 내보내기 형식 (format_version 1, contract v2 RC1, 구현 M3-09)

스키마: `export.schema.json`. `GET /api/v1/sites/{id}/export?kind=…` (owner, `admin-api.md`). 모든 내보내기는 `site_id` 범위이고 삭제된 방문자·사이트를 포함하지 않는다.

쿼리 파라미터(`ExportRequest`): `kind`, `endpoint`, `from`, `to`, `path`. `path`(r1d)는 `SitePath`(정규화 경로)이고 `kind`가 `query_csv`이면서 `endpoint`가 `sections`·`transitions`일 때만 필수다. 그 밖의 모든 조합(다른 endpoint, `events`·`config` — `endpoint`를 함께 보내도)에서는 보내면 400 `validation_failed`다.

| kind | 형식 | 내용 |
|---|---|---|
| `events` | JSONL, `Content-Type: application/x-ndjson` | 1행 `ExportHeader`(`format: trackmaru-events`, 계약·지표 버전, `from`/`to`), 이후 행마다 `ExportEventRow`. 저장 컬럼 그대로이며 `props`는 정제된 타입별 형(`StoredCustomProps` 포함)만 허용. 예외 두 가지(r1d, 새 데이터 없음): (1) `type`이 `pageview`인 행의 `props`는 같은 행의 저장 컬럼으로 다시 조립한 `PageviewProps` `{q: query, ref: referrer_host, nav, vw}`다(수집 때 이 값들은 컬럼으로 옮겨 저장된다), (2) 저장된 `query`가 null인 행(pageview 아님)은 `query`를 `{}`로 쓴다 |
| `config` | JSON `ConfigExport` | 사이트 설정, 목표, 경로 규칙, 내부 CIDR, custom 키, annotations. 구성원·세션·비밀은 제외 |
| `query_csv` | CSV(UTF-8, 헤더 행, RFC 4180) | 조회 API `endpoint` 결과(같은 `from`·`to`, 그 밖의 조회 파라미터는 기본값)를 평탄화. `sections`·`transitions`는 `pages/{path}/sections`·`pages/{path}/transitions` 응답 하나(`path`는 `encodeURIComponent`해서 조회 경로에 넣는다). Ratio는 `<name>_num`, `<name>_den`, `<name>_den_type`, `<name>_rate`(den 0이면 빈 칸) 네 열. 첫 줄 앞에 주석을 넣지 않고, 메타는 응답 헤더 `X-Trackmaru-Contract`, `X-Trackmaru-Metrics-Version`, `X-Trackmaru-Tzdata`. 문자열 칸은 아래 수식 보호를 적용한다 |

## 공통 응답 헤더 (r1d)

세 kind 모두 성공 응답에 다음을 보낸다: `Content-Disposition: attachment`(파일 이름은 구현이 정하며 개인정보를 넣지 않는다), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

## CSV 수식 보호 (`query_csv`, r1d)

스프레드시트가 칸을 수식으로 해석하지 않도록, 응답 schema상 **문자열**인 칸에만 다음 규칙을 적용한다. 숫자·boolean 칸에는 적용하지 않는다(음수 `-`는 그대로).

- 값이 `=` `+` `-` `@` TAB(U+0009) CR(U+000D) LF(U+000A) `'` 중 하나로 시작하거나, 공백(U+0020)·BOM(U+FEFF)으로 시작하고 공백·TAB·CR·LF·BOM만 이어진 뒤 `=` `+` `-` `@`가 오면, 값 앞에 `'` 하나를 붙인다. 정규식: `^(?:[=+\-@\t\r\n']|[ \uFEFF][ \t\r\n\uFEFF]*[=+\-@])`.
- 되돌리기: 문자열 칸이 `'`로 시작하면 정확히 하나를 뗀다. `'`로 시작하는 원래 값에도 붙이므로 모호하지 않다.
- 그 밖의 값은 그대로 쓴다. CSV 따옴표 처리(RFC 4180)는 이 규칙 뒤에 적용한다.
- 사례표: `cases/csv_protect.json`(계약 테스트가 실행).
- "CSV = API" 대조(FX-01)에서 **숫자 칸은 API 값과 같다.** 문자열 칸은 보호 접두 때문에 API 바이트와 다를 수 있으며, 되돌리기 뒤에는 API 값과 같다.

## 그 밖

- 원본 IP·원본 UA·원본 URL은 저장하지 않으므로 내보낼 수 없다.
- 같은 사이트 데이터로 테스트 전용 loader가 JSONL을 빈 DB에 넣으면 FX-01 조회 결과가 같아야 한다(M3-09). 제품 가져오기는 M5.
- 버전 값 네 가지는 뜻이 다르다. `ExportHeader.contract`(2)는 내보낸 서버의 계약 major, `ExportHeader.metrics_version`(2)은 그 서버가 적용하는 `metrics.md` 버전, `ExportHeader.format_version`(1)은 JSONL·설정 JSON의 기록 배치, 행의 `contract_version`은 그 이벤트를 **받을 때의** 봉투 major(`IngestBatch.v`, 1 또는 2)다. 헤더 값은 행이 어떻게 수집됐는지를 말하지 않는다.
- 행의 스크롤 표본(MET-16)은 그 행의 `sdk_version`으로만 정해진다: `constants.json` `scroll_sampling.by_sdk_version`에서 문자열 정확 일치, 없으면 미등록. 내보내기는 `sdk_version`·`contract_version`·`props.scroll_pct`를 저장된 그대로 쓰고 다시 표시하거나 고치지 않는다.
- `query_csv`의 `pages`는 응답 schema에서 열을 만들므로 `scroll_sampling`, `scroll_excluded.sampling_1`, `scroll_excluded.unknown` 열이 생긴다(모든 행의 `scroll_sampling`은 2). CSV에는 `meta`가 없으므로 코호트 정보는 행에 있다.
- 형식을 바꾸면 `format_version` +1. contract v2는 `events`·`config`의 기록 배치를 바꾸지 않으므로 `format_version`은 1 그대로다. r1d(`path` 추가, 헤더·CSV 보호 명문화, events 예외 두 가지 명시)는 출력 형식을 바꾸지 않으므로 `format_version`은 1 그대로다.
