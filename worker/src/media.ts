/**
 * Media helpers: content sniffing, dimensions, metadata stripping.
 * Pure functions over Uint8Array so they can be unit-tested in Node.
 */

export type MediaKind = 'image' | 'video';

export interface Sniffed {
  mime: string;
  media_type: MediaKind;
  /** true when the browser can display the original bytes directly (after stripping) */
  web_displayable: boolean;
}

export const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const VIDEO_MIMES = ['video/mp4', 'video/quicktime'];

const ascii = (b: Uint8Array, start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len));

export function sniff(b: Uint8Array): Sniffed | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', media_type: 'image', web_displayable: true };
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a) return { mime: 'image/png', media_type: 'image', web_displayable: true };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { mime: 'image/webp', media_type: 'image', web_displayable: true };
  if (ascii(b, 4, 4) === 'ftyp') {
    const major = ascii(b, 8, 4);
    // collect compatible brands too
    const boxSize = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
    const brands = [major];
    for (let i = 16; i + 4 <= Math.min(boxSize, b.length, 64); i += 4) brands.push(ascii(b, i, 4));
    const heic = ['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs'];
    if (brands.some((x) => heic.includes(x))) return { mime: 'image/heic', media_type: 'image', web_displayable: false };
    if (brands.some((x) => x === 'mif1' || x === 'msf1')) return { mime: 'image/heif', media_type: 'image', web_displayable: false };
    if (major === 'qt  ') return { mime: 'video/quicktime', media_type: 'video', web_displayable: false };
    if (['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash', '3gp4', '3gp5'].includes(major))
      return { mime: 'video/mp4', media_type: 'video', web_displayable: false };
  }
  return null;
}

export interface Dimensions {
  width: number | null;
  height: number | null;
  orientation: number;
}

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u24le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function exifOrientation(seg: Uint8Array): number {
  // seg begins with "Exif\0\0"
  const t = 6;
  if (seg.length < t + 8) return 1;
  const le = seg[t] === 0x49 && seg[t + 1] === 0x49;
  const r16 = (o: number) => (le ? u16le(seg, o) : u16be(seg, o));
  const r32 = (o: number) => (le ? u32le(seg, o) : u32be(seg, o));
  const ifd = t + r32(t + 4);
  if (ifd + 2 > seg.length) return 1;
  const n = r16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > seg.length) break;
    if (r16(e) === 0x0112) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Minimal APP1 EXIF segment carrying only the orientation tag (so photos stay upright). */
function orientationApp1(orientation: number): Uint8Array {
  const data = [
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // MM, 42, IFD0 at 8
    0x00, 0x01, // 1 entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // orientation SHORT
    0x00, 0x00, 0x00, 0x00, // next IFD
  ];
  const len = data.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...data]);
}

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
// Keep APP0 (JFIF), APP2 (ICC colour profile), APP14 (Adobe colour transform). Drop other APPn + COM.
const JPEG_DROP = (m: number) => (m >= 0xe1 && m <= 0xef && m !== 0xe2 && m !== 0xee) || m === 0xfe;

function processJpeg(b: Uint8Array, strip: boolean): { out: Uint8Array; dims: Dimensions } {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 1;
  let width: number | null = null;
  let height: number | null = null;
  let i = 2;
  let insertAt = 1; // index in parts after which to insert the orientation segment
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) break; // corrupt; copy remainder as-is
    let m = b[i + 1];
    if (m === 0xff) { i++; continue; } // fill byte
    if (m === 0xd9) { parts.push(b.subarray(i, i + 2)); i += 2; break; }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
    const len = u16be(b, i + 2);
    const end = i + 2 + len;
    if (len < 2 || end > b.length) break;
    const seg = b.subarray(i, end);
    if (m === 0xe1 && ascii(b, i + 4, 4) === 'Exif') orientation = exifOrientation(b.subarray(i + 4, end));
    if (JPEG_SOF.has(m) && width === null) {
      height = u16be(b, i + 5);
      width = u16be(b, i + 7);
    }
    if (m === 0xda) { parts.push(b.subarray(i)); i = b.length; break; } // start of scan: rest is image data
    if (!(strip && JPEG_DROP(m))) {
      parts.push(seg);
      if (m === 0xe0) insertAt = parts.length;
    }
    i = end;
  }
  if (i < b.length) parts.push(b.subarray(i));
  if (strip && orientation !== 1) parts.splice(insertAt, 0, orientationApp1(orientation));
  const swap = orientation >= 5;
  return { out: concat(parts), dims: { width: swap ? height : width, height: swap ? width : height, orientation } };
}

const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function processPng(b: Uint8Array, strip: boolean): { out: Uint8Array; dims: Dimensions } {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let width: number | null = null;
  let height: number | null = null;
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) { parts.push(b.subarray(i)); i = b.length; break; }
    if (type === 'IHDR') { width = u32be(b, i + 8); height = u32be(b, i + 12); }
    if (!(strip && PNG_DROP.has(type))) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return { out: concat(parts), dims: { width, height, orientation: 1 } };
}

function processWebp(b: Uint8Array, strip: boolean): { out: Uint8Array; dims: Dimensions } {
  const chunks: Uint8Array[] = [];
  let width: number | null = null;
  let height: number | null = null;
  let i = 12;
  let vp8xIndex = -1;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4);
    const size = u32le(b, i + 4);
    const end = Math.min(b.length, i + 8 + size + (size & 1));
    const d = i + 8;
    if (type === 'VP8X' && size >= 10) { width = u24le(b, d + 4) + 1; height = u24le(b, d + 7) + 1; }
    else if (type === 'VP8 ' && width === null && size >= 10) { width = u16le(b, d + 6) & 0x3fff; height = u16le(b, d + 8) & 0x3fff; }
    else if (type === 'VP8L' && width === null && size >= 5) {
      const bits = u32le(b, d + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    }
    if (!(strip && (type === 'EXIF' || type === 'XMP '))) {
      if (type === 'VP8X') vp8xIndex = chunks.length;
      chunks.push(b.slice(i, end));
    }
    i = end;
  }
  if (strip && vp8xIndex >= 0) chunks[vp8xIndex][8] &= ~(0x08 | 0x04); // clear EXIF + XMP flags
  const body = concat(chunks);
  const header = new Uint8Array(12);
  header.set(b.subarray(0, 12));
  const riffSize = body.length + 4;
  header[4] = riffSize & 0xff; header[5] = (riffSize >> 8) & 0xff; header[6] = (riffSize >> 16) & 0xff; header[7] = (riffSize >>> 24) & 0xff;
  return { out: concat([header, body]), dims: { width, height, orientation: 1 } };
}

/** Returns image dimensions (display orientation) without modifying bytes. */
export function dimensions(b: Uint8Array, mime: string): Dimensions {
  try {
    if (mime === 'image/jpeg') return processJpeg(b, false).dims;
    if (mime === 'image/png') return processPng(b, false).dims;
    if (mime === 'image/webp') return processWebp(b, false).dims;
  } catch {
    /* fall through */
  }
  return { width: null, height: null, orientation: 1 };
}

/** Remove location/camera/text metadata. Keeps colour profile and orientation. */
export function stripMetadata(b: Uint8Array, mime: string): Uint8Array {
  if (mime === 'image/jpeg') return processJpeg(b, true).out;
  if (mime === 'image/png') return processPng(b, true).out;
  if (mime === 'image/webp') return processWebp(b, true).out;
  throw new Error(`cannot strip ${mime}`);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
