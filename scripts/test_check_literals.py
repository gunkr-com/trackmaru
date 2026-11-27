"""
M1-08 / FX-11: domain-literal check tests (scripts/check-literals.mjs).
Each test builds a throwaway tree under tmp_path and runs the checker on it.
"""

import subprocess
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
CHECKER = SCRIPTS / "check-literals.mjs"
ALLOW = SCRIPTS / "allowed-literals.txt"


def run(root: Path, allow: Path | None = ALLOW, *paths: str) -> subprocess.CompletedProcess:
    cmd = ["node", str(CHECKER), "--root", str(root)]
    if allow is not None:
        cmd += ["--allow", str(allow)]
    cmd += list(paths)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=60)


def tree(tmp_path: Path, files: dict[str, str]) -> Path:
    for rel, text in files.items():
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    return tmp_path


# --- violations fail ---------------------------------------------------------

def test_url_with_real_domain_fails(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "const u = 'https://shop.acme-pilot.ca/checkout';\n"})
    r = run(root)
    assert r.returncode == 1
    assert "apps/api/src/a.ts:1" in r.stdout and "shop.acme-pilot.ca" in r.stdout


def test_bare_domain_in_string_fails(tmp_path):
    root = tree(tmp_path, {"packages/sdk/src/a.ts": 'export const HOST = "tracker.somecompany.com";\n'})
    assert run(root).returncode == 1


def test_email_domain_fails(tmp_path):
    root = tree(tmp_path, {"apps/dashboard/src/a.tsx": "const c = <a href='mailto:owner@realbiz.co.kr'>x</a>;\n"})
    r = run(root)
    assert r.returncode == 1 and "realbiz.co.kr" in r.stdout


def test_www_prefixed_host_fails(tmp_path):
    root = tree(tmp_path, {"e2e/tests/a.spec.ts": "await page.goto('www.pilot-site.io');\n"})
    assert run(root).returncode == 1


def test_json_and_html_and_md_are_scanned(tmp_path):
    root = tree(tmp_path, {
        "contracts/x.json": '{"origin": "https://real-origin.net"}\n',
        "apps/dashboard/index.html": '<link href="https://cdn.someone.org/x.css">\n',
        "packages/sdk/README.md": "See https://docs.vendor.dev/setup\n",
    })
    r = run(root)
    assert r.returncode == 1
    for host in ("real-origin.net", "cdn.someone.org", "docs.vendor.dev"):
        assert host in r.stdout


def test_uppercase_host_is_normalized(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "const u = 'HTTPS://Pilot.EXAMPLE-SHOP.COM/';\n"})
    assert run(root).returncode == 1


def test_allowlist_is_exact_host_not_suffix(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "const u = 'https://evil.www.w3.org.attacker.com/';\n"})
    assert run(root).returncode == 1


# --- allowed literals pass ---------------------------------------------------

def test_reserved_domains_pass(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "\n".join([
        "const a = 'https://example.com/x';",
        "const b = 'http://site-one.example';",
        "const c = 'owner@example.org';",
        "const d = 'http://syn-a.localhost:5101';",
        "const e = 'http://localhost:3000';",
        "const f = 'https://a.b.test/path';",
        "const g = 'https://nothing.invalid';",
        "const h = 'http://example.net';",
    ]) + "\n"})
    r = run(root)
    assert r.returncode == 0, r.stdout


def test_svg_xmlns_and_json_schema_pass_via_allowlist(tmp_path):
    root = tree(tmp_path, {
        "apps/dashboard/src/Chart.tsx": '<svg xmlns="http://www.w3.org/2000/svg" />\n',
        "contracts/a.schema.json": '{"$schema": "https://json-schema.org/draft/2020-12/schema"}\n',
    })
    r = run(root)
    assert r.returncode == 0, r.stdout


def test_same_files_fail_without_allowlist(tmp_path):
    root = tree(tmp_path, {"apps/dashboard/src/Chart.tsx": '<svg xmlns="http://www.w3.org/2000/svg" />\n'})
    empty = tmp_path / "empty-allow.txt"
    empty.write_text("# no entries\n")
    assert run(root, empty).returncode == 1


def test_code_identifiers_and_file_names_are_not_domains(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "\n".join([
        "import { createApp } from './app.ts';",
        "const app = createApp(); app.get('/x', (c) => c.json({}));",
        "window.location.href; document.body.append(node.textContent ?? '');",
        "import pkg from '../package.json';",
        "const re = /^[a-z0-9_.:-]{1,64}$/;",
        "const ip = '203.0.113.7';",
        "import x from '@trackmaru/contracts/constants';",
    ]) + "\n"})
    r = run(root)
    assert r.returncode == 0, r.stdout


def test_ignored_directories_are_skipped(tmp_path):
    root = tree(tmp_path, {
        "apps/api/node_modules/x/index.js": "'https://registry.npmjs.org'\n",
        "apps/dashboard/dist/assets/a.js": "'https://react.dev'\n",
        "e2e/test-results/r.json": "'https://playwright.dev'\n",
        "apps/api/src/ok.ts": "export const ok = 1;\n",
    })
    assert run(root).returncode == 0


def test_files_outside_scanned_roots_are_ignored(tmp_path):
    root = tree(tmp_path, {"notes/private.md": "https://anything.com\n", "docs/x.md": "https://vendor.com\n"})
    assert run(root).returncode == 0


# --- allowlist format --------------------------------------------------------

def test_allowlist_entry_without_reason_is_an_error(tmp_path):
    root = tree(tmp_path, {"apps/api/src/ok.ts": "export const ok = 1;\n"})
    bad = tmp_path / "allow.txt"
    bad.write_text("www.w3.org\n")
    r = run(root, bad)
    assert r.returncode == 2
    assert "reason" in (r.stdout + r.stderr)


def test_repo_allowlist_entries_all_have_reasons():
    for line in ALLOW.read_text().splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        host, _, reason = s.partition("#")
        assert host.strip() and len(reason.strip()) >= 10, line


def test_explicit_paths_limit_the_scan(tmp_path):
    root = tree(tmp_path, {"apps/api/src/bad.ts": "'https://bad-domain.com'\n", "apps/api/src/ok.ts": "'https://example.com'\n"})
    assert run(root, ALLOW, "apps/api/src/ok.ts").returncode == 0
    assert run(root, ALLOW, "apps/api/src/bad.ts").returncode == 1


def test_percent_encoded_email_is_decoded_before_matching(tmp_path):
    ok = tree(tmp_path / "ok", {"contracts/f.json": '{"path": "/u/jane.doe%40example.com/orders"}\n'})
    assert run(ok).returncode == 0
    bad = tree(tmp_path / "bad", {"contracts/f.json": '{"path": "/u/jane.doe%40realbiz.com/orders"}\n'})
    r = run(bad)
    assert r.returncode == 1 and "realbiz.com" in r.stdout


def test_file_names_with_at_sign_are_not_email_domains(tmp_path):
    ok = tree(tmp_path / "ok", {"contracts/c.json": '{"href": "https://a.example/d/jane%40x.example.pdf"}\n'})
    assert run(ok).returncode == 0, run(ok).stdout
    # real TLDs that look like extensions are still checked, and URL hosts are always checked
    bad = tree(tmp_path / "bad", {"apps/api/src/a.ts": "'contact@brand.zip'; 'https://files.brand.pdf.com/x';\n"})
    r = run(bad)
    assert r.returncode == 1 and "brand.zip" in r.stdout and "files.brand.pdf.com" in r.stdout


# --- LIT-01 (parent review): bare hosts on any public TLD inside string context ---------------

import pytest


@pytest.mark.parametrize("host", ["customer.io", "collector.vendor.dev", "brand.app", "lab.ai", "files.cloud", "shop.click"])
def test_bare_host_on_any_public_tld_in_code_string_fails(tmp_path, host):
    root = tree(tmp_path, {"apps/api/src/a.ts": f'export const host = "{host}";\n'})
    r = run(root)
    assert r.returncode == 1 and host in r.stdout, r.stdout


def test_parent_repro_lit01(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": 'export const host="customer.io"; const second="collector.vendor.dev";\n'})
    r = run(root)
    assert r.returncode == 1 and "customer.io" in r.stdout and "collector.vendor.dev" in r.stdout


def test_bare_host_in_template_literal_and_comment_fails(tmp_path):
    root = tree(tmp_path, {"packages/sdk/src/a.ts": "const u = `${sub}.customer.io`;\n// default goes to collector.vendor.dev\n"})
    r = run(root)
    assert r.returncode == 1 and "a.ts:1" in r.stdout and "a.ts:2" in r.stdout, r.stdout


def test_bare_host_in_json_value_and_html_attribute_fails(tmp_path):
    root = tree(tmp_path, {
        "apps/dashboard/public/cfg.json": '{"click_host": "customer.io"}\n',
        "apps/dashboard/index.html": '<div data-host="collector.vendor.dev"></div>\n',
    })
    r = run(root)
    assert r.returncode == 1 and "customer.io" in r.stdout and "collector.vendor.dev" in r.stdout


def test_regex_literal_with_quotes_does_not_hide_later_strings(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "const re = /['\"]/g; const h = 'customer.io';\n"})
    r = run(root)
    assert r.returncode == 1 and "customer.io" in r.stdout


def test_property_access_and_module_specifiers_are_not_hosts(tmp_path):
    root = tree(tmp_path, {"apps/api/src/a.ts": "\n".join([
        "import io from 'socket.io';",
        "const lib = require('socket.io');",
        "const dyn = await import('chart.js');",
        "export { x } from 'some.lib';",
        "this.app.get('/x'); deps.dev = true; cfg.cloud = 1; model.ai(); obj.io.emit(); e.data; ev.click();",
        "const a = x ? y.page : z.link;",
    ]) + "\n"})
    r = run(root)
    assert r.returncode == 0, r.stdout


def test_dotted_identifiers_and_file_names_in_strings_pass(tmp_path):
    root = tree(tmp_path, {
        "apps/api/src/a.ts": "const u = ['meta.coverage', 'privacy.sanitize', './app.ts', 'README.md', 'tm.js', 'session_basis.sessions'];\n",
        "contracts/x.json": '{"note": "see privacy.sanitize and meta.coverage in constants.json"}\n',
    })
    r = run(root)
    assert r.returncode == 0, r.stdout


def test_no_suffix_match_inside_an_allowed_or_url_host(tmp_path):
    root = tree(tmp_path, {"apps/dashboard/src/a.tsx": "const s = 'see http://www.w3.org/2000/svg and //cdn.vendor.example/x';\n"})
    r = run(root)
    assert r.returncode == 0, r.stdout
