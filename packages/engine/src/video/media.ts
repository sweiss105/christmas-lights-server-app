import jpeg from 'jpeg-js';
import { PACK_LIMITS, PackError, readPackIndex, type PackHeader } from './pack.js';

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Uint8Array;
}

export interface VideoFrames {
  readonly header: PackHeader;
  /** RGB bytes, width*height*3, or null when the index is outside the clip. */
  frame(index: number): Uint8Array | null;
}

export interface MediaLibrary {
  video(id: string): VideoFrames | undefined;
}

/** A frame pack read lazily from a byte source, with a small cache of decoded frames. */
export class PackedVideo implements VideoFrames {
  readonly header: PackHeader;
  private readonly offsets: Uint32Array;
  private readonly dataStart: number;
  private readonly cache = new Map<number, Uint8Array>();

  constructor(
    private readonly src: ByteSource,
    private readonly cacheFrames = 8,
  ) {
    const fixed = src.read(0, Math.min(8, src.size));
    if (fixed.length < 8) throw new PackError('Not a frame pack');
    const headerLen = new DataView(fixed.buffer, fixed.byteOffset, fixed.byteLength).getUint32(4, true);
    if (headerLen > 4096) throw new PackError('Frame pack header is invalid');
    let frames: unknown;
    try {
      frames = JSON.parse(new TextDecoder().decode(src.read(8, Math.min(headerLen, src.size - 8)))).frames;
    } catch {
      throw new PackError('Frame pack header is unreadable');
    }
    if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 0 || frames > PACK_LIMITS.maxFrames) {
      throw new PackError('Frame pack header is invalid');
    }
    const indexEnd = 8 + headerLen + (frames + 1) * 4;
    if (indexEnd > src.size) throw new PackError('Frame pack index is cut short');
    const idx = readPackIndex(src.read(0, indexEnd));
    this.header = idx.header;
    this.offsets = idx.offsets;
    this.dataStart = idx.dataStart;
    if (this.dataStart + (this.offsets[this.header.frames] ?? 0) > src.size) throw new PackError('Frame pack is cut short');
  }

  frame(index: number): Uint8Array | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.header.frames) return null;
    const hit = this.cache.get(index);
    if (hit) {
      this.cache.delete(index);
      this.cache.set(index, hit);
      return hit;
    }
    const start = this.offsets[index] ?? 0;
    const end = this.offsets[index + 1] ?? start;
    const bytes = this.src.read(this.dataStart + start, end - start);
    const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false });
    if (img.width !== this.header.width || img.height !== this.header.height) throw new PackError('Frame size does not match the header');
    const rgb = img.data as Uint8Array;
    this.cache.set(index, rgb);
    while (this.cache.size > this.cacheFrames) this.cache.delete(this.cache.keys().next().value as number);
    return rgb;
  }
}
