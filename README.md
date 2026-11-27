# Trackmaru

[English](#english) · [한국어](#한국어)

## English

Trackmaru is a self-hosted website analytics app with a browser SDK, a collection API backed by PostgreSQL, and a dashboard in English and Korean. It measures page views, active time, section engagement, and clicks or goals configured for each site.

The SDK waits for analytics consent before sending requests or writing persistent identifiers. Trackmaru does not store raw IP addresses taken from the connection or trusted forwarding headers. Collected URL metadata can still contain IP literals.

### Run locally

Use Node.js 24.12 or later in the 24.x series, or Node.js 26.x, with pnpm 10.30.0. You also need Docker with Compose and OpenSSL. Start from a fresh checkout in a local directory.

```sh
pnpm install --frozen-lockfile
pnpm --filter @trackmaru/sdk build
docker build -t trackmaru:local .
cd deploy
cp env.example .env
chmod 600 .env
```

In `deploy/.env`, set `TM_PUBLIC_ORIGIN=http://127.0.0.1:8787` and `TM_COOKIE_SECURE=false` for the local trial. Set `TM_PG_SUPERUSER_PASSWORD`, `TM_APP_DB_PASSWORD`, and `TM_MIGRATOR_DB_PASSWORD` to three independently generated values. Run `openssl rand -hex 32` once for each value.

For the initial setup, run the following from `deploy/`. Keep the generated secret for the lifetime of this instance.

```sh
mkdir -p secrets
(set -C; umask 077; openssl rand -hex 32 > secrets/tm_ledger_secret)
sh check-ledger-secret.sh
```

If the readability check fails on native Linux, follow the [Linux secret permissions instructions](docs/OPERATIONS.md#linux-ledger-secret-permissions) before starting the app.

```sh
docker compose up -d --wait
docker compose exec app node src/cli.ts setup-token
```

Open <http://127.0.0.1:8787> and use the one-time setup token to create your first account. For site integration, add a site in the dashboard and use its **Install** screen to get the SDK snippet. Connect the SDK to your consent manager and pass the visitor’s analytics consent on each page. Revoke consent in every open tab when the visitor withdraws it. For ESM, import the built `packages/sdk/dist/index.js` from the source checkout. The npm package is pending publication.

Use `docker compose stop` from `deploy/` to stop the local instance and keep its data.

### Project guides

- [Contributing and running checks](CONTRIBUTING.md#english)
- [Reporting a security issue](SECURITY.md#english)
- [Architecture](docs/ARCHITECTURE.md)
- [Operator guide](docs/OPERATIONS.md#english)
- [MIT License](LICENSE)

## 한국어

Trackmaru는 직접 호스팅하는 웹사이트 분석 앱입니다. 브라우저 SDK, PostgreSQL을 사용하는 수집 API, 한국어와 영어를 지원하는 대시보드로 구성됩니다. 페이지 조회, 활성 체류 시간, 섹션 참여, 사이트별로 설정한 클릭과 목표를 측정합니다.

SDK는 방문자가 분석에 동의한 뒤에만 요청을 전송하고 영구 식별자를 저장합니다. Trackmaru는 연결이나 신뢰할 수 있는 전달 헤더에서 읽은 원본 IP 주소를 저장하지 않습니다. 수집한 URL 메타데이터에는 IP 주소 문자열이 포함될 수 있습니다.

### 로컬에서 실행

Node.js 24.12 이상의 24.x 버전 또는 26.x 버전과 pnpm 10.30.0을 사용하세요. Docker와 Compose, OpenSSL도 필요합니다. 로컬 디렉터리에 저장소를 새로 체크아웃한 상태에서 시작하세요.

```sh
pnpm install --frozen-lockfile
pnpm --filter @trackmaru/sdk build
docker build -t trackmaru:local .
cd deploy
cp env.example .env
chmod 600 .env
```

로컬 실행을 위해 `deploy/.env`에 `TM_PUBLIC_ORIGIN=http://127.0.0.1:8787`과 `TM_COOKIE_SECURE=false`를 설정하세요. `TM_PG_SUPERUSER_PASSWORD`, `TM_APP_DB_PASSWORD`, `TM_MIGRATOR_DB_PASSWORD`에는 `openssl rand -hex 32`를 각각 실행해 생성한 값을 하나씩 입력하세요.

처음 설치할 때 `deploy/`에서 아래 명령을 실행하세요. 이 인스턴스를 사용하는 동안 생성된 비밀 키를 보관하세요.

```sh
mkdir -p secrets
(set -C; umask 077; openssl rand -hex 32 > secrets/tm_ledger_secret)
sh check-ledger-secret.sh
```

네이티브 Linux에서 읽기 검사가 실패하면 앱을 시작하기 전에 [Linux 비밀 파일 권한 설정](docs/OPERATIONS.md#linux-ledger-secret-permissions)을 적용하세요.

```sh
docker compose up -d --wait
docker compose exec app node src/cli.ts setup-token
```

<http://127.0.0.1:8787>을 열고 일회용 설정 토큰으로 첫 계정을 만드세요. 대시보드에서 사이트를 추가한 뒤 **설치** 화면에서 SDK 스니펫을 가져오세요. SDK를 동의 관리 도구에 연결해 페이지마다 방문자의 분석 동의 상태를 전달하세요. 방문자가 동의를 철회하면 열려 있는 모든 탭에 철회 상태를 전달하세요. ESM을 사용하려면 소스에서 빌드한 `packages/sdk/dist/index.js`를 가져오세요. npm 패키지는 아직 공개되지 않았습니다.

`deploy/`에서 `docker compose stop`을 실행하면 데이터를 보존한 채 로컬 인스턴스를 중지할 수 있습니다.

### 프로젝트 안내

- [기여 방법과 검증 명령](CONTRIBUTING.md#한국어)
- [보안 문제 제보](SECURITY.md#한국어)
- [아키텍처](docs/ARCHITECTURE.md)
- [운영 안내](docs/OPERATIONS.md#한국어)
- [MIT 라이선스](LICENSE)
