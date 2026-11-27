// Shape check for the SDK build artifact @trackmaru/sdk/stub.json (agreed with the SDK worker).
// The dashboard never hand-writes stub code (contracts/sdk-api.md §1).
export type StubArtifact = { code: string; integrity: string; version: string; bytes: number };

const INTEGRITY = /^sha256-[A-Za-z0-9+/]{43}=$/;

export function parseStubArtifact(value: unknown): StubArtifact | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const { code, integrity, version, bytes } = v;
  if (typeof code !== 'string' || code.length === 0) return null;
  if (code !== code.trim()) return null; // the CSP hash covers the exact body between the tags
  if (/<\/script/i.test(code)) return null; // would terminate the inline element early
  if (typeof integrity !== 'string' || !INTEGRITY.test(integrity)) return null;
  if (typeof version !== 'string' || typeof bytes !== 'number') return null;
  return { code, integrity, version, bytes };
}
