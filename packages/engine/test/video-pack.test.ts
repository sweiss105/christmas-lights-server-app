import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { PACK_LIMITS, PackError, PackedVideo, buildPack, readPackIndex, type ByteSource } from '../src/index.js';

function solid(w: number, h: number, r: number, g: number, b: number): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([r, g, b, 255], i * 4);
  return new Uint8Array(jpeg.encode({ data, width: w, height: h }, 90).data);
}

function source(bytes: Uint8Array): ByteSource & { reads: number } {
  return {
    size: bytes.length,
    reads: 0,
    read(offset, length) {
      this.reads++;
      return bytes.subarray(offset, offset + length);
    },
  };
}

const header = { width: 4, height: 2, fps: 30, frames: 2 };
const pack = () => buildPack(header, [solid(4, 2, 255, 0, 0), solid(4, 2, 0, 0, 255)]);

describe('frame packs', () => {
  it('reads the header and offsets', () => {
    const idx = readPackIndex(pack());
    expect(idx.header).toMatchObject(header);
    expect(idx.offsets.length).toBe(3);
  });

  it('decodes frames', () => {
    const v = new PackedVideo(source(pack()));
    const f0 = v.frame(0)!;
    expect(f0.length).toBe(4 * 2 * 3);
    expect(Math.abs(f0[0] - 255)).toBeLessThanOrEqual(12);
    expect(f0[1]).toBeLessThanOrEqual(12);
    expect(f0[2]).toBeLessThanOrEqual(12);
    const f1 = v.frame(1)!;
    expect(f1[0]).toBeLessThanOrEqual(12);
    expect(Math.abs(f1[2] - 255)).toBeLessThanOrEqual(12);
  });

  it('returns null outside the clip', () => {
    const v = new PackedVideo(source(pack()));
    expect(v.frame(2)).toBeNull();
    expect(v.frame(-1)).toBeNull();
  });

  it('rejects bad packs', () => {
    const p = pack();
    expect(() => new PackedVideo(source(p.subarray(0, p.length - 5)))).toThrow(PackError);
    const bad = p.slice();
    bad[0] = 0x59;
    expect(() => readPackIndex(bad)).toThrow(PackError);
    expect(() => readPackIndex(buildPack({ ...header, frames: PACK_LIMITS.maxFrames + 1 }, []))).toThrow(PackError);
    expect(() => readPackIndex(buildPack({ ...header, width: 257 }, [solid(4, 2, 0, 0, 0), solid(4, 2, 0, 0, 0)]))).toThrow(PackError);
  });

  it('caches decoded frames', () => {
    const src = source(pack());
    const v = new PackedVideo(src);
    v.frame(0);
    const after = src.reads;
    v.frame(0);
    expect(src.reads).toBe(after);
  });

  it('throws PackError for an unreadable frame, and does not retry it', () => {
    const p = buildPack(header, [solid(4, 2, 255, 0, 0), new Uint8Array([1, 2, 3, 4, 5])]);
    const src = source(p);
    const v = new PackedVideo(src);
    expect(() => v.frame(1)).toThrow(PackError);
    const after = src.reads;
    expect(() => v.frame(1)).toThrow(PackError);
    expect(src.reads).toBe(after);
    expect(v.frame(0)).not.toBeNull();
  });

  it('throws PackError when a frame decodes to the wrong size', () => {
    const p = buildPack(header, [solid(4, 2, 255, 0, 0), solid(2, 2, 0, 0, 255)]);
    expect(() => new PackedVideo(source(p)).frame(1)).toThrow(PackError);
  });
});
