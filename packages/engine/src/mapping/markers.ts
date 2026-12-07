/**
 * Camera mapping, markers: finding small steady lights (battery LEDs set out as markers) in a colour
 * picture taken while every string is dark.
 *
 * A dot is a small group of pixels clearly brighter than their own neighbourhood, so a dim red LED
 * counts next to a bright white one, and a lit window or a lamp's glow (a big area) is left out.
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
  /** How far above its surroundings a pixel's brightest channel must be (default 40). */
  minRise?: number;
  /** Smallest and largest dot, as picture pixels (defaults 2 and 0.003 × width × height). */
  minSize?: number;
  maxSize?: number;
  /** Most dots returned, brightest first (default 60). */
  limit?: number;
}

const CELL = 32;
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

/** Per cell of CELL×CELL pixels: the median brightness, then the lowest of the cell and its neighbours. */
function background(v: Uint8Array, width: number, height: number): { cols: number; bg: Uint8Array } {
  const cols = Math.ceil(width / CELL), rows = Math.ceil(height / CELL);
  const med = new Uint8Array(cols * rows), hist = new Uint32Array(256);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      hist.fill(0);
      let n = 0;
      for (let y = cy * CELL; y < Math.min(height, (cy + 1) * CELL); y++) for (let x = cx * CELL; x < Math.min(width, (cx + 1) * CELL); x++) { hist[v[y * width + x]!]!++; n++; }
      let acc = 0, m = 0;
      while (m < 255 && (acc += hist[m]!) * 2 < n) m++;
      med[cy * cols + cx] = m;
    }
  }
  const bg = new Uint8Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let lo = 255;
      for (let y = Math.max(0, cy - 1); y <= Math.min(rows - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(cols - 1, cx + 1); x++) lo = Math.min(lo, med[y * cols + x]!);
      bg[cy * cols + cx] = lo;
    }
  }
  return { cols, bg };
}

export function findDots(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, opts: FindDotsOptions = {}): Dot[] {
  const n = width * height;
  if (rgba.length < n * 4) throw new Error('picture data is smaller than width × height');
  const minRise = opts.minRise ?? 40, minSize = opts.minSize ?? 2, maxSize = opts.maxSize ?? 0.003 * n, limit = opts.limit ?? 60;
  const v = new Uint8Array(n);
  for (let i = 0; i < n; i++) v[i] = Math.max(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  const { cols, bg } = background(v, width, height);
  // How far each pixel stands above its surroundings. A dot needs one pixel at minRise; it then takes
  // in its neighbours down to half of that, so the specks at the edge of a big glow don't count.
  const rise = new Int16Array(n);
  for (let y = 0; y < height; y++) { const row = Math.floor(y / CELL) * cols; for (let x = 0; x < width; x++) rise[y * width + x] = v[y * width + x]! - bg[row + Math.floor(x / CELL)]!; }
  const low = minRise / 2, seen = new Uint8Array(n), stack: number[] = [], dots: Dot[] = [];
  for (let start = 0; start < n; start++) {
    if (seen[start] || rise[start]! < low) continue;
    seen[start] = 1; stack.push(start);
    let size = 0, top = 0, peak = 0, sw = 0, sx = 0, sy = 0, burntN = 0;
    const all = [0, 0, 0, 0], clean = [0, 0, 0, 0];
    while (stack.length) {
      const i = stack.pop()!, x = i % width, y = (i - x) / width, w = rise[i]!;
      size++; top = Math.max(top, w); peak = Math.max(peak, v[i]!);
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
    if (top < minRise || size < minSize || size > maxSize) continue;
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
