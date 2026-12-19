import { describe, expect, it } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { MOTION_SCHEMA_VERSION } from '@lwcc/contracts/motion-v2';
import { CommunitySessionError } from './community-session-v2';
import {
  describeMotionFailure, formatQuotaReset, isLivePhotoAsset, motionStillFileError, motionTrackFileError,
  splitAndroidMotionPhotoJpeg,
} from './community-motion-v2';

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
  return bytes;
}

// A minimal MP4 header whose ftyp major brand is whitelisted by LIVE_PHOTO_POLICY.
function mp4Header(brand = 'isom'): Uint8Array {
  const bytes = new Uint8Array(32);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 24);
  bytes.set(asciiBytes('ftyp'), 4);
  bytes.set(asciiBytes(brand), 8);
  return bytes;
}

// A minimal JPEG: SOI + payload + EOI, optionally followed by Android motion
// photo trailers (marker / MicroVideo XMP / bare MP4).
function buildMotionPhotoJpeg(trailer?: Uint8Array): Uint8Array {
  const frame = new Uint8Array(64);
  frame[0] = 0xff; frame[1] = 0xd8;
  frame.set(asciiBytes('JFIF-exif-payload'), 2);
  frame[62] = 0xff; frame[63] = 0xd9;
  const parts = trailer ? [frame, trailer] : [frame];
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

const MARKER = asciiBytes('MotionPhoto_Data');

describe('S5 Android Motion Photo JPEG split (front-end §3 replica)', () => {
  it('splits via the MotionPhoto_Data marker into paired still/motion tracks', () => {
    const bytes = buildMotionPhotoJpeg(new Uint8Array([...MARKER, ...mp4Header()]));
    const split = splitAndroidMotionPhotoJpeg(bytes);
    expect(split).not.toBeNull();
    expect(split!.stillMime).toBe('image/jpeg');
    expect(split!.motionMime).toBe('video/mp4');
    expect([...split!.stillBytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...split!.stillBytes.subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(split!.motionBytes.byteLength).toBe(mp4Header().byteLength);
    expect([...split!.motionBytes.subarray(4, 8)]).toEqual([...asciiBytes('ftyp')]);
    expect([...split!.motionBytes.subarray(8, 12)]).toEqual([...asciiBytes('isom')]);
  });

  it('splits via MicroVideoOffset when the GCamera XMP marker is present', () => {
    const mp4 = mp4Header();
    const xmp = asciiBytes(`<MicroVideoOffset>${mp4.byteLength}</MicroVideoOffset>`);
    const split = splitAndroidMotionPhotoJpeg(buildMotionPhotoJpeg(new Uint8Array([...xmp, ...mp4])));
    expect(split).not.toBeNull();
    expect(split!.motionBytes.byteLength).toBe(mp4.byteLength);
  });

  it('splits via XML attribute GCamera:MicroVideoOffset="..." inside XMP', () => {
    const mp4 = mp4Header();
    const xmp = asciiBytes(
      `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.byteLength}"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
    );
    const bytes = new Uint8Array([0xff, 0xd8, ...xmp, 0xff, 0xd9, ...mp4]);
    const split = splitAndroidMotionPhotoJpeg(bytes);
    expect(split).not.toBeNull();
    expect(split!.stillBytes.byteLength).toBe(2 + xmp.byteLength + 2);
    expect(split!.motionBytes.byteLength).toBe(mp4.byteLength);
  });

  it('splits via MotionPhoto Container XMP Item:Semantic="MotionPhoto" and Item:Length', () => {
    const mp4 = mp4Header();
    const xmp = asciiBytes(
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1"><Container:Directory><rdf:Seq><rdf:li Container:Item="Primary" Item:Semantic="Primary" Item:Length="0"/><rdf:li Item:Length="${mp4.byteLength}" Item:Semantic="MotionPhoto" Item:Mime="video/mp4"/></rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>`,
    );
    const bytes = new Uint8Array([0xff, 0xd8, ...xmp, 0xff, 0xd9, ...mp4]);
    const split = splitAndroidMotionPhotoJpeg(bytes);
    expect(split).not.toBeNull();
    expect(split!.stillBytes.byteLength).toBe(2 + xmp.byteLength + 2);
    expect([...split!.stillBytes.subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(split!.motionBytes.byteLength).toBe(mp4.byteLength);
  });

  it('does not match an EOI byte pair crossing videoStart in byteLastIndexBefore', () => {
    // 0xff at the byte before MP4 + leading 0xd9 inside MP4 box size must not be treated as JPEG EOI.
    const mp4WithLeadingD9 = mp4Header();
    mp4WithLeadingD9[0] = 0xd9;
    const bytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xd9, 0x00, 0x00, 0xff,
      ...MARKER,
      ...mp4Header(),
    ]);
    // Put 0xff right before videoStart and 0xd9 as the first byte of the MP4 payload when preceded by earlier valid EOI vs no valid EOI.
    const noPriorEoi = new Uint8Array([
      0xff, 0xd8, 0xaa, 0xbb, 0xff,
      ...mp4WithLeadingD9,
    ]);
    const crossBoundary = new Uint8Array([
      0xff, 0xd8, 0xaa,
      ...asciiBytes(`<x:xmpmeta GCamera:MicroVideoOffset="${mp4WithLeadingD9.byteLength}"/>`),
      0xff,
      ...mp4WithLeadingD9,
    ]);
    expect(splitAndroidMotionPhotoJpeg(noPriorEoi)).toBeNull();
    expect(splitAndroidMotionPhotoJpeg(crossBoundary)).toBeNull();
    expect(splitAndroidMotionPhotoJpeg(bytes)).not.toBeNull();
  });

  it('falls back to the first EOI followed by a whitelisted ftyp trailer', () => {
    const mp4 = mp4Header();
    const split = splitAndroidMotionPhotoJpeg(buildMotionPhotoJpeg(mp4));
    expect(split).not.toBeNull();
    expect(split!.motionBytes.byteLength).toBe(mp4.byteLength);
  });

  it('rejects non-whitelisted ftyp brands, plain JPEGs, and empty buffers', () => {
    expect(splitAndroidMotionPhotoJpeg(buildMotionPhotoJpeg())).toBeNull();
    expect(splitAndroidMotionPhotoJpeg(buildMotionPhotoJpeg(new Uint8Array([...MARKER, ...mp4Header('mp7 ')])))).toBeNull();
    expect(splitAndroidMotionPhotoJpeg(new Uint8Array(0))).toBeNull();
  });
});

describe('S5 motion preflight validation and error presentation', () => {
  it('blocks unsupported still/track mime types and over-limit sizes before any request', () => {
    expect(motionStillFileError({ name: 'a.gif', type: 'image/gif', size: 10 })).toContain('格式不支持');
    expect(motionStillFileError({ name: 'a.jpg', type: 'image/jpeg', size: 0 })).toContain('内容为空');
    expect(motionStillFileError({ name: 'a.jpg', type: 'image/jpeg', size: 15_000_001 })).toContain('15MB');
    expect(motionStillFileError({ name: 'a.jpg', type: 'image/jpeg', size: 1024 })).toBeNull();

    expect(motionTrackFileError({ name: 'b.avi', type: 'video/x-msvideo', size: 10 })).toContain('格式不支持');
    expect(motionTrackFileError({ name: 'b.mp4', type: 'video/mp4', size: 8_000_001 })).toContain('8MB');
    expect(motionTrackFileError({ name: 'b.mov', type: 'video/quicktime', size: 1024 })).toBeNull();
  });

  it('maps frozen motion detailCodes to domain copy and keeps plain errors intact', () => {
    const quota = new CommunitySessionError('quota_exceeded', 429, undefined, undefined, undefined, 'MOTION_WEEKLY_QUOTA_EXCEEDED');
    expect(describeMotionFailure(quota)).toContain('本周实况额度已用完');
    const container = new CommunitySessionError('validation_failed', 415, undefined, undefined, undefined, 'UNSUPPORTED_MOTION_CONTAINER');
    expect(describeMotionFailure(container)).toContain('容器不受支持');
    expect(describeMotionFailure(new CommunitySessionError('forbidden', 403))).toBe('当前账号已暂停操作或缺少此项权限。');
    expect(describeMotionFailure(new Error('boom'))).toBe('boom');
  });

  it('formats the Asia/Shanghai reset timestamp and detects Live Photo assets', () => {
    const quota = {
      weekKey: '2026-11-16',
      usedCount: 0,
      effectiveLimit: 5,
      remainingCount: 5,
      activeAttempts: 0,
      maxActiveAttempts: 2,
      bonusCredits: 0,
      nextResetAt: '2026-11-23T00:00:00.000Z',
    };
    expect(formatQuotaReset(quota)).toBe('2026-11-23 08:00 UTC+8');

    expect(isLivePhotoAsset({ livePhoto: { mimeType: 'video/mp4' } })).toBe(true);
    expect(isLivePhotoAsset({ livePhoto: null })).toBe(false);
    expect(isLivePhotoAsset({})).toBe(false);
    expect(isLivePhotoAsset(null)).toBe(false);
  });

  it('keeps the motion schema constants wired for client outbound assertions', () => {
    expect(MOTION_SCHEMA_VERSION).toBe('lwcc.motion.v1');
    expect(COMMUNITY_CONTRACT_VERSION).toMatch(/^lwcc\.community\.v2/);
  });
});
