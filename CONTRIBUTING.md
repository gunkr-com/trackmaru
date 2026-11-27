# Contributing to Trackmaru

[English](#english) · [한국어](#한국어)

## English

For a bug report, include the revision, environment, expected behavior, and steps to reproduce it with synthetic data. Use the [security reporting process](SECURITY.md#english) for potential vulnerabilities or unintended data exposure.

Keep pull requests focused. Add a regression test for behavior changes and summarize what you verified. SDK, API, and dashboard changes should stay compatible with the shared [contracts](contracts/README.md). Discuss any proposed contract change with maintainers before implementation.

### Run the checks

Install Node.js, pnpm, and Docker as described in the [README](README.md#run-locally). Run the following from the repository root. The full test suite needs the development PostgreSQL container started by `pnpm db:up`.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm db:up
pnpm test
pnpm --filter @trackmaru/e2e exec playwright install chromium webkit
TM_REAL_API=1 pnpm test:e2e --workers=2
pnpm --filter @trackmaru/dashboard test:browser --workers=2
```

On Linux, add `--with-deps` to the Playwright install command to install browser system dependencies, as CI does. After testing, run `pnpm db:down` to stop the development database.

## 한국어

버그를 제보할 때는 문제가 발생한 리비전과 환경, 기대한 동작, 합성 데이터로 재현하는 절차를 적어 주세요. 보안 취약점이나 의도하지 않은 데이터 노출이 의심되면 [보안 제보 절차](SECURITY.md#한국어)를 이용해 주세요.

풀 리퀘스트는 한 가지 변경에 집중해 주세요. 동작을 바꾸는 경우 회귀 테스트를 추가하고 검증한 내용을 요약해 주세요. SDK, API, 대시보드는 [공통 계약](contracts/README.md)과 호환되어야 합니다. 계약 변경이 필요하면 구현 전에 유지보수 담당자와 논의해 주세요.

### 검증 실행

[README](README.md#로컬에서-실행)에 명시된 Node.js와 pnpm 버전 및 Docker를 준비한 뒤 저장소 루트에서 아래 명령을 실행하세요. 전체 테스트에는 `pnpm db:up`으로 시작한 개발용 PostgreSQL 컨테이너가 필요합니다.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm db:up
pnpm test
pnpm --filter @trackmaru/e2e exec playwright install chromium webkit
TM_REAL_API=1 pnpm test:e2e --workers=2
pnpm --filter @trackmaru/dashboard test:browser --workers=2
```

Linux에서는 CI와 같이 Playwright 설치 명령에 `--with-deps`를 추가해 브라우저의 시스템 의존성을 설치하세요. 테스트를 마친 뒤 `pnpm db:down`으로 개발용 데이터베이스를 중지할 수 있습니다.
