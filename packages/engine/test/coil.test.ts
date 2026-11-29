import { describe, expect, it } from 'vitest';
import { buildLayout, LayoutError, type LayoutConfig } from '../src/index.js';

const cfg = (coil: unknown, points: [number, number, number][] = [[0, 1, 0], [2, 1, 0]], count = 200): LayoutConfig => ({
  controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: count }],
  runs: [{ id: 'r', controller: 'c', start: 0, count, points, coil } as LayoutConfig['runs'][number]],
});
const pos = (l: ReturnType<typeof buildLayout>, i: number) => [l.positions[i * 3]!, l.positions[i * 3 + 1]!, l.positions[i * 3 + 2]!];

describe('coiled runs (lights wound around a rail)', () => {
  it('winds the lights round the path at the given radius, keeping them along it', () => {
    const l = buildLayout(cfg({ radius: 0.05, pitch: 0.25 }));
    let ys = [] as number[];
    for (let i = 0; i < 200; i++) {
      const [x, y, z] = pos(l, i);
      expect(Math.hypot(y - 1, z)).toBeCloseTo(0.05, 3); // on the coil's surface
      expect(x).toBeGreaterThanOrEqual(-1e-6); expect(x).toBeLessThanOrEqual(2 + 1e-6);
      ys.push(y);
    }
    expect(Math.max(...ys)).toBeCloseTo(1.05, 2);
    expect(Math.min(...ys)).toBeCloseTo(0.95, 2);
    expect(pos(l, 0)[0]).toBeCloseTo(0, 5);
    expect(pos(l, 199)[0]).toBeCloseTo(2, 5);
  });

  it('makes a whole number of turns per segment, about one per pitch', () => {
    // 2 m at 0.25 m pitch = 8 turns: the height crosses the rail's middle going up 8 times.
    const l = buildLayout(cfg({ radius: 0.05, pitch: 0.25 }, undefined, 800));
    let ups = 0;
    for (let i = 1; i < 800; i++) if (pos(l, i - 1)[1]! < 1 && pos(l, i)[1]! >= 1) ups++;
    expect(ups).toBe(8);
  });

  it('leaves skipped segments straight (e.g. down a post)', () => {
    const l = buildLayout(cfg({ radius: 0.05, pitch: 0.25, skip: [1] }, [[0, 1, 0], [1, 1, 0], [1, 0, 0]], 300));
    for (let i = 0; i < 300; i++) {
      const [x, y, z] = pos(l, i);
      if (y < 0.9) { expect(x).toBeCloseTo(1, 5); expect(z).toBeCloseTo(0, 5); }
    }
  });

  it('works on vertical and sloping segments', () => {
    const l = buildLayout(cfg({ radius: 0.04, pitch: 0.2 }, [[0, 0, 0], [0, 1, 0], [0, 1.5, 1]], 300));
    for (let i = 0; i < 300; i++) expect(pos(l, i).every(Number.isFinite)).toBe(true);
  });

  it('winds crossed segments the other way, so a string down a post and back up makes X\'s', () => {
    // Down a 1 m post and back up it, 2 turns each way, 97 lights: light i going down and light 96 - i coming up are at the same height.
    const post = (coil: object) => buildLayout(cfg({ radius: 0.1, pitch: 0.5, ...coil }, [[0, 1, 0], [0, 0, 0], [0, 1, 0]], 97));
    const same = post({}), crossed = post({ cross: [1] });
    const gap = (l: ReturnType<typeof buildLayout>, i: number) => { const a = pos(l, i), b = pos(l, 96 - i); return Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!); };
    expect(gap(same, 10)).toBeCloseTo(0, 5); // without it the way back up lies on top of the way down
    expect(gap(crossed, 6)).toBeCloseTo(0.2, 2); // with it, a quarter turn in, the passes are on opposite sides of the post...
    expect(gap(crossed, 24)).toBeCloseTo(0, 5); // ...and cross where they meet (every half turn)
    for (let i = 0; i < 97; i++) { const [x, , z] = pos(crossed, i); expect(Math.hypot(x!, z!)).toBeCloseTo(0.1, 3); }
    pos(crossed, 96).forEach((v, k) => expect(v).toBeCloseTo(pos(same, 96)[k]!, 5)); // and still end where the path does
  });

  it('rejects nonsense', () => {
    expect(() => buildLayout(cfg({ radius: -1, pitch: 0.2 }))).toThrow(LayoutError);
    expect(() => buildLayout(cfg({ radius: 0.05, pitch: 0 }))).toThrow(LayoutError);
    expect(() => buildLayout(cfg({ radius: 2, pitch: 0.2 }))).toThrow(LayoutError);
  });
});
