#!/usr/bin/env node
// M1-08 / FX-11: product and public-artifact files may contain domain literals only for RFC 2606 / RFC 6761
// reserved names or for hosts listed with a reason in scripts/allowed-literals.txt (standard namespaces).
//
// What counts as a domain literal:
//   - any host after a URL scheme (all files, all contexts), e-mail domains (incl. %40-encoded), `www.*`;
//   - a bare host name ending in a public TLD (scripts/public-tlds.txt, IANA root zone) inside *string
//     context*: string/template literals and comments of JS/TS files, and the whole text of JSON, HTML, SVG,
//     CSS, Markdown, YAML, SQL and text files.
// Not counted: JS/TS code outside strings (property access such as `this.app`), module specifiers
// (`import … from 'socket.io'`, `require('x.y')`), `${…}` expressions, regex literals, file names that end in a
// file extension (`README.md`, `tm.js`), dotted identifiers whose last label is not a TLD (`meta.coverage`).
// Known limits: JSX text outside quotes is code context;
// a dotted identifier string whose last label is a word TLD (`'ev.click'`) is reported and must be renamed or
// justified in the allowlist.
//
// Usage: node scripts/check-literals.mjs [--root DIR] [--allow FILE] [paths...]
// Exit: 0 clean, 1 violations, 2 bad allowlist / usage.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let root = resolve(here, '..');
let allowFile = join(here, 'allowed-literals.txt');
const paths = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root') root = resolve(args[++i]);
  else if (args[i] === '--allow') allowFile = resolve(args[++i]);
  else paths.push(args[i]);
}

// Public artifact roots: product code, contracts, tests, examples, e2e. Other repository paths are out of scope.
const SCAN_ROOTS = ['packages', 'apps', 'contracts', 'e2e', 'examples'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'test-results', 'playwright-report', '.vite', '.turbo']);
const EXTENSIONS = /\.(?:[cm]?[jt]sx?|json|html?|css|svg|md|ya?ml|sql|txt)$/i;
const CODE = /\.[cm]?[jt]sx?$/i;

const RESERVED = [
  /^example\.(?:com|net|org)$/, /(?:^|\.)example$/, /\.example\.(?:com|net|org)$/,
  /(?:^|\.)test$/, /(?:^|\.)invalid$/, /^localhost$/, /\.localhost$/,
];

const TLDS = new Set(
  readFileSync(join(here, 'public-tlds.txt'), 'utf8').split('\n').map((s) => s.trim().toLowerCase()).filter((s) => s && !s.startsWith('#')),
);

// File extensions treated as file names, not hosts (md, sh, py are real TLDs but far more common as files;
// zip and mov are real TLDs and stay checked). URL hosts are always checked.
const FILE_EXT = /\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|rtf|od[tsp]|epub|mp[34]|png|jpe?g|gif|webp|svg|ico|[cm]?js|jsx|tsx?|json|html?|css|map|ya?ml|md|sh|py|sql|lock|t?gz|7z|rar|dmg|exe|pkg|apk)$/;

function loadAllow(file) {
  const hosts = new Set();
  const problems = [];
  if (!existsSync(file)) return { hosts, problems: [`allowlist not found: ${file}`] };
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const [host, ...rest] = s.split('#');
    const reason = rest.join('#').trim();
    if (!host.trim()) problems.push(`${file}:${i + 1}: empty host`);
    else if (reason.length < 10) problems.push(`${file}:${i + 1}: entry "${host.trim()}" needs a reason (# ...)`);
    else hosts.add(host.trim().toLowerCase());
  });
  return { hosts, problems };
}

const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@'"`<>]*@)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const WWW_RE = /(?<![a-z0-9.-])(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
// A leading '.' after a non-host char is allowed (`${sub}.customer.io`), but never a suffix of a longer host
// whose start was excluded (`//www.w3.org` must not yield `w3.org`).
const HOST_RE = /(?<![\w@/$\\-])(?<![\w-]\.)((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*)(?![\w-])/gi;

const isIp = (h) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h);
const decodePct = (s) => s.replace(/%40/gi, '@').replace(/%[0-9a-f]{2}/gi, ' ');

// ---- JS/TS: split into string / comment / module-specifier segments (code outside strings is skipped) ----
const DIVISION_BEFORE = /[\w$)\]"'`]/;
const KEYWORD_BEFORE_REGEX = /\b(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
const MODULE_BEFORE = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*$/;

function codeSegments(src) {
  const out = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  const prevCode = () => {
    let j = i - 1;
    while (j >= 0 && /\s/.test(src[j])) j--;
    return j;
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      const s = i;
      while (i < n && src[i] !== '\n') i++;
      out.push({ kind: 'comment', text: src.slice(s, i), line });
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const s = i;
      const l = line;
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2;
      out.push({ kind: 'comment', text: src.slice(s, i), line: l });
      continue;
    }
    if (c === '"' || c === "'") {
      const kind = MODULE_BEFORE.test(src.slice(Math.max(0, i - 30), i)) ? 'module' : 'string';
      const s = i + 1;
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') i++; i++; }
      out.push({ kind, text: src.slice(s, i), line });
      i++;
      continue;
    }
    if (c === '`') {
      const l = line;
      let buf = '';
      i++;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') { buf += '  '; i += 2; continue; }
        if (src[i] === '$' && src[i + 1] === '{') {
          let depth = 1;
          i += 2;
          buf += ' ';
          while (i < n && depth > 0) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') depth--;
            if (src[i] === '\n') { line++; buf += '\n'; }
            i++;
          }
          continue;
        }
        if (src[i] === '\n') line++;
        buf += src[i];
        i++;
      }
      i++;
      out.push({ kind: 'string', text: buf, line: l });
      continue;
    }
    if (c === '/') {
      const j = prevCode();
      const before = j >= 0 ? src[j] : '';
      const word = src.slice(Math.max(0, j - 11), j + 1);
      const isRegex = before !== '<' && (!DIVISION_BEFORE.test(before) || KEYWORD_BEFORE_REGEX.test(word));
      if (isRegex) {
        i++;
        let inClass = false;
        while (i < n && src[i] !== '\n') {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '[') inClass = true;
          else if (src[i] === ']') inClass = false;
          else if (src[i] === '/' && !inClass) break;
          i++;
        }
        i++;
        while (i < n && /[a-z]/i.test(src[i])) i++;
        continue;
      }
    }
    i++;
  }
  return out;
}

function hostsInSegment(seg, add) {
  if (seg.kind === 'module') return;
  const text = decodePct(seg.text);
  for (const m of text.matchAll(HOST_RE)) {
    const host = m[1].toLowerCase();
    const tld = host.slice(host.lastIndexOf('.') + 1);
    if (!TLDS.has(tld) || FILE_EXT.test(host)) continue;
    const line = seg.line + (text.slice(0, m.index).match(/\n/g)?.length ?? 0);
    add(line, host);
  }
}

function check(file, src) {
  const hits = new Map();
  const add = (line, host) => {
    host = host.replace(/\.$/, '');
    if (isIp(host)) return;
    hits.set(`${line}\u0000${host}`, { line, host });
  };
  src.split('\n').forEach((raw, i) => {
    const line = decodePct(raw);
    for (const re of [URL_RE, EMAIL_RE, WWW_RE]) {
      for (const m of line.matchAll(re)) {
        const host = m[1].toLowerCase();
        if (re !== URL_RE && FILE_EXT.test(host)) continue;
        add(i + 1, host);
      }
    }
  });
  const segs = CODE.test(file) ? codeSegments(src) : [{ kind: 'string', text: src, line: 1 }];
  for (const seg of segs) hostsInSegment(seg, add);
  return [...hits.values()];
}

function walk(dir, out) {
  if (!existsSync(dir)) return;
  const st = statSync(dir);
  if (st.isFile()) {
    if (EXTENSIONS.test(dir)) out.push(dir);
    return;
  }
  for (const e of readdirSync(dir)) {
    if (SKIP_DIRS.has(e)) continue;
    walk(join(dir, e), out);
  }
}

const { hosts: allowed, problems } = loadAllow(allowFile);
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(2);
}

const files = [];
for (const p of paths.length ? paths : SCAN_ROOTS) walk(resolve(root, p), files);

const violations = [];
for (const f of files.sort()) {
  for (const { line, host } of check(f, readFileSync(f, 'utf8')).sort((a, b) => a.line - b.line)) {
    if (RESERVED.some((r) => r.test(host)) || allowed.has(host)) continue;
    violations.push(`${relative(root, f).split(sep).join('/')}:${line}: ${host}`);
  }
}

if (violations.length) {
  console.log(`domain literals outside reserved names and scripts/allowed-literals.txt (${violations.length}):`);
  for (const v of violations) console.log(`  ${v}`);
  process.exit(1);
}
console.log(`check-literals: ${files.length} files clean`);
