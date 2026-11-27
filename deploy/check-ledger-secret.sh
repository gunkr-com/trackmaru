#!/bin/sh
set -eu

case "${1:-}" in
  '')
    docker compose run --rm --no-deps --entrypoint node app -e '
      const { readFileSync } = require("node:fs");
      try {
        const value = readFileSync(process.env.TM_LEDGER_SECRET_FILE, "utf8").replace(/\r?\n$/, "");
        if (Buffer.byteLength(value) < 32) throw new Error();
        console.log("The app user can read the ledger secret.");
      } catch {
        console.error("The app user cannot read a ledger secret of at least 32 bytes.");
        process.exitCode = 1;
      }
    '
    ;;
  --mapped-uid)
    if [ "$(uname -s)" != Linux ]; then
      echo 'Use --mapped-uid with a local Docker daemon on Linux.' >&2
      exit 2
    fi
    probe_dir="$(mktemp -d)"
    trap 'rm -f "$probe_dir/mapped/owner"; rmdir "$probe_dir/mapped" "$probe_dir"' EXIT
    mkdir "$probe_dir/mapped"
    # Only the empty probe subdirectory is mounted. Its host parent stays private.
    chmod 733 "$probe_dir/mapped"
    docker compose run --rm --no-deps --entrypoint node -v "$probe_dir/mapped:/probe" app -e '
      require("node:fs").writeFileSync("/probe/owner", "", { flag: "wx", mode: 0o600 });
    ' >&2
    stat -c '%u' "$probe_dir/mapped/owner"
    ;;
  *)
    echo 'usage: sh check-ledger-secret.sh [--mapped-uid]' >&2
    exit 2
    ;;
esac
