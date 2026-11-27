// O1-A (architect sdk-size-o1-analysis.md §2): serialize an evaluated module namespace (constants.ts,
// stub-constants.ts) to `export const NAME = <literal>;` text for the bundle. Values come from evaluating the real
// modules against the contract JSON at build time, so the TS modules stay the only definition (nothing is copied by
// hand). Supported: finite numbers (not -0), strings, booleans, null, flag-less RegExp (as a literal), dense plain
// arrays (own data elements "0".."n-1" + length only), plain Object.prototype objects with enumerable string-keyed
// data properties (key order kept); exports = module namespace bindings or data properties. Anything else (accessors, symbols, extra array
// properties, null or other prototypes, …) throws, naming the export path, so a
// missing contract value or an unexpected type fails the build instead of shipping. Output is safe inside an inline
// <script> (no `</script`, `<!--`, raw U+2028/U+2029).

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const IDENT = /^[A-Za-z_$][\w$]*$/;
const INDEX = /^(0|[1-9]\d*)$/;

/** Make literal text safe inside an inline <script>: `<` is written as \x3c within strings and regexps. */
function htmlSafe(text: string): string {
  return text.split('<').join('\\x3c').split(LS).join('\\u2028').split(PS).join('\\u2029');
}

function lit(v: unknown, at: string, seen: Set<object>): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return String(v);
    case 'number':
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new Error(`serialize: unsupported number ${String(v)} at ${at}`);
      return String(v);
    case 'string':
      return htmlSafe(JSON.stringify(v));
    case 'object':
      break;
    default:
      throw new Error(`serialize: unsupported ${typeof v} at ${at}`);
  }
  const o = v as object;
  if (seen.has(o)) throw new Error(`serialize: cycle at ${at}`);
  if (o instanceof RegExp) {
    if (Object.getPrototypeOf(o) !== RegExp.prototype) throw new Error(`serialize: RegExp subclass at ${at}`);
    if (o.flags !== '') throw new Error(`serialize: RegExp flags "${o.flags}" at ${at}`);
    if (o.lastIndex !== 0) throw new Error(`serialize: RegExp lastIndex state at ${at}`);
    if (o.source === '(?:)') throw new Error(`serialize: empty RegExp (missing pattern?) at ${at}`);
    // RegExp#source escapes "/" and line terminators, so /source/ parses back to the same pattern and cannot
    // contain "</script". Its text is kept exactly (source must round-trip); "<!--" would need rewriting → fail.
    if (o.source.includes('<!--')) throw new Error(`serialize: "<!--" in RegExp at ${at}`);
    return `/${o.source}/`;
  }
  seen.add(o);
  try {
    if (Object.getOwnPropertySymbols(o).length) throw new Error(`serialize: symbol key at ${at}`);
    if (Array.isArray(o)) {
      if (Object.getPrototypeOf(o) !== Array.prototype) throw new Error(`serialize: Array subclass at ${at}`);
      // Only own data properties "0".."n-1" (enumerable) plus length; values read from the descriptors (no getter runs).
      const ds = Object.getOwnPropertyDescriptors(o) as Record<string, PropertyDescriptor>;
      const names = Object.keys(ds);
      if (names.length !== o.length + 1) throw new Error(`serialize: sparse array or extra property at ${at}`);
      const out: string[] = [];
      for (let i = 0; i < o.length; i++) {
        const d = ds[String(i)];
        if (!d) throw new Error(`serialize: sparse array at ${at}[${i}]`);
        if (!('value' in d) || !d.enumerable) throw new Error(`serialize: accessor or hidden element at ${at}[${i}]`);
        out.push(lit(d.value, `${at}[${i}]`, seen));
      }
      return `[${out.join(',')}]`;
    }
    if (Object.getPrototypeOf(o) !== Object.prototype) throw new Error(`serialize: not a plain object at ${at}`);
    const out: string[] = [];
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) {
      if (k === '__proto__') throw new Error(`serialize: __proto__ key at ${at}`);
      if (INDEX.test(k)) throw new Error(`serialize: integer-like key "${k}" at ${at} (key order would change)`);
      if (!('value' in d) || !d.enumerable) throw new Error(`serialize: accessor or hidden property "${k}" at ${at}`);
      out.push(`${IDENT.test(k) ? k : htmlSafe(JSON.stringify(k))}:${lit(d.value, `${at}.${k}`, seen)}`);
    }
    return `{${out.join(',')}}`;
  } finally {
    seen.delete(o);
  }
}

export function serializeModule(mod: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const name of Object.keys(mod).sort()) {
    if (!IDENT.test(name)) throw new Error(`serialize: export name "${name}" is not an identifier`);
    // A module namespace (the real input) exposes bindings; test runners emulate them with getters, so a namespace's
    // binding is read as such. Any other object must hold data-property exports (an accessor export is rejected).
    const d = Object.getOwnPropertyDescriptor(mod, name);
    const isNamespace = (mod as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag] === 'Module';
    if (!d || (!('value' in d) && !isNamespace)) throw new Error(`serialize: export ${name} is an accessor`);
    lines.push(`export const ${name} = ${lit('value' in d ? d.value : mod[name], name, new Set())};`);
  }
  return `${lines.join('\n')}\n`;
}
