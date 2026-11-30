import { describe, expect, it } from 'vitest';
import { buildLayout, LayoutError, type LayoutConfig, type ScreenConfig, type Vec3 } from '../src/index.js';

const screen = (over: Partial<ScreenConfig> = {}): ScreenConfig => ({
  name: 'S', shape: 'flat', position: [0, 1, 0], rotation: [0, 0, 0], size: [2, 1],
  projection: 'straight', lights: { mode: 'covered' }, ...over,
});
const cfg = (positions: Vec3[], s: ScreenConfig = screen(), groups?: LayoutConfig['groups']): LayoutConfig => ({
  controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: positions.length }],
  runs: [{ id: 'r', controller: 'c', start: 0, count: positions.length, positions }],
  screens: { s },
  groups,
});

describe('screens in the layout', () => {
  it('straight: maps a light by its offset in the screen plane', () => {
    const map = buildLayout(cfg([[0.5, 1.25, 0.3]])).screens.get('s')!;
    expect(map.u[0]).toBeCloseTo(0.75);
    expect(map.v[0]).toBeCloseTo(0.75);
    expect(map.covered[0]).toBe(1);
    expect(map.aspect).toBeCloseTo(2);
  });

  it('straight: honours rotation (Euler XYZ degrees)', () => {
    const map = buildLayout(cfg([[0, 1, -0.5]], screen({ rotation: [0, 90, 0] }))).screens.get('s')!;
    expect(map.u[0]).toBeCloseTo(0.75);
    expect(map.v[0]).toBeCloseTo(0.5);
  });

  it('projector: maps along the ray from the viewpoint', () => {
    const map = buildLayout(cfg([[1, 1, -10], [0, 1, 20]], screen({ projection: 'projector', viewpoint: [0, 1, 10] }))).screens.get('s')!;
    expect(map.u[0]).toBeCloseTo(0.75);
    expect(map.v[0]).toBeCloseTo(0.5);
    expect(map.covered[0]).toBe(1);
    expect(map.covered[1]).toBe(0);
    expect(map.u[1]).toBeNaN();
    expect(map.v[1]).toBeNaN();
  });

  it('a light outside the frame is not covered; an unplaced light is unmapped', () => {
    const l = buildLayout({
      controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: 3 }],
      runs: [{ id: 'r', controller: 'c', start: 0, count: 2, positions: [[1.4, 1, 0], [0, 1, 0]] }],
      screens: { s: screen() },
    });
    const map = l.screens.get('s')!;
    expect(map.u[0]).toBeCloseTo(1.2);
    expect(map.covered[0]).toBe(0);
    expect(map.covered[1]).toBe(1);
    expect(map.covered[2]).toBe(0);
    expect(map.u[2]).toBeNaN();
  });

  it('members: covered plus add minus remove; manual uses add only; out-of-range indices ignored', () => {
    const pts: Vec3[] = [[0, 1, 0], [0.5, 1, 0], [5, 1, 0], [6, 1, 0]];
    const members = (lights: ScreenConfig['lights']) => Array.from(buildLayout(cfg(pts, screen({ lights }))).groups.get('screen:s')!);
    expect(members({ mode: 'covered' })).toEqual([1, 1, 0, 0]);
    expect(members({ mode: 'covered', add: [2, 99, -1], remove: [0] })).toEqual([0, 1, 1, 0]);
    expect(members({ mode: 'manual', add: [3, 0, 99] })).toEqual([1, 0, 0, 1]);
    expect(members({ mode: 'manual' })).toEqual([0, 0, 0, 0]);
  });

  it('feathers the screen group like other groups', () => {
    const l = buildLayout(cfg([[0, 1, 0], [1.5, 1, 0], [9, 1, 0]], screen({ feather: 2 })));
    const w = l.groupWeights.get('screen:s')!;
    expect(w[0]).toBe(1);
    expect(w[1]).toBeGreaterThan(0);
    expect(w[1]).toBeLessThan(1);
    expect(w[2]).toBe(0);
  });

  it('adds a "screen:<id>" group; rejects saved groups named "screen:…"', () => {
    expect(buildLayout(cfg([[0, 1, 0]])).groups.has('screen:s')).toBe(true);
    expect(() => buildLayout(cfg([[0, 1, 0]], screen(), { 'screen:s': { pixels: [0] } }))).toThrow(LayoutError);
  });

  it('rejects bad screens', () => {
    const bad = (s: unknown) => () => buildLayout(cfg([[0, 1, 0]], s as ScreenConfig));
    expect(bad(screen({ size: [0, 1] }))).toThrow(/size must be 0.05..50 m/);
    expect(bad(screen({ size: [1, 51] }))).toThrow(LayoutError);
    expect(bad(screen({ projection: 'projector' }))).toThrow(/viewpoint/);
    expect(bad({ ...screen(), shape: 'curved' })).toThrow(/shape/);
    expect(bad({ ...screen(), projection: 'fisheye' })).toThrow(/projection/);
    expect(bad(screen({ feather: -1 }))).toThrow(/feather/);
  });
});
