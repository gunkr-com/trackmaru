// Random UUID v4 from crypto.getRandomValues (crypto.randomUUID needs a secure context; sites may be plain http).

export function uuidv4(c: Crypto = globalThis.crypto): string {
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  let h = '';
  for (let i = 0; i < 16; i++) {
    h += b[i]!.toString(16).padStart(2, '0');
    if (i === 3 || i === 5 || i === 7 || i === 9) h += '-';
  }
  return h;
}
