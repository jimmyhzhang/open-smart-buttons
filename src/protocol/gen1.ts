// Gen-1 Stream Deck HID reports, as spoken by the Stream Deck Module 6 (and the Mini family):
// 17-byte feature reports, key images as paged 24-bit BMP, key states right after the report id.
// Verified against a Module 6 (product id 0x00b8, firmware 3.04.000).

import type { KeyImageSpec } from './models.ts';

export const GEN1_FEATURE_SIZE = 17;
export const GEN1_IMAGE_HEADER = 16;
/** Reads ask for more than the 17 bytes writes use: a 17-byte read cuts the serial number short. */
export const GEN1_READ_SIZE = 32;

export const Gen1ReportId = {
  Input: 0x01,
  Output: 0x02,
  Serial: 0x03,
  Firmware: 0x04,
  Brightness: 0x05,
  Reset: 0x0b,
} as const;

function feature(...bytes: number[]): Uint8Array {
  const b = new Uint8Array(GEN1_FEATURE_SIZE);
  b.set(bytes);
  return b;
}

export function encodeGen1Brightness(percent: number): Uint8Array {
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  return feature(Gen1ReportId.Brightness, 0x55, 0xaa, 0xd1, 0x01, pct);
}

export function encodeGen1Reset(): Uint8Array {
  return feature(Gen1ReportId.Reset, 0x63);
}

/** Serial (report 0x03) and firmware (report 0x04) are ASCII from byte 5. */
export function decodeGen1Text(b: Uint8Array): string {
  let s = '';
  for (let i = 5; i < b.length; i++) {
    const c = b[i]!;
    if (c === 0) break;
    if (c >= 0x20 && c < 0x7f) s += String.fromCharCode(c);
  }
  return s.trim();
}

/** Split a key image into 02 01 pages: 02 01 <page> 00 <last> <key + 1>, then 10 zero bytes. */
export function encodeGen1KeyImagePages(key: number, image: Uint8Array, packetSize = 1024): Uint8Array[] {
  const chunk = packetSize - GEN1_IMAGE_HEADER;
  const pages: Uint8Array[] = [];
  let off = 0;
  do {
    const len = Math.min(chunk, image.length - off);
    const b = new Uint8Array(packetSize);
    b[0] = Gen1ReportId.Output;
    b[1] = 0x01;
    b[2] = pages.length;
    b[4] = off + len >= image.length ? 1 : 0;
    b[5] = key + 1;
    b.set(image.subarray(off, off + len), GEN1_IMAGE_HEADER);
    pages.push(b);
    off += len;
  } while (off < image.length);
  return pages;
}

/** One line for the protocol inspector. */
export function summarizeGen1Report(dir: 'out' | 'feature' | 'in', b: Uint8Array, keys: number): string {
  if (dir === 'feature') {
    if (b[0] === Gen1ReportId.Brightness && b[1] === 0x55) return `SET brightness=${b[5] ?? 0}%`;
    if (b[0] === Gen1ReportId.Reset) return 'SET reset';
    return `SET 0x${(b[0] ?? 0).toString(16)}`;
  }
  if (dir === 'out') {
    if (b[0] === Gen1ReportId.Output && b[1] === 0x01) return `KEY ${(b[5] ?? 1) - 1} page ${b[2] ?? 0}${b[4] ? ' (last)' : ''}`;
    return `OUT 0x${(b[1] ?? 0).toString(16)}`;
  }
  const states = decodeGen1Keys(b, keys);
  return states ? `KEYS [${states.map((s) => (s ? '■' : '·')).join('')}]` : 'IN unknown';
}

/** Key states follow the report id. Returns null for anything that is not a full key report. */
export function decodeGen1Keys(b: Uint8Array, keys: number): boolean[] | null {
  if (b[0] !== Gen1ReportId.Input || b.length < 1 + keys) return null;
  const states: boolean[] = [];
  for (let i = 0; i < keys; i++) states.push(b[1 + i] !== 0);
  return states;
}

/**
 * Upright RGBA pixels to the 24-bit BMP the device expects. The device shows the image after its
 * own rotation and mirroring, so the pixels are rotated a quarter turn counter-clockwise first
 * (when `rotation` is 90) and then mirrored as the model says.
 */
export function encodeGen1Bmp(rgba: Uint8Array | Uint8ClampedArray, spec: KeyImageSpec): Uint8Array {
  const n = spec.width;
  if (spec.height !== n || rgba.length !== n * n * 4) throw new RangeError('Key image must be square and match the model size');
  if (spec.rotation !== 0 && spec.rotation !== 90) throw new RangeError('Unsupported key rotation');
  const row = (n * 3 + 3) & ~3;
  const out = new Uint8Array(54 + row * n);
  const view = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  view.setUint32(2, out.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, n, true);
  view.setInt32(22, n, true); // positive height: rows are stored bottom-up
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, row * n, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // Undo the mirroring, then the rotation, to find the upright source pixel.
      const fx = spec.flipX ? n - 1 - x : x;
      const fy = spec.flipY ? n - 1 - y : y;
      const sx = spec.rotation === 90 ? n - 1 - fy : fx;
      const sy = spec.rotation === 90 ? fx : fy;
      const src = (sy * n + sx) * 4;
      const dst = 54 + (n - 1 - y) * row + x * 3;
      out[dst] = rgba[src + 2]!;
      out[dst + 1] = rgba[src + 1]!;
      out[dst + 2] = rgba[src]!;
    }
  }
  return out;
}
