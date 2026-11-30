import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLayout, EFFECTS, Engine, type LayoutConfig } from '../src/index.js';

const cfg = (): LayoutConfig => ({
  controllers: [{ id: 'a', name: 'A', host: 'x', pixelCount: 8 }],
  runs: [{ id: 'r', controller: 'a', start: 0, count: 8, points: [[0, 0, 0], [7, 0, 0]] }],
  groups: {},
});

/** Records `t - start` of the latest render per layer id, and how many times it was created. */
let seen: Record<string, number>;
let created: number;

beforeEach(() => {
  seen = {}; created = 0;
  EFFECTS['test-start'] = {
    id: 'test-start', name: 'T', description: '', category: 'Basic',
    params: [{ key: 'v', label: 'v', type: 'number', min: 0, max: 9, default: 0 }],
    create: (_p, _l, ctx) => { created++; return (t, out) => { seen[ctx.layerId] = t - ctx.start(); out.fill(0); }; },
  };
});
afterEach(() => { delete EFFECTS['test-start']; });

const layer = (id: string, v = 0) => ({ id, effect: 'test-start', params: { v } });
const scene = (...ls: ReturnType<typeof layer>[]) => ({ name: 's', layers: ls });
const engine = () => new Engine(buildLayout(cfg()));

describe('layer start times', () => {
  it("'fresh' starts a layer at its first render", () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    expect(e.layerStarts()).toEqual({});
    e.render(4);
    e.render(6);
    expect(seen['a']).toBe(2);
    expect(e.layerStarts()).toEqual({ a: 4 });
  });

  it("'fresh' resets starts but still reuses an unchanged effect instance", () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    e.render(1);
    e.setScene(scene(layer('a')));
    e.render(10);
    expect(created).toBe(1);
    expect(e.layerStarts()).toEqual({ a: 10 });
  });

  it("'keep' keeps the start of ids on stage and starts new ids at first render", () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    e.render(3);
    e.setScene(scene(layer('a'), layer('b')), { starts: 'keep' });
    e.render(8);
    expect(e.layerStarts()).toEqual({ a: 3, b: 8 });
    expect(seen).toEqual({ a: 5, b: 0 });
  });

  it('a record sets the starts it names', () => {
    const e = engine();
    e.setScene(scene(layer('a'), layer('b')), { starts: { a: 5 } });
    e.render(7);
    expect(seen['a']).toBe(2);
    expect(e.layerStarts()).toEqual({ a: 5, b: 7 });
  });

  it('restartLayers restarts the named layers, or all with undefined', () => {
    const e = engine();
    e.setScene(scene(layer('a'), layer('b')));
    e.render(1);
    e.restartLayers(['a'], 9);
    expect(e.layerStarts()).toEqual({ a: 9, b: 1 });
    e.restartLayers(undefined, 12);
    expect(e.layerStarts()).toEqual({ a: 12, b: 12 });
  });

  it('disabled layers have no start', () => {
    const e = engine();
    e.setScene({ name: 's', layers: [{ ...layer('a'), enabled: false }, layer('b')] });
    e.render(2);
    expect(e.layerStarts()).toEqual({ b: 2 });
  });

  it('fading-out layers keep their own starts during a crossfade', () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    e.render(2);
    e.setScene(scene(layer('b')), { fade: 10 });
    e.render(5);
    e.render(7);
    expect(seen).toEqual({ a: 5, b: 2 });
    expect(e.layerStarts()).toEqual({ b: 5 });
  });

  it("changing params with 'keep' rebuilds the effect but keeps the start", () => {
    const e = engine();
    e.setScene(scene(layer('a', 1)));
    e.render(3);
    e.setScene(scene(layer('a', 2)), { starts: 'keep' });
    e.render(6);
    expect(created).toBe(2);
    expect(seen['a']).toBe(3);
  });

  it("a reused effect sees the restart of a 'fresh' setScene", () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    e.render(2);
    e.setScene(scene(layer('a')));
    e.render(10);
    e.render(13);
    expect(created).toBe(1);
    expect(seen['a']).toBe(3);
  });

  it('a reused effect sees restartLayers and a record start', () => {
    const e = engine();
    e.setScene(scene(layer('a')));
    e.render(2);
    e.setScene(scene(layer('a')), { starts: { a: 4 } });
    e.render(6);
    expect(created).toBe(1);
    expect(seen['a']).toBe(2);
    e.restartLayers(['a'], 6);
    e.render(7);
    expect(seen['a']).toBe(1);
  });

  it('with `now`, layers without a wanted start begin at `now` at once', () => {
    const e = engine();
    e.setScene(scene(layer('a')), { now: 4 });
    expect(e.layerStarts()).toEqual({ a: 4 });
    e.render(6);
    expect(seen['a']).toBe(2);
    e.setScene(scene(layer('a'), layer('b')), { starts: 'keep', now: 9 });
    expect(e.layerStarts()).toEqual({ a: 4, b: 9 });
    e.setScene(scene(layer('a'), layer('b')), { starts: { a: 1 }, now: 12 });
    expect(e.layerStarts()).toEqual({ a: 1, b: 12 });
    e.setScene(scene(layer('a')), { now: 20 });
    expect(e.layerStarts()).toEqual({ a: 20 });
  });
});
