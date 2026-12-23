// Reads a photo's width and height from the first bytes of the file, without downloading all of it.

/** Width and height from the start of a JPEG, PNG, GIF or WebP file, or null if not found yet. */
export function sizeOf(b) {
  if (b.length < 30) return null;
  if (b[0] === 0x89 && b[1] === 0x50) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0x47 && b[1] === 0x49) return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L') {
      const n = b.readUInt32LE(21);
      return [1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff)];
    }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

/** [width, height] of the photo at `url`, reading at most 512 KB; null if it won't load or isn't an image. */
export async function photoSize(url, timeoutMs = 6000) {
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok || !/image/.test(res.headers.get('content-type') || '')) {
      res.body?.cancel().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    let buf = Buffer.alloc(0);
    while (buf.length < 512_000) {
      const { done, value } = await reader.read();
      if (done) break;
      buf = Buffer.concat([buf, value]);
      const size = sizeOf(buf);
      if (size) {
        reader.cancel().catch(() => {});
        return size;
      }
    }
    reader.cancel().catch(() => {});
    return sizeOf(buf);
  } catch {
    return null;
  }
}
