// S5 Pure-TS Live Photo motion sanitizer (contract docs/development/s5/S5_L1_CONTRACT_FREEZE.md §3):
// - ISO BMFF structural parsing (32-bit size and size===1 64-bit largesize, bounds-checked).
// - ftyp brand whitelist, moov/mdat/mvhd/vide-trak structure, unknown sentinel duration
//   rejection, durationMs from the video track mdhd, stsd codec whitelist, dimension caps.
// - Privacy metadata stripping (udta / meta / keys / ilst / uuid XMP+GPS anywhere at top
//   level or under moov/trak) with bottom-up container size recomputation and stco/co64
//   chunk offset relocation by the exact signed shift of mdat.
// - Android Motion Photo single-file JPEG splitter (MotionPhoto_Data / MicroVideoOffset /
//   validated ftyp after JPEG EOI FFD9) and deterministic test fixture builders.
import { LIVE_PHOTO_POLICY } from '@lwcc/contracts/motion-v2';
import { MEDIA_MOTION_CODECS, MEDIA_MOTION_MIME_TYPES } from '@lwcc/contracts/media-v2';
import type { MediaMotionCodec, MediaMotionMimeType } from '@lwcc/contracts/media-v2';
import { motionFail } from '@lwcc/edge-core/errors';
import type { LivePhotoSanitizerPort, SanitizedLivePhotoMotionResult } from './ports.ts';

export type { SanitizedLivePhotoMotionResult } from './ports.ts';

const FTYP_BRANDS = LIVE_PHOTO_POLICY.allowedFtypBrands;
const MOTION_CODECS = MEDIA_MOTION_CODECS;
const QUICKTIME_BRAND = 'qt  ';
const MOTION_PHOTO_DATA_MARKER = [0x4d, 0x6f, 0x74, 0x69, 0x6f, 0x6e, 0x50, 0x68, 0x6f, 0x74, 0x6f, 0x5f, 0x44, 0x61, 0x74, 0x61]; // 'MotionPhoto_Data'
const JPEG_EOI = [0xff, 0xd9];

function unsupportedContainer(): never {
  return motionFail('UNSUPPORTED_MOTION_CONTAINER');
}

function durationExceeded(): never {
  return motionFail('MOTION_DURATION_EXCEEDED');
}

function dimensionsExceeded(): never {
  return motionFail('MOTION_DIMENSIONS_EXCEEDED');
}

function payloadTooLarge(): never {
  return motionFail('MOTION_PAYLOAD_TOO_LARGE');
}

function u16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function u32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

function writeU16BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 8) & 0xff;
  target[offset + 1] = value & 0xff;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function writeU64BE(target: Uint8Array, offset: number, value: number): void {
  writeU32BE(target, offset, Math.floor(value / 0x100000000));
  writeU32BE(target, offset + 4, value >>> 0);
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

function asciiBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
  return out;
}

function brandBytes(value: string): Uint8Array {
  return asciiBytes((value + '    ').slice(0, 4));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function writeU16Bytes(value: number): Uint8Array {
  const out = new Uint8Array(2);
  writeU16BE(out, 0, value);
  return out;
}

function writeU32Bytes(value: number): Uint8Array {
  const out = new Uint8Array(4);
  writeU32BE(out, 0, value);
  return out;
}

function byteIndexOf(bytes: Uint8Array, seq: Uint8Array | readonly number[], from = 0): number {
  outer: for (let i = Math.max(0, from); i + seq.length <= bytes.length; i++) {
    for (let j = 0; j < seq.length; j++) {
      if (bytes[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function byteLastIndexBefore(bytes: Uint8Array, seq: Uint8Array | readonly number[], before: number): number {
  outer: for (let i = Math.min(before - seq.length, bytes.length - seq.length); i >= 0; i--) {
    for (let j = 0; j < seq.length; j++) {
      if (bytes[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- ISO BMFF box parsing -------------------------------------------------------------------

interface IsoBox {
  type: string;
  start: number;
  headerSize: number;
  end: number;
}

interface BoxNode {
  box: IsoBox;
  children: BoxNode[];
}

// Reads an unsigned big-endian integer of `byteSize` bytes; pre-checks the 64-bit
// all-ones "unknown duration" sentinel before the unsafe-precision numeric read.
function readUintBE(bytes: Uint8Array, offset: number, byteSize: number): { value: number; sentinel: boolean } {
  let allOnes = true;
  for (let i = 0; i < byteSize; i++) {
    if (bytes[offset + i] !== 0xff) {
      allOnes = false;
      break;
    }
  }
  if (allOnes) return { value: 0, sentinel: true };
  let value = 0;
  for (let i = 0; i < byteSize; i++) {
    value = value * 256 + bytes[offset + i]!;
  }
  if (!Number.isSafeInteger(value)) return { value: 0, sentinel: true };
  return { value, sentinel: false };
}

function readIsoBoxes(bytes: Uint8Array, from: number, to: number): IsoBox[] {
  const boxes: IsoBox[] = [];
  let pos = from;
  while (pos < to) {
    if (pos + 8 > to) unsupportedContainer();
    const size32 = u32BE(bytes, pos);
    const type = readAscii(bytes, pos + 4, 4);
    let headerSize = 8;
    let end: number;
    if (size32 === 0) {
      end = to;
    } else if (size32 === 1) {
      if (pos + 16 > to) unsupportedContainer();
      headerSize = 16;
      const large = readUintBE(bytes, pos + 8, 8);
      if (large.sentinel || large.value < 16) unsupportedContainer();
      end = pos + large.value;
    } else {
      if (size32 < 8) unsupportedContainer();
      end = pos + size32;
    }
    if (end > to || end <= pos) unsupportedContainer();
    boxes.push({ type, start: pos, headerSize, end });
    pos = end;
  }
  return boxes;
}

const CONTAINER_BOX_TYPES = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'dinf', 'stbl']);
// Privacy-bearing metadata containers stripped anywhere at top level or under moov/trak
// (contract §3.2): QuickTime udta/meta with keys+ilst location/device lists, and uuid
// XMP/GPS boxes. keys/ilst outside udta are stripped too — they carry device metadata.
const PRIVACY_BOX_TYPES = new Set(['udta', 'meta', 'uuid', 'keys', 'ilst']);

function parseBoxTree(bytes: Uint8Array, from: number, to: number): BoxNode[] {
  return readIsoBoxes(bytes, from, to).map((box) => {
    const children = CONTAINER_BOX_TYPES.has(box.type)
      ? parseBoxTree(bytes, box.start + box.headerSize, box.end)
      : [];
    return { box, children };
  });
}

function childBox(node: BoxNode, type: string): BoxNode | null {
  return node.children.find((child) => child.box.type === type) ?? null;
}

function isVideoTrak(bytes: Uint8Array, trak: BoxNode): boolean {
  const mdia = childBox(trak, 'mdia');
  const hdlr = mdia ? childBox(mdia, 'hdlr') : null;
  if (!hdlr) return false;
  const hdlrPayload = hdlr.box.start + hdlr.box.headerSize;
  if (hdlrPayload + 12 > hdlr.box.end) return false;
  return readAscii(bytes, hdlrPayload + 8, 4) === 'vide';
}

function collectPrivacyRanges(bytes: Uint8Array, nodes: BoxNode[], out: IsoBox[]): void {
  for (const node of nodes) {
    if (PRIVACY_BOX_TYPES.has(node.box.type)) {
      out.push(node.box);
      continue;
    }
    if (node.box.type === 'trak' && !isVideoTrak(bytes, node)) {
      out.push(node.box);
      continue;
    }
    collectPrivacyRanges(bytes, node.children, out);
  }
}

// Emits the kept subtree bottom-up; parent container sizes are recomputed from the
// surviving children so the rebuilt moov stays self-consistent.
function rebuildSubtree(bytes: Uint8Array, node: BoxNode, removed: Set<IsoBox>, out: Uint8Array[]): number {
  const originalSize = node.box.end - node.box.start;
  if (removed.has(node.box)) return originalSize;
  if (node.children.length === 0) {
    out.push(bytes.subarray(node.box.start, node.box.end));
    return 0;
  }
  const children: Uint8Array[] = [];
  let removedWithin = 0;
  for (const child of node.children) {
    removedWithin += rebuildSubtree(bytes, child, removed, children);
  }
  const contentLength = (originalSize - node.box.headerSize) - removedWithin;
  if (contentLength < 0) unsupportedContainer();
  const targetHeaderSize = node.box.headerSize === 16 || 8 + contentLength > 0xffffffff ? 16 : 8;
  const header = new Uint8Array(targetHeaderSize);
  header.set(brandBytes(node.box.type), 4);
  if (targetHeaderSize === 16) {
    writeU32BE(header, 0, 1);
    writeU64BE(header, 8, 16 + contentLength);
  } else {
    writeU32BE(header, 0, 8 + contentLength);
  }
  out.push(header, ...children);
  return originalSize - (targetHeaderSize + contentLength);
}

interface ChunkOffsetBox {
  kind: 'stco' | 'co64';
  entriesStart: number;
  entryCount: number;
  entrySize: number;
}

function findChunkOffsetBoxes(fileBytes: Uint8Array): ChunkOffsetBox[] {
  const found: ChunkOffsetBox[] = [];
  const walk = (nodes: BoxNode[]): void => {
    for (const node of nodes) {
      if (node.box.type === 'stco' || node.box.type === 'co64') {
        const p = node.box.start + node.box.headerSize;
        if (p + 8 > node.box.end) unsupportedContainer();
        found.push({
          kind: node.box.type,
          entriesStart: p + 8,
          entryCount: u32BE(fileBytes, p + 4),
          entrySize: node.box.type === 'stco' ? 4 : 8,
        });
        continue;
      }
      walk(node.children);
    }
  };
  walk(parseBoxTree(fileBytes, 0, fileBytes.length));
  return found;
}

function relocateChunkOffsets(
  fileBytes: Uint8Array,
  mdatDelta: number,
  mdatDataStart: number,
  fileLength: number,
): void {
  if (mdatDelta === 0) return;
  for (const entry of findChunkOffsetBoxes(fileBytes)) {
    for (let i = 0; i < entry.entryCount; i++) {
      const at = entry.entriesStart + i * entry.entrySize;
      if (at + entry.entrySize > fileBytes.length) unsupportedContainer();
      const original = entry.kind === 'stco'
        ? u32BE(fileBytes, at)
        : readUintBE(fileBytes, at, 8).value;
      const relocated = original + mdatDelta;
      if (!Number.isSafeInteger(relocated) || relocated < mdatDataStart || relocated >= fileLength) {
        unsupportedContainer();
      }
      if (entry.kind === 'stco') {
        if (relocated > 0xffffffff) unsupportedContainer();
        writeU32BE(fileBytes, at, relocated);
      } else {
        writeU64BE(fileBytes, at, relocated);
      }
    }
  }
}

// ---- Structural validation ------------------------------------------------------------------

interface MotionTimescale {
  timescale: number;
  duration: number;
}

// mvhd / mdhd share the payload layout: version+flags(4), creation, modification,
// timescale, duration (v0: 4/4/4/4; v1: 8/8/4/8).
function readTimescaleDuration(bytes: Uint8Array, box: IsoBox): MotionTimescale {
  const p = box.start + box.headerSize;
  if (p + 4 > box.end) unsupportedContainer();
  const version = bytes[p]!;
  if (version === 1) {
    if (p + 32 > box.end) unsupportedContainer();
    const timescale = u32BE(bytes, p + 20);
    const duration = readUintBE(bytes, p + 24, 8);
    return { timescale, duration: duration.sentinel ? Number.MAX_SAFE_INTEGER + 1 : duration.value };
  }
  if (p + 20 > box.end) unsupportedContainer();
  const timescale = u32BE(bytes, p + 12);
  const durationRaw = readUintBE(bytes, p + 16, 4);
  return { timescale, duration: durationRaw.sentinel ? 0xffffffff : durationRaw.value };
}

function requireKnownDuration(value: MotionTimescale): void {
  if (value.timescale === 0) durationExceeded();
  if (value.duration === 0) durationExceeded();
  if (value.duration === 0xffffffff || value.duration > Number.MAX_SAFE_INTEGER) durationExceeded();
}

function parseFtyp(bytes: Uint8Array): MediaMotionMimeType {
  const topBoxes = readIsoBoxes(bytes, 0, bytes.length);
  const ftyp = topBoxes.find((box) => box.type === 'ftyp');
  if (!ftyp) unsupportedContainer();
  const payload = ftyp.start + ftyp.headerSize;
  if (payload + 8 > ftyp.end) unsupportedContainer();
  const brands: string[] = [readAscii(bytes, payload, 4)];
  for (let at = payload + 8; at + 4 <= ftyp.end; at += 4) {
    brands.push(readAscii(bytes, at, 4));
  }
  const intersects = brands.some((brand) => (FTYP_BRANDS as readonly string[]).includes(brand));
  if (!intersects) unsupportedContainer();
  return brands[0] === QUICKTIME_BRAND ? 'video/quicktime' : 'video/mp4';
}

interface VideoTrackInfo {
  durationMs: number;
  codec: MediaMotionCodec;
  width: number;
  height: number;
}

function parseVideoTrack(bytes: Uint8Array, trak: BoxNode): VideoTrackInfo {
  const mdia = childBox(trak, 'mdia');
  if (!mdia) unsupportedContainer();
  const mdhd = childBox(mdia, 'mdhd');
  const hdlr = childBox(mdia, 'hdlr');
  const minf = childBox(mdia, 'minf');
  const stbl = minf ? childBox(minf, 'stbl') : null;
  const stsd = stbl ? childBox(stbl, 'stsd') : null;
  if (!mdhd || !hdlr || !stsd) unsupportedContainer();

  const hdlrPayload = hdlr.box.start + hdlr.box.headerSize;
  if (hdlrPayload + 12 > hdlr.box.end) unsupportedContainer();
  if (readAscii(bytes, hdlrPayload + 8, 4) !== 'vide') unsupportedContainer();

  const mdhdValue = readTimescaleDuration(bytes, mdhd.box);
  requireKnownDuration(mdhdValue);

  const stsdPayload = stsd.box.start + stsd.box.headerSize;
  if (stsdPayload + 8 > stsd.box.end) unsupportedContainer();
  const entryCount = u32BE(bytes, stsdPayload + 4);
  if (entryCount < 1) unsupportedContainer();
  const entries = readIsoBoxes(bytes, stsdPayload + 8, stsd.box.end);
  if (entries.length === 0) unsupportedContainer();
  const sampleEntry = entries[0]!;
  if (!(MOTION_CODECS as readonly string[]).includes(sampleEntry.type)) unsupportedContainer();

  // VisualSampleEntry: 6 reserved + 2 data_reference_index + 16 pre_defined/reserved,
  // then width(2) height(2).
  const widthAt = sampleEntry.start + sampleEntry.headerSize + 8 + 16;
  if (widthAt + 4 > sampleEntry.end) unsupportedContainer();
  const width = u16BE(bytes, widthAt);
  const height = u16BE(bytes, widthAt + 2);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    dimensionsExceeded();
  }
  if (width > LIVE_PHOTO_POLICY.maxDimension || height > LIVE_PHOTO_POLICY.maxDimension) {
    dimensionsExceeded();
  }

  const durationMs = Math.round((mdhdValue.duration * 1000) / mdhdValue.timescale);
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0
    || durationMs > LIVE_PHOTO_POLICY.maxDurationMs + LIVE_PHOTO_POLICY.durationToleranceMs) {
    durationExceeded();
  }
  return {
    durationMs,
    codec: sampleEntry.type as MediaMotionCodec,
    width,
    height,
  };
}

// ---- Privacy strip + relocation -------------------------------------------------------------

function stripPrivacyMetadataAndRelocate(bytes: Uint8Array): Uint8Array {
  const topNodes = parseBoxTree(bytes, 0, bytes.length);
  const moovNode = topNodes.find((node) => node.box.type === 'moov');
  const mdatNode = topNodes.find((node) => node.box.type === 'mdat');
  if (!moovNode || !mdatNode) unsupportedContainer();
  const ranges: IsoBox[] = [];
  for (const node of topNodes) {
    if (PRIVACY_BOX_TYPES.has(node.box.type)) {
      ranges.push(node.box);
      continue;
    }
    if (node.box.type === 'moov') collectPrivacyRanges(bytes, node.children, ranges);
  }
  const removed = new Set(ranges);
  const parts: Uint8Array[] = [];
  let newOffset = 0;
  let newMdatStart = -1;
  for (const node of topNodes) {
    if (removed.has(node.box)) continue;
    if (node.box.type === 'moov') {
      const chunks: Uint8Array[] = [];
      rebuildSubtree(bytes, node, removed, chunks);
      const rebuilt = concatBytes(...chunks);
      parts.push(rebuilt);
      newOffset += rebuilt.byteLength;
      continue;
    }
    const slice = bytes.subarray(node.box.start, node.box.end);
    if (node.box.type === 'mdat') newMdatStart = newOffset;
    parts.push(slice);
    newOffset += slice.byteLength;
  }
  const out = concatBytes(...parts);
  const mdatDelta = newMdatStart - mdatNode.box.start;
  const mdatDataStart = newMdatStart + mdatNode.box.headerSize;
  relocateChunkOffsets(out, mdatDelta, mdatDataStart, out.byteLength);
  // Self-check: the rebuilt file must remain a walkable, size-consistent ISO BMFF chain.
  let walked = 0;
  for (const box of readIsoBoxes(out, 0, out.byteLength)) {
    if (box.start !== walked) unsupportedContainer();
    walked = box.end;
  }
  if (walked !== out.byteLength) unsupportedContainer();
  return out;
}

// ---- Android Motion Photo splitter ----------------------------------------------------------

function validMp4HeaderAt(bytes: Uint8Array, start: number): boolean {
  if (start < 0 || start + 12 > bytes.length) return false;
  if (u32BE(bytes, start) < 8) return false;
  if (readAscii(bytes, start + 4, 4) !== 'ftyp') return false;
  const major = readAscii(bytes, start + 8, 4);
  return (FTYP_BRANDS as readonly string[]).includes(major);
}

export interface AndroidMotionPhotoSplit {
  stillBytes: Uint8Array;
  stillMime: 'image/jpeg';
  motionBytes: Uint8Array;
  motionMime: 'video/mp4';
}

function extractXmpMotionOffset(bytes: Uint8Array): number | null {
  const xmpStart = byteIndexOf(bytes, asciiBytes('<x:xmpmeta'));
  const xmpEnd = xmpStart !== -1 ? byteIndexOf(bytes, asciiBytes('</x:xmpmeta>'), xmpStart) : -1;
  const searchEnd = xmpEnd !== -1
    ? Math.min(bytes.byteLength, xmpEnd + 12)
    : Math.min(bytes.byteLength, 512 * 1024);
  const searchStart = xmpStart !== -1 ? xmpStart : 0;
  const text = new TextDecoder('latin1').decode(bytes.subarray(searchStart, searchEnd));

  const attrMatch = /MicroVideoOffset\s*=\s*["']([0-9]{1,15})["']/.exec(text);
  if (attrMatch) return Number(attrMatch[1]);

  const elemMatch = /<[^>\s]*MicroVideoOffset[^>]*>\s*([0-9]{1,15})\s*</.exec(text);
  if (elemMatch) return Number(elemMatch[1]);

  const itemSemanticFirst = /<[^>]*Item:Semantic\s*=\s*["']MotionPhoto["'][^>]*Item:Length\s*=\s*["']([0-9]{1,15})["']/.exec(text);
  if (itemSemanticFirst) return Number(itemSemanticFirst[1]);

  const itemLengthFirst = /<[^>]*Item:Length\s*=\s*["']([0-9]{1,15})["'][^>]*Item:Semantic\s*=\s*["']MotionPhoto["']/.exec(text);
  if (itemLengthFirst) return Number(itemLengthFirst[1]);

  return null;
}

export function splitAndroidMotionPhotoJpeg(bytes: Uint8Array): AndroidMotionPhotoSplit {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) unsupportedContainer();
  let videoStart = -1;
  // 1. Samsung separator: the embedded MP4 starts right after the 'MotionPhoto_Data' marker.
  const marker = byteIndexOf(bytes, MOTION_PHOTO_DATA_MARKER);
  if (marker !== -1) {
    const candidate = marker + MOTION_PHOTO_DATA_MARKER.length;
    if (validMp4HeaderAt(bytes, candidate)) videoStart = candidate;
  }
  // 2. GCamera MicroVideo / MotionPhoto XMP: video starts fileLength - offset.
  if (videoStart === -1) {
    const offset = extractXmpMotionOffset(bytes);
    if (offset !== null && Number.isSafeInteger(offset) && offset > 0 && offset < bytes.byteLength) {
      const candidate = bytes.byteLength - offset;
      if (validMp4HeaderAt(bytes, candidate)) videoStart = candidate;
    }
  }
  // 3. Fallback: first JPEG EOI, then a whitelisted ftyp header in the appended trailer.
  if (videoStart === -1) {
    const eoi = byteIndexOf(bytes, JPEG_EOI);
    if (eoi !== -1) {
      for (let probe = eoi + 6; probe + 8 <= bytes.length; probe++) {
        if (bytes[probe] === 0x66 && bytes[probe + 1] === 0x74
          && bytes[probe + 2] === 0x79 && bytes[probe + 3] === 0x70
          && validMp4HeaderAt(bytes, probe - 4)) {
          videoStart = probe - 4;
          break;
        }
      }
    }
  }
  if (videoStart === -1) unsupportedContainer();
  const eoiEnd = byteLastIndexBefore(bytes, JPEG_EOI, videoStart);
  if (eoiEnd === -1) unsupportedContainer();
  return {
    stillBytes: bytes.subarray(0, eoiEnd + 2),
    stillMime: 'image/jpeg',
    motionBytes: bytes.subarray(videoStart),
    motionMime: 'video/mp4',
  };
}

// ---- Deterministic test fixture builders ----------------------------------------------------

export interface TestMp4FixtureOptions {
  durationMs?: number;
  width?: number;
  height?: number;
  brand?: string;
  codec?: string;
  timescale?: number;
  withGpsMetadata?: boolean;
  mdhdVersion?: 0 | 1;
  mdhdDurationOverride?: number;
  mvhdDurationOverride?: number;
  mvhdVersion?: 0 | 1;
  mdatLargesize?: boolean;
  useCo64?: boolean;
  omitMdat?: boolean;
  omitVideoTrak?: boolean;
  additionalTrackHandlers?: readonly ('soun' | 'meta' | 'mebx')[];
}

function fullBox(type: string, payload: Uint8Array, version = 0, flags = 0): Uint8Array {
  const out = new Uint8Array(12 + payload.byteLength);
  writeU32BE(out, 0, out.byteLength);
  out.set(brandBytes(type), 4);
  out[8] = version;
  out[9] = (flags >>> 16) & 0xff;
  out[10] = (flags >>> 8) & 0xff;
  out[11] = flags & 0xff;
  out.set(payload, 12);
  return out;
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  writeU32BE(out, 0, out.byteLength);
  out.set(brandBytes(type), 4);
  out.set(payload, 8);
  return out;
}

function container(type: string, children: Uint8Array[]): Uint8Array {
  return box(type, concatBytes(...children));
}

const MATRIX_BYTES = concatBytes(
  writeU32Bytes(0x00010000), writeU32Bytes(0), writeU32Bytes(0),
  writeU32Bytes(0), writeU32Bytes(0x00010000), writeU32Bytes(0),
  writeU32Bytes(0), writeU32Bytes(0), writeU32Bytes(0x40000000),
);

function mvhdBox(timescale: number, duration: number, version: 0 | 1): Uint8Array {
  const dateSize = version === 0 ? 4 : 8;
  const payload = new Uint8Array(dateSize * 2 + 4 + (version === 0 ? 4 : 8) + 4 + 2 + 2 + 8 + 36 + 24 + 4);
  let at = 0;
  at += dateSize * 2; // creation + modification
  writeU32BE(payload, at, timescale); at += 4;
  if (version === 0) {
    writeU32BE(payload, at, duration); at += 4;
  } else {
    writeU64BE(payload, at, duration); at += 8;
  }
  writeU32BE(payload, at, 0x00010000); at += 4; // rate
  payload[at] = 0x01; at += 2; // volume
  at += 2 + 8; // reserved
  payload.set(MATRIX_BYTES, at); at += 36;
  at += 24; // pre_defined
  writeU32BE(payload, at, 2); // next_track_id
  return fullBox('mvhd', payload, version);
}

function tkhdBox(trackId: number, duration: number, width: number, height: number): Uint8Array {
  const payload = new Uint8Array(4 + 4 + 4 + 4 + 4 + 8 + 2 + 2 + 2 + 2 + 36 + 4 + 4);
  let at = 0;
  at += 8; // creation + modification
  writeU32BE(payload, at, trackId); at += 4;
  at += 4; // reserved
  writeU32BE(payload, at, duration); at += 4;
  at += 8; // reserved
  at += 2 + 2; // layer + alternate_group
  payload[at] = 0x01; at += 2; // volume
  at += 2; // reserved
  payload.set(MATRIX_BYTES, at); at += 36;
  writeU32BE(payload, at, width * 0x10000); at += 4;
  writeU32BE(payload, at, height * 0x10000);
  return fullBox('tkhd', payload, 0, 3);
}

function mdhdBox(timescale: number, duration: number, version: 0 | 1): Uint8Array {
  const dateSize = version === 0 ? 4 : 8;
  const payload = new Uint8Array(dateSize * 2 + 4 + (version === 0 ? 4 : 8) + 2 + 2);
  let at = 0;
  at += dateSize * 2; // creation + modification
  writeU32BE(payload, at, timescale); at += 4;
  if (version === 0) {
    writeU32BE(payload, at, duration); at += 4;
  } else {
    writeU64BE(payload, at, duration); at += 8;
  }
  writeU16BE(payload, at, 0x55c4); at += 2; // language 'und'
  // trailing pre_defined(2) stays zero
  return fullBox('mdhd', payload, version);
}

function hdlrBox(handler: string): Uint8Array {
  return fullBox('hdlr', concatBytes(
    new Uint8Array(4), // pre_defined
    brandBytes(handler),
    new Uint8Array(12 + 1), // reserved + null-terminated name
  ));
}

function vmhdBox(): Uint8Array {
  return fullBox('vmhd', concatBytes(
    writeU16Bytes(0), // graphicsmode
    writeU16Bytes(0), writeU16Bytes(0), writeU16Bytes(0), // opcolor
  ), 0, 1);
}

function drefBox(): Uint8Array {
  return container('dinf', [fullBox('dref', concatBytes(
    writeU32Bytes(1),
    fullBox('url ', new Uint8Array(0), 0, 1),
  ))]);
}

function avcCBox(): Uint8Array {
  return box('avcC', concatBytes(
    new Uint8Array([0x01, 0x42, 0xc0, 0x1e, 0xff, 0xe1]),
    writeU16Bytes(2), new Uint8Array([0x67, 0x42]),
    new Uint8Array([0x01]),
    writeU16Bytes(2), new Uint8Array([0x68, 0x42]),
  ));
}

function visualSampleEntry(codec: string, width: number, height: number): Uint8Array {
  const fixed = new Uint8Array(78);
  let at = 0;
  at += 6; // reserved
  writeU16BE(fixed, at, 1); at += 2; // data_reference_index
  at += 2 + 2 + 12; // pre_defined + reserved + pre_defined
  writeU16BE(fixed, at, width); at += 2;
  writeU16BE(fixed, at, height); at += 2;
  writeU32BE(fixed, at, 0x00480000); at += 4; // horizontal resolution 72dpi
  writeU32BE(fixed, at, 0x00480000); at += 4; // vertical resolution
  at += 4; // reserved
  writeU16BE(fixed, at, 1); at += 2; // frame_count
  at += 32; // compressor name
  writeU16BE(fixed, at, 0x0018); at += 2; // depth
  writeU16BE(fixed, at, 0xffff); at += 2; // pre_defined -1
  return box(codec, concatBytes(fixed, avcCBox()));
}

function stsdBox(codec: string, width: number, height: number): Uint8Array {
  return fullBox('stsd', concatBytes(writeU32Bytes(1), visualSampleEntry(codec, width, height)));
}

function stcoBox(offsets: number[], useCo64: boolean): Uint8Array {
  const entrySize = useCo64 ? 8 : 4;
  const payload = new Uint8Array(4 + offsets.length * entrySize);
  writeU32BE(payload, 0, offsets.length);
  for (let i = 0; i < offsets.length; i++) {
    if (useCo64) writeU64BE(payload, 4 + i * 8, offsets[i]!);
    else writeU32BE(payload, 4 + i * 4, offsets[i]!);
  }
  return fullBox(useCo64 ? 'co64' : 'stco', payload);
}

function stszBox(sampleSize: number, sampleCount: number): Uint8Array {
  return fullBox('stsz', concatBytes(writeU32Bytes(sampleSize), writeU32Bytes(sampleCount)));
}

function sttsBox(): Uint8Array {
  return fullBox('stts', writeU32Bytes(0));
}

function stscBox(): Uint8Array {
  return fullBox('stsc', writeU32Bytes(0));
}

function buildGpsUdtaChildren(): Uint8Array[] {
  const locationValue = '+31.2304+121.4737/';
  const modelValue = 'TEST ONLY DEVICE MODEL';
  const keyNames = ['com.apple.quicktime.location.ISO6709', 'com.apple.quicktime.model'];
  const keyPayloads: Uint8Array[] = [writeU16Bytes(keyNames.length)];
  for (const name of keyNames) {
    const nameBytes = asciiBytes(name);
    const keyEntry = new Uint8Array(12 + nameBytes.byteLength);
    writeU32BE(keyEntry, 0, keyEntry.byteLength);
    keyEntry.set(brandBytes('mdta'), 4);
    keyEntry.set(nameBytes, 8);
    keyPayloads.push(keyEntry);
  }
  const keysBox = fullBox('keys', concatBytes(...keyPayloads));
  const dataBox = (value: string): Uint8Array => {
    const valueBytes = asciiBytes(value);
    const payload = new Uint8Array(8 + valueBytes.byteLength);
    payload[3] = 1; // well-known text indicator
    payload.set(valueBytes, 8);
    return fullBox('data', payload);
  };
  const ilstItem = (index: number, value: string): Uint8Array => {
    const payload = concatBytes(writeU32Bytes(index), dataBox(value));
    const out = new Uint8Array(8 + payload.byteLength);
    writeU32BE(out, 0, out.byteLength);
    writeU32BE(out, 4, index);
    out.set(payload, 8);
    return out;
  };
  const ilstBox = box('ilst', concatBytes(ilstItem(1, locationValue), ilstItem(2, modelValue)));
  const mdirHdlr = fullBox('hdlr', concatBytes(
    new Uint8Array(4),
    brandBytes('mdir'),
    brandBytes('appl'),
    new Uint8Array(9),
  ));
  const metaBox = fullBox('meta', concatBytes(mdirHdlr, keysBox, ilstBox));
  const xyzBox = box('\u00a9xyz', asciiBytes(locationValue));
  const xmpText = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" GCamera:MicroVideo="1"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  const xmpBytes = asciiBytes(xmpText);
  const uuidBox = new Uint8Array(24 + xmpBytes.byteLength);
  writeU32BE(uuidBox, 0, uuidBox.byteLength);
  uuidBox.set(asciiBytes('uuid'), 4);
  uuidBox.set(new Uint8Array([0xbe, 0x19, 0xae, 0xf1, 0x4b, 0x46, 0x5c, 0x86, 0x8c, 0x9e, 0x4a, 0x78, 0x07, 0x47, 0x4b, 0x5a]), 8);
  uuidBox.set(xmpBytes, 24);
  return [metaBox, xyzBox, uuidBox];
}

export function createValidTestMp4Buffer(options: TestMp4FixtureOptions = {}): Uint8Array {
  const durationMs = options.durationMs ?? 2000;
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const timescale = options.timescale ?? 1000;
  const codec = options.codec ?? 'avc1';
  const brand = options.brand ?? 'isom';
  const mdhdVersion = options.mdhdVersion ?? 0;
  const mvhdVersion = options.mvhdVersion ?? 0;
  const rawDuration = Math.round((durationMs * timescale) / 1000);

  // Whitelisted major brands carry the usual compatible-brands set; non-whitelisted
  // majors (rejection fixtures) stay brand-pure so the ftyp whitelist genuinely fails.
  const brandIsWhitelisted = (FTYP_BRANDS as readonly string[]).includes(brand.slice(0, 4).padEnd(4, ' '));
  const compat = new Set<string>(brandIsWhitelisted
    ? [brand.slice(0, 4).padEnd(4, ' '), 'iso2', 'mp41']
    : [brand.slice(0, 4).padEnd(4, ' ')]);
  const ftyp = box('ftyp', concatBytes(
    brandBytes(brand),
    writeU32Bytes(0),
    ...[...compat].map((b) => brandBytes(b)),
  ));

  const mdhdDuration = options.mdhdDurationOverride ?? rawDuration;
  const mvhdDuration = options.mvhdDurationOverride ?? rawDuration;

  const stblChildren = [stsdBox(codec, width, height), sttsBox(), stscBox(), stszBox(4, 1)];
  stblChildren.push(stcoBox([0], options.useCo64 ?? false));
  const stbl = container('stbl', stblChildren);
  const minf = container('minf', [vmhdBox(), drefBox(), stbl]);
  const mdia = container('mdia', [
    mdhdBox(timescale, mdhdDuration, mdhdVersion),
    hdlrBox(options.omitVideoTrak ? 'soun' : 'vide'),
    minf,
  ]);
  const trak = container('trak', [tkhdBox(1, mdhdDuration, width, height), mdia]);
  const moovChildren: Uint8Array[] = [mvhdBox(timescale, mvhdDuration, mvhdVersion)];
  if (!options.omitVideoTrak) moovChildren.push(trak);
  for (const [index, handler] of (options.additionalTrackHandlers ?? []).entries()) {
    moovChildren.push(container('trak', [
      tkhdBox(index + 2, mdhdDuration, 0, 0),
      container('mdia', [
        mdhdBox(timescale, mdhdDuration, mdhdVersion),
        hdlrBox(handler),
        container('minf', [drefBox()]),
        container('udta', [box('\u00a9nam', asciiBytes(`TEST ONLY ${handler.toUpperCase()} PRIVACY TRACK`))]),
      ]),
    ]));
  }
  if (options.withGpsMetadata) {
    moovChildren.push(container('udta', buildGpsUdtaChildren()));
  }
  const moov = container('moov', moovChildren);

  const mdatPayload = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0]);
  const mdatHeader = options.mdatLargesize ? 16 : 8;
  const mdat = new Uint8Array(mdatHeader + mdatPayload.byteLength);
  if (options.mdatLargesize) {
    writeU32BE(mdat, 0, 1);
    mdat.set(asciiBytes('mdat'), 4);
    writeU64BE(mdat, 8, mdatHeader + mdatPayload.byteLength);
  } else {
    writeU32BE(mdat, 0, mdatHeader + mdatPayload.byteLength);
    mdat.set(asciiBytes('mdat'), 4);
  }
  mdat.set(mdatPayload, mdatHeader);

  const bytes = options.omitMdat ? concatBytes(ftyp, moov) : concatBytes(ftyp, moov, mdat);
  const mdatDataStart = ftyp.byteLength + moov.byteLength + mdatHeader;
  // Patch the single stco/co64 chunk offset to point at the mdat chunk payload.
  for (const entry of findChunkOffsetBoxes(bytes)) {
    for (let i = 0; i < entry.entryCount; i++) {
      const at = entry.entriesStart + i * entry.entrySize;
      if (entry.kind === 'stco') writeU32BE(bytes, at, mdatDataStart);
      else writeU64BE(bytes, at, mdatDataStart);
    }
  }
  return bytes;
}

export interface TestAndroidMotionPhotoOptions {
  mode?: 'marker' | 'offset' | 'eoi-ftyp';
  width?: number;
  height?: number;
  motion?: TestMp4FixtureOptions | null;
}

const JPEG_APP2_XMP_PREFIX = 'http://ns.adobe.com/xap/1.0/\u0000';

export function createAndroidMotionPhotoJpegBuffer(options: TestAndroidMotionPhotoOptions = {}): Uint8Array {
  const mode = options.mode ?? 'marker';
  const width = options.width ?? 1200;
  const height = options.height ?? 800;
  const motion = options.motion === undefined ? {} : options.motion;

  const u16 = (value: number) => writeU16Bytes(value);
  const app0 = concatBytes(new Uint8Array([0xff, 0xe0]), u16(16), asciiBytes('JFIF\u0000'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const microOffset = motion === null ? 0 : createValidTestMp4Buffer(motion).byteLength;
  const xmpText = mode === 'offset'
    ? `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${microOffset}"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
    : `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
  const xmpPayload = concatBytes(asciiBytes(JPEG_APP2_XMP_PREFIX), asciiBytes(xmpText));
  const app2 = concatBytes(new Uint8Array([0xff, 0xe2]), u16(xmpPayload.byteLength + 2), xmpPayload);
  const sof0 = concatBytes(
    new Uint8Array([0xff, 0xc0]),
    u16(11),
    new Uint8Array([8]),
    u16(height),
    u16(width),
    new Uint8Array([1, 1, 0x11, 0]),
  );
  const sos = concatBytes(new Uint8Array([0xff, 0xda]), u16(8), new Uint8Array([1, 1, 0, 0, 63, 0]));
  const scan = new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  const stillJpeg = concatBytes(new Uint8Array([0xff, 0xd8]), app0, app2, sof0, sos, scan, eoi);

  if (motion === null) return stillJpeg;
  const motionBytes = createValidTestMp4Buffer(motion);
  if (mode === 'marker') {
    return concatBytes(stillJpeg, asciiBytes('MotionPhoto_Data'), motionBytes);
  }
  return concatBytes(stillJpeg, motionBytes);
}

// ---- Port factory ---------------------------------------------------------------------------

export function createLivePhotoSanitizer(): LivePhotoSanitizerPort {
  return {
    async sanitize(bytes: Uint8Array, declaredMime: MediaMotionMimeType): Promise<SanitizedLivePhotoMotionResult> {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0
        || bytes.byteLength > LIVE_PHOTO_POLICY.maxMotionInputBytes) {
        payloadTooLarge();
      }
      if (!(MEDIA_MOTION_MIME_TYPES as readonly string[]).includes(declaredMime)) unsupportedContainer();
      const sniffed = parseFtyp(bytes);
      if (sniffed !== declaredMime) unsupportedContainer();

      const topNodes = parseBoxTree(bytes, 0, bytes.length);
      const moovNode = topNodes.find((node) => node.box.type === 'moov');
      const mdatNode = topNodes.find((node) => node.box.type === 'mdat');
      if (!moovNode || !mdatNode) unsupportedContainer();

      const mvhd = childBox(moovNode, 'mvhd');
      if (!mvhd) unsupportedContainer();
      const mvhdValue = readTimescaleDuration(bytes, mvhd.box);
      requireKnownDuration(mvhdValue);
      const mvhdDurationMs = Math.round((mvhdValue.duration * 1000) / mvhdValue.timescale);

      const videoTraks = moovNode.children.filter((trak) => {
        const mdia = childBox(trak, 'mdia');
        if (!mdia) return false;
        const hdlr = childBox(mdia, 'hdlr');
        if (!hdlr) return false;
        const hdlrPayload = hdlr.box.start + hdlr.box.headerSize;
        if (hdlrPayload + 12 > hdlr.box.end) return false;
        return readAscii(bytes, hdlrPayload + 8, 4) === 'vide';
      });
      if (videoTraks.length === 0) unsupportedContainer();
      const video = parseVideoTrack(bytes, videoTraks[0]!);
      // mvhd movie duration is the secondary bound for the video track duration.
      if (mvhdDurationMs > 0 && video.durationMs > mvhdDurationMs) durationExceeded();

      const sanitized = stripPrivacyMetadataAndRelocate(bytes);
      if (sanitized.byteLength === 0 || sanitized.byteLength > LIVE_PHOTO_POLICY.maxMotionInputBytes) {
        payloadTooLarge();
      }
      const hex = await sha256Hex(sanitized);
      return {
        bytes: sanitized,
        mimeType: sniffed,
        byteLength: sanitized.byteLength,
        width: video.width,
        height: video.height,
        durationMs: video.durationMs,
        codec: video.codec,
        sha256Hex: hex,
        metadataStripped: true,
      };
    },
  };
}
