// Collect body helpers (ingest-api §요청, processing steps 2–3). The stream is read only up to the limit.
const TYPE = /^\s*(text\/plain|application\/json)\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

export function acceptedCollectType(header: string | undefined | null): boolean {
  return !!header && TYPE.test(header);
}

export type Bounded = { ok: true; text: string } | { ok: false; reason: 'too_large' | 'malformed' };

export async function readBounded(req: Request, max: number): Promise<Bounded> {
  const len = Number(req.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) return { ok: false, reason: 'too_large' };
  if (!req.body) return { ok: true, text: '' };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return { ok: false, reason: 'too_large' };
    }
    chunks.push(value);
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}
