import { describe, expect, it } from 'vitest';
import { FrameAverager, findDots } from '../src/mapping/markers.js';

type P = { x: number; y: number; rgb: [number, number, number]; radius: number; core?: boolean };

/** A dark, slightly noisy picture with a soft dot per entry; `core` burns the middle out to white. */
function picture(w: number, h: number, dots: P[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  let seed = 12345;
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed % 9) - 4; };
  for (let i = 0; i < w * h; i++) { const v = 12 + noise(); out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; out[i * 4 + 3] = 255; }
  for (const d of dots) {
    const r = Math.ceil(d.radius * 3);
    for (let y = Math.max(0, Math.floor(d.y - r)); y <= Math.min(h - 1, Math.ceil(d.y + r)); y++) {
      for (let x = Math.max(0, Math.floor(d.x - r)); x <= Math.min(w - 1, Math.ceil(d.x + r)); x++) {
        const dist = Math.hypot(x - d.x, y - d.y), g = Math.exp(-(dist * dist) / (2 * (d.radius / 2) ** 2)), i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) out[i + c] = Math.max(out[i + c]!, d.core && dist <= d.radius / 2 ? 255 : d.rgb[c]! * g);
      }
    }
  }
  return out;
}

describe('marker dots', () => {
  it('finds each dot at its centre', () => {
    const d = findDots(picture(640, 360, [{ x: 100, y: 80, rgb: [0, 255, 0], radius: 4 }, { x: 500.5, y: 300, rgb: [0, 0, 255], radius: 5 }]), 640, 360);
    expect(d).toHaveLength(2);
    for (const [x, y] of [[100, 80], [500.5, 300]]) expect(d.some((p) => Math.hypot(p.x - x!, p.y - y!) < 0.7)).toBe(true);
  });

  it('names the five marker colours, even with a burnt-out centre', () => {
    const cases = [['red', [255, 30, 20]], ['green', [30, 255, 40]], ['blue', [30, 60, 255]], ['yellow', [255, 210, 20]], ['white', [240, 240, 235]]] as const;
    for (const core of [false, true]) {
      for (const [name, rgb] of cases) {
        const [dot] = findDots(picture(320, 240, [{ x: 160, y: 120, rgb: [...rgb], radius: 6, core }]), 320, 240);
        expect(dot?.colour, `${name} core=${core}`).toBe(name);
        if (core) expect(dot!.burnt).toBeGreaterThan(0.05);
      }
    }
  });

  it('finds a dim dot next to a bright one', () => {
    const d = findDots(picture(640, 360, [{ x: 200, y: 180, rgb: [255, 255, 255], radius: 6 }, { x: 420, y: 180, rgb: [70, 8, 6], radius: 3 }]), 640, 360);
    expect(d.map((p) => p.colour).sort()).toEqual(['red', 'white']);
  });

  it('ignores big bright areas and an empty picture', () => {
    expect(findDots(picture(640, 360, []), 640, 360)).toEqual([]);
    const d = findDots(picture(640, 360, [{ x: 320, y: 180, rgb: [255, 240, 200], radius: 60 }, { x: 60, y: 60, rgb: [0, 255, 0], radius: 4 }]), 640, 360);
    expect(d).toHaveLength(1);
    expect(d[0]!.colour).toBe('green');
  });

  it('works on an upright picture and caps the list, brightest first', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ x: 20 + (i % 8) * 40, y: 20 + Math.floor(i / 8) * 60, rgb: [60 + i * 2, 60 + i * 2, 60 + i * 2] as [number, number, number], radius: 3 }));
    const d = findDots(picture(360, 640, many), 360, 640);
    expect(d).toHaveLength(60);
    expect(d[0]!.peak).toBeGreaterThanOrEqual(d[59]!.peak);
    expect(Math.max(...d.map((p) => p.y))).toBeGreaterThan(360);
  });

  it('averages pictures', () => {
    const a = new FrameAverager(2, 1);
    a.add(new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255]));
    a.add(new Uint8ClampedArray([10, 20, 30, 255, 200, 200, 200, 255]));
    expect(a.count).toBe(2);
    expect([...a.result()]).toEqual([5, 10, 15, 255, 150, 150, 150, 255]);
  });
});
