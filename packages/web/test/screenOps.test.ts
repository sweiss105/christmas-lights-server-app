import { describe, expect, it } from 'vitest';
import { buildLayout, type LayoutConfig, type SceneConfig, type Vec3 } from '@xmas/engine';
import { addLights, addScreen, faceViewpoint, pickingScreenLights, removeLights, removeScreen, scenesAfterScreenRemoved, screenLightColors, updateScreen } from '../src/screenOps.js';

const layout = (): LayoutConfig => ({
  controllers: [{ id: 'porch', name: 'Porch', host: '10.0.0.5', pixelCount: 50 }],
  runs: [{ id: 'left', name: 'Left', controller: 'porch', start: 0, count: 50, points: [[0, 1, 0], [5, 1, 0]] }],
});
const at = { position: [2, 1, 0] as Vec3, viewpoint: [2, 1, 8] as Vec3 };

describe('screen operations', () => {
  it('adds screens with unique ids, a flat 2x1 projector facing the viewpoint, and the layout still builds', () => {
    const a = addScreen(layout(), 'Porch screen', at);
    expect(a.id).toBe('screen1');
    expect(a.layout.screens!.screen1).toEqual({
      name: 'Porch screen', shape: 'flat', position: [2, 1, 0], rotation: [0, 0, 0], size: [2, 1],
      projection: 'projector', viewpoint: [2, 1, 8], lights: { mode: 'covered' },
    });
    const b = addScreen(a.layout, 'Second', at);
    expect(b.id).toBe('screen2');
    expect(buildLayout(b.layout).screens.size).toBe(2);
  });

  it('updates and removes screens', () => {
    const { layout: l } = addScreen(layout(), 'S', at);
    const u = updateScreen(l, 'screen1', { size: [4, 2] });
    expect(u.screens!.screen1!.size).toEqual([4, 2]);
    expect(l.screens!.screen1!.size).toEqual([2, 1]);
    expect(removeScreen(u, 'screen1').screens).toBeUndefined();
  });

  it('adding then removing a light leaves it in remove only; lists stay sorted and unique', () => {
    let { layout: l } = addScreen(layout(), 'S', at);
    l = addLights(l, 'screen1', [7, 3, 7]);
    expect(l.screens!.screen1!.lights.add).toEqual([3, 7]);
    expect(l.screens!.screen1!.lights.remove).toBeUndefined();
    l = removeLights(l, 'screen1', [3]);
    expect(l.screens!.screen1!.lights).toEqual({ mode: 'covered', add: [7], remove: [3] });
    l = removeLights(l, 'screen1', [3, 1]);
    expect(l.screens!.screen1!.lights.remove).toEqual([1, 3]);
    l = addLights(l, 'screen1', [3, 1]);
    expect(l.screens!.screen1!.lights).toEqual({ mode: 'covered', add: [1, 3, 7] });
  });

  it('clears references in scenes when a screen is removed', () => {
    const scenes: SceneConfig[] = [
      { name: 'A', layers: [{ id: '1', effect: 'solid', group: 'screen:s' }, { id: '2', effect: 'solid' }] },
      { name: 'B', layers: [{ id: '1', effect: 'video', group: 'screen:s', params: { screen: 's', video: 'v' } }, { id: '2', effect: 'video', params: { screen: 'other' } }] },
      { name: 'C', layers: [{ id: '1', effect: 'solid', group: 'all' }] },
    ];
    const out = scenesAfterScreenRemoved(scenes, 's');
    expect(out.map((s) => s.name)).toEqual(['A', 'B', 'C']);
    expect(out[0]!.layers[0]!.group).toBe('all');
    expect(out[1]!.layers[0]).toMatchObject({ group: 'all', params: { screen: '', video: 'v' } });
    expect(out[1]!.layers[1]!.params).toEqual({ screen: 'other' });
    expect(out[2]).toBe(scenes[2]);
    expect(scenes[0]!.layers[0]!.group).toBe('screen:s');
  });

  it('faces the viewpoint', () => {
    const near = (a: Vec3, b: Vec3) => a.forEach((n, i) => expect(n).toBeCloseTo(b[i]!, 2));
    near(faceViewpoint([0, 0, 0], [0, 0, 10]), [0, 0, 0]);
    near(faceViewpoint([0, 0, 0], [10, 0, 0]), [0, 90, 0]);
    // Elevated: rebuild +z from the Euler XYZ angles, as screens.ts does.
    const [a, b] = faceViewpoint([0, 0, 0], [0, 10, 10]).map((d) => (d * Math.PI) / 180) as Vec3;
    const z: Vec3 = [Math.sin(b), -Math.sin(a) * Math.cos(b), Math.cos(a) * Math.cos(b)];
    near(z, [0, Math.SQRT1_2, Math.SQRT1_2]);
    expect(faceViewpoint([0, 0, 0], [0, 10, 10])[2]).toBe(0);
  });

  it('builds when the layout has shrunk below a manual light index', () => {
    let { layout: l } = addScreen(layout(), 'S', at);
    l = addLights(l, 'screen1', [10_000]);
    expect(() => buildLayout(l)).not.toThrow();
  });

  it('colours a screen’s lights: covered dim white, added green, removed red, the rest dark', () => {
    let { layout: l } = addScreen(layout(), 'S', at); // covers x 1..3 m: lights ~10..29
    l = removeLights(addLights(l, 'screen1', [45]), 'screen1', [20]);
    const built = buildLayout(l);
    const c = screenLightColors(built, 'screen1');
    const rgb = (i: number) => [...c.subarray(i * 3, i * 3 + 3)];
    expect(c.length).toBe(built.count * 3);
    rgb(15).forEach((n) => expect(n).toBeCloseTo(0.35));
    [[45, [0.2, 1, 0.3]], [20, [1, 0.25, 0.2]]].forEach(([i, want]) => rgb(i as number).forEach((n, k) => expect(n).toBeCloseTo((want as number[])[k]!)));
    expect(rgb(0)).toEqual([0, 0, 0]);
    // Manual: only the picked lights count, so covered ones aren't lit.
    const manual = screenLightColors(buildLayout(updateScreen(l, 'screen1', { lights: { ...l.screens!.screen1!.lights, mode: 'manual' } })), 'screen1');
    expect([...manual.subarray(15 * 3, 15 * 3 + 3)]).toEqual([0, 0, 0]);
    expect(manual[45 * 3 + 1]).toBeCloseTo(1);
    expect(screenLightColors(built, 'nope').every((n) => n === 0)).toBe(true);
  });

  it('picks lights only while the screen being picked for is selected and still in the layout', () => {
    const { layout: l } = addScreen(layout(), 'S', at);
    expect(pickingScreenLights(true, l, 'screen1')).toBe(true);
    expect(pickingScreenLights(false, l, 'screen1')).toBe(false);
    expect(pickingScreenLights(true, l, null)).toBe(false); // deselected
    expect(pickingScreenLights(true, removeScreen(l, 'screen1'), 'screen1')).toBe(false); // undone, discarded or deleted
    expect(pickingScreenLights(true, null, 'screen1')).toBe(false); // nothing loaded yet
  });
});
