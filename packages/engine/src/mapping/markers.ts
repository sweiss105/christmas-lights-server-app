/**
 * Camera mapping, markers: finding small steady lights (battery LEDs set out as markers) in a colour
 * picture taken while every string is dark.
 *
 * A dot is a small group of pixels clearly brighter than what is around them, so a dim red LED counts
 * next to a bright white one or in front of a lit wall, and a lit window, a lamp's glow or a bright
 * line is left out.
 * A phone camera in the dark burns the middle of an LED out to white; its colour is read from the
 * pixels around the middle that are not burnt out.
 */

export type MarkerColour = 'red' | 'green' | 'blue' | 'yellow' | 'white' | 'unknown';

export interface Dot {
  /** Centre in picture pixels (0,0 = top left), brightness-weighted. */
  x: number;
  y: number;
  /** Picture pixels in the dot. */
  size: number;
  /** Brightest channel value in the dot, 0..255. */
  peak: number;
  /** Mean colour of the dot's pixels that are not burnt out (no channel ≥ 250); all pixels if none are left. */
  rgb: [number, number, number];
  colour: MarkerColour;
  /** Share of the dot's pixels that are burnt out, 0..1. */
  burnt: number;
}

export interface FindDotsOptions {
  /** How far above its surroundings a pixel's brightest channel must be (default 24). */
  minRise?: number;
  /** Smallest and largest dot, as picture pixels (defaults 2 and 0.003 × width × height). */
  minSize?: number;
  maxSize?: number;
  /** Most dots returned, brightest first (default 60). */
  limit?: number;
}

const BURNT = 250;

export function classifyColour(rgb: [number, number, number]): MarkerColour {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max < 8) return 'unknown';
  if ((max - min) / max < 0.25) return 'white';
  const d = max - min;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 22 || h >= 330) return 'red';
  if (h >= 32 && h < 75) return 'yellow';
  if (h >= 80 && h < 170) return 'green';
  if (h >= 190 && h < 275) return 'blue';
  return 'unknown';
}

/**
 * Largest value within `radius` places either side, for `count` values of `src` starting at `start`
 * and `step` apart, written to the same places in `dst`. One pass forward and one back over blocks
 * of the window's width (van Herk / Gil-Werman), so the cost doesn't grow with the window.
 */
function slideMax(src: Uint8Array, dst: Uint8Array, start: number, step: number, count: number, radius: number, fwd: Uint8Array, back: Uint8Array) {
  const w = 2 * radius + 1;
  for (let i = 0; i < count; i++) { const v = src[start + i * step]!; fwd[i] = i % w === 0 ? v : Math.max(fwd[i - 1]!, v); }
  for (let i = count - 1; i >= 0; i--) { const v = src[start + i * step]!; back[i] = i === count - 1 || (i + 1) % w === 0 ? v : Math.max(back[i + 1]!, v); }
  for (let i = 0; i < count; i++) {
    const lo = Math.max(0, i - radius), hi = Math.min(count - 1, i + radius);
    // At the ends the window is cut short and may sit inside one block: take only the half that stays inside it.
    dst[start + i * step] = lo === 0 && hi < w - 1 ? fwd[hi]! : Math.floor(lo / w) === Math.floor(hi / w) && hi === count - 1 ? back[lo]! : Math.max(back[lo]!, fwd[hi]!);
  }
}

/** Largest (or, on an inverted picture, smallest) value within `radius` pixels along rows, then along columns. */
function spread(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const rows = new Uint8Array(src.length), out = new Uint8Array(src.length);
  const fwd = new Uint8Array(Math.max(width, height)), back = new Uint8Array(Math.max(width, height));
  for (let y = 0; y < height; y++) slideMax(src, rows, y * width, 1, width, radius, fwd, back);
  for (let x = 0; x < width; x++) slideMax(rows, out, x, width, height, radius, fwd, back);
  return out;
}

/**
 * The picture with everything smaller than the window taken out: walls, windows and a lamp's glow
 * stay, a marker's dot goes. What a pixel has above this is what makes it part of a dot, so a marker
 * in front of a lit wall counts the same as one in front of the dark.
 */
function surroundings(v: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  // Smallest nearby, then largest nearby. "Smallest" is "largest" on the inverted picture.
  const inv = new Uint8Array(v.length);
  for (let i = 0; i < v.length; i++) inv[i] = 255 - v[i]!;
  const low = spread(inv, width, height, radius);
  for (let i = 0; i < low.length; i++) low[i] = 255 - low[i]!;
  return spread(low, width, height, radius);
}

export function findDots(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, opts: FindDotsOptions = {}): Dot[] {
  const n = width * height;
  if (rgba.length < n * 4) throw new Error('picture data is smaller than width × height');
  const minRise = opts.minRise ?? 24, minSize = opts.minSize ?? 2, maxSize = opts.maxSize ?? 0.003 * n, limit = opts.limit ?? 60;
  const v = new Uint8Array(n);
  for (let i = 0; i < n; i++) v[i] = Math.max(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  // The window is wider than any marker's dot: about 2.5% of the picture's long side.
  const radius = Math.max(7, Math.round(0.0125 * Math.max(width, height)));
  const bg = surroundings(v, width, height, radius);
  // How far each pixel stands above its surroundings. A dot needs one pixel at minRise; it then takes
  // in its neighbours down to half of that.
  const rise = new Int16Array(n);
  for (let i = 0; i < n; i++) rise[i] = v[i]! - bg[i]!;
  // Wider or taller than this and it is a line or an edge, not a dot.
  const maxSpan = 4 * radius + 2;
  const low = Math.max(1, minRise / 2), seen = new Uint8Array(n), stack: number[] = [], dots: Dot[] = [];
  for (let start = 0; start < n; start++) {
    if (seen[start] || rise[start]! < low) continue;
    seen[start] = 1; stack.push(start);
    let size = 0, top = 0, peak = 0, sw = 0, sx = 0, sy = 0, burntN = 0, x0 = width, x1 = 0, y0 = height, y1 = 0;
    const all = [0, 0, 0, 0], clean = [0, 0, 0, 0];
    while (stack.length) {
      const i = stack.pop()!, x = i % width, y = (i - x) / width, w = rise[i]!;
      size++; top = Math.max(top, w); peak = Math.max(peak, v[i]!);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      sw += w; sx += w * x; sy += w * y;
      const r = rgba[i * 4]!, g = rgba[i * 4 + 1]!, b = rgba[i * 4 + 2]!;
      const isBurnt = r >= BURNT || g >= BURNT || b >= BURNT;
      if (isBurnt) burntN++;
      for (const s of isBurnt ? [all] : [all, clean]) { s[0]! += r * w; s[1]! += g * w; s[2]! += b * w; s[3]! += w; }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (!seen[j] && rise[j]! >= low) { seen[j] = 1; stack.push(j); }
        }
      }
    }
    if (top < minRise || size < minSize || size > maxSize || x1 - x0 >= maxSpan || y1 - y0 >= maxSpan) continue;
    const s = clean[3]! > 0 ? clean : all;
    const rgb: [number, number, number] = [Math.round(s[0]! / s[3]!), Math.round(s[1]! / s[3]!), Math.round(s[2]! / s[3]!)];
    dots.push({ x: sx / sw, y: sy / sw, size, peak, rgb, colour: classifyColour(rgb), burnt: burntN / size });
  }
  dots.sort((a, b) => b.peak - a.peak || b.size - a.size);
  return dots.slice(0, limit);
}

/** Running mean of same-sized RGBA pictures. */
export class FrameAverager {
  private readonly sum: Float64Array;
  private n = 0;
  constructor(readonly width: number, readonly height: number) { this.sum = new Float64Array(width * height * 4); }
  add(rgba: Uint8Array | Uint8ClampedArray): void {
    if (rgba.length !== this.sum.length) throw new Error('picture size changed while averaging');
    for (let i = 0; i < rgba.length; i++) this.sum[i]! += rgba[i]!;
    this.n++;
  }
  get count(): number { return this.n; }
  result(): Uint8ClampedArray {
    const out = new Uint8ClampedArray(this.sum.length);
    if (this.n) for (let i = 0; i < out.length; i++) out[i] = Math.round(this.sum[i]! / this.n);
    return out;
  }
}
