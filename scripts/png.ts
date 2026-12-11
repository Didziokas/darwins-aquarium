/**
 * PNG encoding and sprite composition helpers for the visual-eval galleries
 * (node-side only; no canvas dependency).
 */
import { deflateSync } from 'node:zlib';
import type { Sprite } from '../src/render/sprite-gen';
import type { Rgba } from '../src/render/palette';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pushChunk(out: number[], type: string, data: Uint8Array): void {
  const len = data.length;
  out.push((len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255);
  const body: number[] = [];
  for (let i = 0; i < 4; i++) body.push(type.charCodeAt(i));
  for (let i = 0; i < len; i++) body.push(data[i]);
  const crcInput = Uint8Array.from(body);
  const crc = crc32(crcInput);
  out.push(...body, (crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255);
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** Encodes an RGBA sprite as a PNG (8-bit RGBA, filter type 0 per scanline). */
export function encodePng(sprite: Sprite): Buffer {
  const { w, h, data } = sprite;
  const stride = w * 4 + 1;
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0; // filter: none
    raw.set(data.subarray(y * w * 4, (y + 1) * w * 4), y * stride + 1);
  }
  const ihdr = new Uint8Array(13);
  const be32 = (v: number, off: number): void => {
    ihdr[off] = (v >>> 24) & 255;
    ihdr[off + 1] = (v >>> 16) & 255;
    ihdr[off + 2] = (v >>> 8) & 255;
    ihdr[off + 3] = v & 255;
  };
  be32(w, 0);
  be32(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: RGBA
  // compression 0, filter 0, interlace 0 stay zero
  const idat = deflateSync(raw, { level: 9 });
  const out: number[] = [...PNG_SIGNATURE];
  pushChunk(out, 'IHDR', ihdr);
  pushChunk(out, 'IDAT', idat);
  pushChunk(out, 'IEND', new Uint8Array(0));
  return Buffer.from(out);
}

/** Nearest-neighbor upscale by an integer-ish factor. */
export function scaleSprite(sprite: Sprite, factor: number): Sprite {
  const f = Math.max(1, Math.round(factor));
  const w = sprite.w * f;
  const h = sprite.h * f;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / f);
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(x / f);
      const si = (sy * sprite.w + sx) * 4;
      const di = (y * w + x) * 4;
      data[di] = sprite.data[si];
      data[di + 1] = sprite.data[si + 1];
      data[di + 2] = sprite.data[si + 2];
      data[di + 3] = sprite.data[si + 3];
    }
  }
  return { w, h, data };
}

/** Tiles sprites on a gap-spaced grid over a solid background color. */
export function tileSprites(sprites: readonly Sprite[], cols: number, gap: number, bg: Rgba): Sprite {
  const n = sprites.length;
  const rows = Math.max(1, Math.ceil(n / cols));
  const cellW = Math.max(...sprites.map((s) => s.w));
  const cellH = Math.max(...sprites.map((s) => s.h));
  const w = cols * (cellW + gap) + gap;
  const h = rows * (cellH + gap) + gap;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  sprites.forEach((s, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = gap + col * (cellW + gap) + Math.floor((cellW - s.w) / 2);
    const oy = gap + row * (cellH + gap) + Math.floor((cellH - s.h) / 2);
    for (let y = 0; y < s.h; y++) {
      for (let x = 0; x < s.w; x++) {
        const si = (y * s.w + x) * 4;
        if (s.data[si + 3] === 0) continue;
        const di = ((oy + y) * w + ox + x) * 4;
        data[di] = s.data[si];
        data[di + 1] = s.data[si + 1];
        data[di + 2] = s.data[si + 2];
        data[di + 3] = s.data[si + 3];
      }
    }
  });
  return { w, h, data };
}
