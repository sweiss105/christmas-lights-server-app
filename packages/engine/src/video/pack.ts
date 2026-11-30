/** Frame pack: "XVF1" | u32le headerLen | JSON header | (frames+1) x u32le offsets (from data start) | concatenated JPEGs. */
export interface PackHeader {
  width: number;
  height: number;
  fps: number;
  frames: number;
}

export const PACK_LIMITS = { maxSide: 256, maxFrames: 10 * 60 * 30, fps: 30 };

export class PackError extends Error {}

const MAGIC = [0x58, 0x56, 0x46, 0x31]; // "XVF1"

export function buildPack(header: PackHeader, jpegs: Uint8Array[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const indexBytes = (jpegs.length + 1) * 4;
  const dataStart = 8 + json.length + indexBytes;
  const total = jpegs.reduce((n, j) => n + j.length, dataStart);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  let rel = 0;
  jpegs.forEach((j, i) => {
    view.setUint32(8 + json.length + i * 4, rel, true);
    out.set(j, dataStart + rel);
    rel += j.length;
  });
  view.setUint32(8 + json.length + jpegs.length * 4, rel, true);
  return out;
}

/** Reads the header and offsets from the start of a pack (`head` must hold at least the whole index). */
export function readPackIndex(head: Uint8Array): { header: PackHeader; offsets: Uint32Array; dataStart: number } {
  if (head.length < 8 || MAGIC.some((b, i) => head[i] !== b)) throw new PackError('Not a frame pack');
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const headerLen = view.getUint32(4, true);
  if (headerLen > 4096 || 8 + headerLen > head.length) throw new PackError('Frame pack header is cut short');
  let header: PackHeader;
  try {
    header = JSON.parse(new TextDecoder().decode(head.subarray(8, 8 + headerLen)));
  } catch {
    throw new PackError('Frame pack header is unreadable');
  }
  const { width, height, fps, frames } = header ?? ({} as PackHeader);
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;
  if (!whole(width) || !whole(height) || !whole(frames) || typeof fps !== 'number' || !(fps > 0)) {
    throw new PackError('Frame pack header is invalid');
  }
  if (width > PACK_LIMITS.maxSide || height > PACK_LIMITS.maxSide) throw new PackError('Frame pack is too large');
  if (frames > PACK_LIMITS.maxFrames) throw new PackError('Frame pack has too many frames');
  const indexStart = 8 + headerLen;
  const dataStart = indexStart + (frames + 1) * 4;
  if (dataStart > head.length) throw new PackError('Frame pack index is cut short');
  const offsets = new Uint32Array(frames + 1);
  for (let i = 0; i <= frames; i++) offsets[i] = view.getUint32(indexStart + i * 4, true);
  for (let i = 0; i < frames; i++) if ((offsets[i + 1] ?? 0) < (offsets[i] ?? 0)) throw new PackError('Frame pack index is invalid');
  return { header, offsets, dataStart };
}
