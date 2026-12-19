export async function sha256HexString(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function randomBase64UrlToken(): string {
  const random = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...random)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function readLimitedUploadBytes(
  request: Request,
  maxBytes: number,
  onTooLarge: () => never,
  onEmpty: () => never,
): Promise<Uint8Array> {
  if (!request.body) onEmpty();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        void reader.cancel();
        onTooLarge();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) onEmpty();
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type ParsedByteRange =
  | { kind: 'full' }
  | { kind: 'range'; start: number; end: number }
  | { kind: 'unsatisfiable' };

/**
 * Parses a single HTTP `Range: bytes=...` header against a known byte length.
 */
export function parseByteRangeHeader(rangeHeader: string | null, total: number): ParsedByteRange {
  if (rangeHeader === null) return { kind: 'full' };
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { kind: 'full' };
  }
  const match = /^bytes=([0-9]*)-([0-9]*)$/i.exec(trimmed);
  if (!match) return { kind: 'unsatisfiable' };
  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') return { kind: 'unsatisfiable' };
  if (total <= 0) return { kind: 'unsatisfiable' };

  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || suffix > total) {
      return { kind: 'unsatisfiable' };
    }
    return { kind: 'range', start: total - suffix, end: total - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? total - 1 : Number(rawEnd);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || (rawEnd !== '' && end < start)) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'range', start, end: Math.min(end, total - 1) };
}
