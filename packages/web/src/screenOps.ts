import type { LayoutConfig, SceneConfig, ScreenConfig, Vec3 } from '@xmas/engine';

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
