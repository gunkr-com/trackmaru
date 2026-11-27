# Trackmaru operator guide

[English](#english) · [한국어](#한국어)

## English

Follow the [local quickstart](../README.md#run-locally). For external access, put an HTTPS reverse proxy in front of the loopback app port. Use your analytics hostname in the [Caddy example](../deploy/proxy/Caddyfile.example). Set `TM_PUBLIC_ORIGIN` to the full HTTPS origin without a path and keep `TM_COOKIE_SECURE=true`. Set `TM_TRUST_PROXY` only to the addresses or CIDRs of proxies you control. Configure the proxy to keep visitor IP addresses out of logs.

- **Back up** the database and deletion ledger using the [backup commands](#backup-commands) from `deploy/`. The commands stop the app before copying the ledger. Choose a private backup directory outside the checkout and store the original ledger secret separately. Resume the source app with `docker compose up -d --wait app` if you are finished with maintenance.
- **Restore** using the [restore commands](#restore-commands) from `deploy/`. Use the saved configuration and original ledger secret, an unused Compose project name, and an absolute path to the backup directory. The container user (UID 1000) needs read access to the restore files. Start the app only after restoring both the database and the latest ledger, so it can replay deletions recorded after the database backup. Keep the original volumes and stop the original stack before reusing its app port.
- **Upgrade** after backing up. Build the SDK and image from the new checkout following the [quickstart build steps](../README.md#run-locally). Keep the existing Compose project, settings, volumes and secret, then run the [upgrade command](#upgrade-command) from `deploy/`. The app applies forward migrations at startup. Use the restore procedure with a compatible image to recover from a failed upgrade.

The live database retains events for 395 days by default. Changes take effect at the next retention run or startup. Give backups a separate expiry policy because database retention does not remove backup copies.

The dashboard's **Install** screen provides the site snippet, consent callbacks and a collection check. See the [SDK contract](../contracts/sdk-api.md) for markup and CSP options. For an ESM integration, [build the SDK from source](../README.md#run-locally) and import `packages/sdk/dist/index.js` in your bundle. The npm package is pending publication. `/healthz` checks process liveness. `/readyz` checks the database, migrations, ledger replay and the first retention run.

## 한국어

[로컬 실행 안내](../README.md#로컬에서-실행)에 따라 앱을 시작하세요. 외부 접근이 필요하면 루프백 앱 포트 앞에 HTTPS 리버스 프록시를 두세요. [Caddy 설정 예시](../deploy/proxy/Caddyfile.example)에 분석용 호스트 이름을 적용하세요. `TM_PUBLIC_ORIGIN`에는 경로를 제외한 전체 HTTPS origin을 입력하고 `TM_COOKIE_SECURE=true`를 유지하세요. `TM_TRUST_PROXY`에는 직접 관리하는 프록시 주소 또는 CIDR만 입력하세요. 프록시 로그에 방문자 IP 주소가 남지 않도록 설정하세요.

- **백업**하려면 `deploy/`에서 [백업 명령](#backup-commands)을 실행하세요. 명령은 앱을 중지한 뒤 원장을 복사합니다. 체크아웃 밖의 접근 제한된 백업 디렉터리를 지정하고 기존 원장 비밀 키는 별도로 보관하세요. 작업을 마치면 `docker compose up -d --wait app`으로 원래 앱을 다시 시작할 수 있습니다.
- **복구**하려면 `deploy/`에서 [복구 명령](#restore-commands)을 실행하세요. 보관한 설정과 원래 원장 비밀 키, 사용한 적 없는 Compose 프로젝트 이름, 백업 디렉터리의 절대 경로가 필요합니다. 컨테이너 사용자(UID 1000)가 복구 파일을 읽을 수 있어야 합니다. DB와 최신 원장을 복구한 뒤 앱을 시작하면 DB 백업 이후의 삭제를 재생합니다. 기존 볼륨은 보존하고 같은 앱 포트를 재사용하기 전에 기존 스택을 중지하세요.
- **업그레이드**하기 전에 백업하세요. 새 체크아웃에서 [로컬 실행 안내](../README.md#로컬에서-실행)에 따라 SDK와 이미지를 빌드하세요. 기존 Compose 프로젝트, 설정, 볼륨과 비밀 키를 유지한 채 `deploy/`에서 [업그레이드 명령](#upgrade-command)을 실행하세요. 앱은 기동 중 전진 마이그레이션을 적용합니다. 업그레이드 실패 시 호환되는 이미지와 복구 절차로 복원하세요.

운영 DB의 기본 이벤트 보존 기간은 395일입니다. 기간 변경은 다음 보존 작업 또는 앱 기동 때 적용됩니다. DB 보존 작업은 백업 사본을 지우지 않으므로 백업 만료 기간은 별도로 정하세요.

대시보드의 **설치** 화면에서 스니펫, 동의 콜백, 수집 확인 기능을 제공합니다. 마크업과 CSP 옵션은 [SDK 계약](../contracts/sdk-api.md)을 참고하세요. ESM 연동은 [소스에서 SDK를 빌드](../README.md#로컬에서-실행)하고 번들에 `packages/sdk/dist/index.js`를 가져오세요. npm 패키지는 아직 공개되지 않았습니다. `/healthz`는 프로세스의 생존을, `/readyz`는 데이터베이스, 마이그레이션, 원장 재생과 최초 보존 작업의 완료를 확인합니다.

## Linux ledger secret permissions

On native Linux, Compose binds the secret file from the host. The app runs as UID 1000 inside the container. The host UID can differ with rootless Docker or a user namespace. Keep the file private and grant read access only to the app's mapped UID. From `deploy/` on the daemon's host, run this with the `setfacl` utility installed. Use your configured secret path if you changed the default.

네이티브 Linux에서 Compose는 호스트의 비밀 파일을 컨테이너에 연결합니다. 컨테이너 안에서 앱은 UID 1000으로 실행됩니다. Rootless Docker나 사용자 네임스페이스를 쓰면 호스트 UID가 달라질 수 있습니다. 파일은 비공개로 유지하고 앱의 매핑된 UID에만 읽기 권한을 추가하세요. Docker 데몬이 실행 중인 호스트의 `deploy/`에서 `setfacl`을 설치한 뒤 실행하세요. 기본 경로를 바꿨다면 해당 비밀 파일 경로를 사용하세요.

```sh
(
  set -e
  app_host_uid="$(sh check-ledger-secret.sh --mapped-uid)"
  setfacl -m "u:$app_host_uid:r--" secrets/tm_ledger_secret
  sh check-ledger-secret.sh
)
```

If the filesystem lacks ACL support, keep a separate protected copy and have an administrator assign file ownership to the mapped UID with mode `0600`. Run the readability check again afterward.

파일 시스템이 ACL을 지원하지 않으면 보호된 별도 사본을 보관하고, 관리자가 파일 소유자를 매핑된 UID로 바꾼 뒤 권한을 `0600`으로 설정해야 합니다. 그 뒤 읽기 검사를 다시 실행하세요.

## Backup commands

```sh
(
  set -e
  backup_root=/path/to/private/backups
  backup_dir="$(mktemp -d "$backup_root/trackmaru-backup.XXXXXX")"
  backup_name="trackmaru-$(date -u +%Y%m%dT%H%M%SZ).dump"
  mkdir "$backup_dir/ledger"
  docker compose exec app node src/cli.ts backup "/var/lib/trackmaru/backup/$backup_name"
  docker compose stop app
  app_id="$(docker compose ps -aq app)"
  docker cp "$app_id:/var/lib/trackmaru/backup/$backup_name" "$backup_dir/trackmaru.dump"
  docker cp "$app_id:/var/lib/trackmaru/ledger/." "$backup_dir/ledger/"
  printf 'Backup: %s\n' "$backup_dir"
)
```

## Restore commands

```sh
(
  set -e
  restore_dir=/path/to/trackmaru-backup
  export TM_COMPOSE_PROJECT=trackmaru-restore
  docker compose up -d db db-init
  docker compose wait db-init
  docker compose run --rm --no-deps -v "$restore_dir:/restore:ro" app src/cli.ts restore /restore/trackmaru.dump
  docker compose run --rm --no-deps -v "$restore_dir:/restore:ro" app src/cli.ts ledger restore /restore/ledger/deletions.jsonl
  docker compose run --rm --no-deps app src/cli.ts ledger verify
  docker compose up -d --wait app
)
```

## Upgrade command

```sh
docker compose up -d --wait app
```
