import { MAX_SCREEN_SIZE, MIN_SCREEN_SIZE } from '@xmas/engine';

/** What the handles on a screen do. */
export type GizmoMode = 'move' | 'rotate' | 'resize';

/** Metres rounded to a millimetre, as the layout stores them. */
export const toMm = (v: number): number => Math.round(v * 1000) / 1000;
/** Degrees rounded to a tenth. */
export const toTenth = (v: number): number => Math.round(v * 10) / 10 + 0;
export const DEG = 180 / Math.PI;

/** A screen's size (one side, metres) after the resize handle scaled it by `scale`, kept to the allowed range. */
export function sizeFromScale(start: number, scale: number): number {
  return toMm(Math.min(MAX_SCREEN_SIZE, Math.max(MIN_SCREEN_SIZE, start * scale)));
}

/** Which frame of a looping clip shows at effect time `t` seconds. */
export function loopFrame(t: number, fps: number, frames: number): number {
  if (!(frames > 0) || !(fps > 0) || !Number.isFinite(t)) return 0;
  const i = Math.floor(t * fps) % frames;
  return i < 0 ? i + frames : i;
}

/** Copies RGB bytes into an RGBA buffer (opaque). */
export function rgbToRgba(rgb: Uint8Array, out: Uint8Array): void {
  for (let s = 0, d = 0; d < out.length && s + 2 < rgb.length; s += 3, d += 4) {
    out[d] = rgb[s]!; out[d + 1] = rgb[s + 1]!; out[d + 2] = rgb[s + 2]!; out[d + 3] = 255;
  }
}
