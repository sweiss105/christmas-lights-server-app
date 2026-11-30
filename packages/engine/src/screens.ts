/** Video screens: flat rectangles in space that every light is mapped onto (u, v in 0..1 across the frame). */

import { LayoutError, MAX_FEATHER, type Vec3 } from './layout.js';

export interface ScreenLights {
  mode: 'covered' | 'manual';
  /** Light indices added to the screen (all of them, in manual mode). Out-of-range indices are ignored. */
  add?: number[];
  /** Light indices taken off the covered set. Out-of-range indices are ignored. */
  remove?: number[];
}

export interface ScreenConfig {
  name: string;
  shape: 'flat';
  /** Centre, metres. */
  position: Vec3;
  /** Degrees, applied as three.js Euler 'XYZ' (matches TransformControls). */
  rotation: Vec3;
  /** Width, height in metres, each MIN_SCREEN_SIZE..MAX_SCREEN_SIZE. */
  size: [number, number];
  projection: 'projector' | 'straight';
  /** Projector eye, metres; required when projection is 'projector'. */
  viewpoint?: Vec3;
  lights: ScreenLights;
  /** Soft edge in metres around the screen's lights, as for groups. */
  feather?: number;
}

export interface ScreenMap {
  /** Per light, 0..1 across the screen's width when covered. NaN where unmapped. */
  u: Float32Array;
  /** Per light, 0..1 up the screen's height when covered. NaN where unmapped. */
  v: Float32Array;
  /** 1 where the light falls inside the frame. */
  covered: Uint8Array;
  /** Width / height. */
  aspect: number;
}

export const MIN_SCREEN_SIZE = 0.05;
export const MAX_SCREEN_SIZE = 50;

const finite3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

export function checkScreen(id: string, s: ScreenConfig): void {
  const bad = (what: string) => new LayoutError(`screen "${id}" ${what}`);
  if (s.shape !== 'flat') throw bad('shape must be "flat"');
  if (s.projection !== 'projector' && s.projection !== 'straight') throw bad('projection must be "projector" or "straight"');
  if (!finite3(s.position)) throw bad('needs a position of three numbers');
  if (!finite3(s.rotation)) throw bad('needs a rotation of three numbers');
  const ok = (n: unknown) => typeof n === 'number' && n >= MIN_SCREEN_SIZE && n <= MAX_SCREEN_SIZE;
  if (!Array.isArray(s.size) || s.size.length !== 2 || !ok(s.size[0]) || !ok(s.size[1])) throw bad(`size must be ${MIN_SCREEN_SIZE}..${MAX_SCREEN_SIZE} m`);
  if (s.projection === 'projector' && !finite3(s.viewpoint)) throw bad('needs a viewpoint when projected');
  if (!s.lights || (s.lights.mode !== 'covered' && s.lights.mode !== 'manual')) throw bad('lights mode must be "covered" or "manual"');
  const feather = s.feather ?? 0;
  if (!(Number.isFinite(feather) && feather >= 0 && feather <= MAX_FEATHER)) throw bad(`feather must be 0..${MAX_FEATHER} m`);
}

/** Rotation matrix for three.js Euler 'XYZ' (R = Rx · Ry · Rz), row-major. */
function rotationMatrix(deg: Vec3): number[] {
  const [a, b, c] = deg.map((d) => (d * Math.PI) / 180) as Vec3;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [
    cb * cc, -cb * sc, sb,
    ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb,
    sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb,
  ];
}

/** Map every placed light onto the screen. Computed once when the layout is built, never per frame. */
export function mapScreen(s: ScreenConfig, positions: Float32Array, mapped: Uint8Array): ScreenMap {
  const n = mapped.length;
  const u = new Float32Array(n).fill(NaN);
  const v = new Float32Array(n).fill(NaN);
  const covered = new Uint8Array(n);
  const R = rotationMatrix(s.rotation);
  const [px, py, pz] = s.position;
  const [w, h] = s.size;
  const normal: Vec3 = [R[2]!, R[5]!, R[8]!]; // R · (0, 0, 1)
  const eye = s.projection === 'projector' ? s.viewpoint! : null;
  const dotN = (x: number, y: number, z: number) => normal[0] * x + normal[1] * y + normal[2] * z;
  for (let i = 0; i < n; i++) {
    if (!mapped[i]) continue;
    let x = positions[i * 3]!, y = positions[i * 3 + 1]!, z = positions[i * 3 + 2]!;
    if (eye) {
      const den = dotN(x - eye[0], y - eye[1], z - eye[2]);
      if (den === 0) continue;
      const t = dotN(px - eye[0], py - eye[1], pz - eye[2]) / den;
      if (!(t > 0)) continue;
      x = eye[0] + t * (x - eye[0]); y = eye[1] + t * (y - eye[1]); z = eye[2] + t * (z - eye[2]);
    }
    const dx = x - px, dy = y - py, dz = z - pz;
    // Rᵀ · d: local x and y are the columns' dot products.
    const lx = R[0]! * dx + R[3]! * dy + R[6]! * dz;
    const ly = R[1]! * dx + R[4]! * dy + R[7]! * dz;
    const uu = lx / w + 0.5, vv = ly / h + 0.5;
    u[i] = uu; v[i] = vv;
    if (uu >= 0 && uu <= 1 && vv >= 0 && vv <= 1) covered[i] = 1;
  }
  return { u, v, covered, aspect: w / h };
}

/** The lights on the screen: those it covers (unless manual) plus `add`, minus `remove`. */
export function screenMembers(s: ScreenConfig, map: ScreenMap, count: number): Uint8Array {
  const m = new Uint8Array(count);
  if (s.lights.mode === 'covered') for (let i = 0; i < count; i++) m[i] = map.covered[i] ?? 0;
  for (const i of s.lights.add ?? []) if (Number.isInteger(i) && i >= 0 && i < count) m[i] = 1;
  for (const i of s.lights.remove ?? []) if (Number.isInteger(i) && i >= 0 && i < count) m[i] = 0;
  return m;
}
