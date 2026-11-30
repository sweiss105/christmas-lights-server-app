import type { Layout, LayoutConfig, SceneConfig, ScreenConfig, Vec3 } from '@xmas/engine';

/** Pure screen edits for the layout editor. Each returns a new value. */

/** Euler 'XYZ' degrees (no roll) that turn a screen's +z towards the viewpoint. */
export function faceViewpoint(position: Vec3, viewpoint: Vec3): Vec3 {
  const dx = viewpoint[0] - position[0], dy = viewpoint[1] - position[1], dz = viewpoint[2] - position[2];
  const len = Math.hypot(dx, dy, dz);
  if (len === 0) return [0, 0, 0];
  // +z of Rx(a)·Ry(b) is (sin b, -sin a · cos b, cos a · cos b).
  const b = Math.asin(Math.max(-1, Math.min(1, dx / len)));
  const a = Math.atan2(-dy, dz);
  const deg = (r: number) => r * 180 / Math.PI + 0; // + 0 turns -0 into 0
  return [deg(a), deg(b), 0];
}

/** A new flat 2 x 1 m projected screen at `at.position`, facing the viewpoint, covering whatever lights it spans. */
export function addScreen(l: LayoutConfig, name: string, at: { position: Vec3; viewpoint: Vec3 }): { layout: LayoutConfig; id: string } {
  let n = 1;
  while (l.screens?.[`screen${n}`]) n++;
  const id = `screen${n}`;
  const screen: ScreenConfig = {
    name, shape: 'flat', position: at.position, rotation: faceViewpoint(at.position, at.viewpoint),
    size: [2, 1], projection: 'projector', viewpoint: at.viewpoint, lights: { mode: 'covered' },
  };
  return { layout: { ...l, screens: { ...l.screens, [id]: screen } }, id };
}

export function updateScreen(l: LayoutConfig, id: string, patch: Partial<ScreenConfig>): LayoutConfig {
  const s = l.screens?.[id];
  if (!s) return l;
  return { ...l, screens: { ...l.screens, [id]: { ...s, ...patch } } };
}

export function removeScreen(l: LayoutConfig, id: string): LayoutConfig {
  if (!l.screens?.[id]) return l;
  const { [id]: _gone, ...rest } = l.screens;
  const { screens: _old, ...others } = l;
  return Object.keys(rest).length ? { ...others, screens: rest } : others;
}

/**
 * Scenes with the removed screen's references cleared: layers on "screen:<id>" go to "all", video layers
 * pointing at the screen lose it. Same list and order; unchanged scenes are the same objects.
 */
export function scenesAfterScreenRemoved(scenes: SceneConfig[], id: string): SceneConfig[] {
  return scenes.map((scene) => {
    let changed = false;
    const layers = scene.layers.map((layer) => {
      let next = layer;
      if (layer.group === `screen:${id}`) next = { ...next, group: 'all' };
      if (layer.effect === 'video' && layer.params?.screen === id) next = { ...next, params: { ...next.params, screen: '' } };
      if (next !== layer) changed = true;
      return next;
    });
    return changed ? { ...scene, layers } : scene;
  });
}

const sortedUnique = (xs: Iterable<number>) => [...new Set(xs)].sort((a, b) => a - b);

/** Set one of the screen's light lists; an empty list is left out. */
const withLists = (l: LayoutConfig, id: string, add: number[], remove: number[]): LayoutConfig => {
  const s = l.screens?.[id];
  if (!s) return l;
  const { add: _a, remove: _r, ...lights } = s.lights;
  return updateScreen(l, id, { lights: { ...lights, ...(add.length && { add }), ...(remove.length && { remove }) } });
};

/** Put lights on the screen: into `add`, out of `remove`. */
export function addLights(l: LayoutConfig, id: string, pixels: Iterable<number>): LayoutConfig {
  const s = l.screens?.[id];
  if (!s) return l;
  const px = new Set(pixels);
  return withLists(l, id, sortedUnique([...(s.lights.add ?? []), ...px]), sortedUnique((s.lights.remove ?? []).filter((i) => !px.has(i))));
}

/** Take lights off the screen: into `remove`, out of `add`. */
export function removeLights(l: LayoutConfig, id: string, pixels: Iterable<number>): LayoutConfig {
  const s = l.screens?.[id];
  if (!s) return l;
  const px = new Set(pixels);
  return withLists(l, id, sortedUnique((s.lights.add ?? []).filter((i) => !px.has(i))), sortedUnique([...(s.lights.remove ?? []), ...px]));
}

/**
 * Colours that show a screen's lights in the 3D view, RGB per light: the lights it covers dim white,
 * lights added by hand green, lights taken off by hand red, the rest dark. Covered lights only count
 * in "Lights it covers" mode.
 */
export function screenLightColors(layout: Layout, id: string): Float32Array {
  const out = new Float32Array(layout.count * 3);
  const s = layout.config.screens?.[id];
  const map = layout.screens.get(id);
  if (!s || !map) return out;
  const paint = (i: number, r: number, g: number, b: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= layout.count) return;
    out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = b;
  };
  if (s.lights.mode === 'covered') for (let i = 0; i < layout.count; i++) if (map.covered[i]) paint(i, 0.35, 0.35, 0.35);
  for (const i of s.lights.add ?? []) paint(i, 0.2, 1, 0.3);
  for (const i of s.lights.remove ?? []) paint(i, 1, 0.25, 0.2);
  return out;
}

/**
 * Whether picking lights for a screen is on: only while that screen is selected and still in the
 * layout. Deselecting it, or Undo, Discard or Delete taking it away, can't leave the pick overlay
 * over the 3D view with no screen to pick for.
 */
export function pickingScreenLights(on: boolean, layout: LayoutConfig | null, id: string | null): boolean {
  return on && id !== null && !!layout?.screens?.[id];
}
