import { clamp01, hsv } from '../color.js';
import type { EffectDef, Params, RenderFn } from '../effects.js';
import type { Layout } from '../layout.js';
import type { VideoFrames } from './media.js';

const str = (p: Params, k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');
const num = (p: Params, k: string) => p[k] as number;

/** Where on the video (0..1, v up) each light samples, after fit. NaN = black (off the screen or in a bar). */
function samplePositions(layout: Layout, screenId: string, fit: string, videoAspect: number): { u: Float32Array; v: Float32Array } | null {
  const map = layout.screens.get(screenId);
  if (!map) return null;
  const as = map.aspect, av = videoAspect;
  // Scale (about the centre) from screen coordinates to video coordinates.
  let ku = 1, kv = 1;
  if (fit === 'fill') { ku = Math.min(1, as / av); kv = Math.min(1, av / as); }
  else if (fit === 'fit') { ku = Math.max(1, as / av); kv = Math.max(1, av / as); }
  const n = layout.count;
  const u = new Float32Array(n), v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const su = (map.u[i] ?? NaN), sv = (map.v[i] ?? NaN);
    let uu = (su - 0.5) * ku + 0.5, vv = (sv - 0.5) * kv + 0.5;
    if (fit === 'fit' && (uu < 0 || uu > 1 || vv < 0 || vv > 1)) { uu = NaN; vv = NaN; }
    u[i] = uu; v[i] = vv; // NaN stays NaN
  }
  return { u, v };
}

/** Turn a colour (0..1) round the colour wheel by `turn` (1 = all the way round), keeping its saturation and brightness. */
function shiftHue(r: number, g: number, b: number, turn: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return [r, g, b]; // grey: no hue to turn
  const h = max === r ? ((g - b) / d) / 6 : max === g ? ((b - r) / d + 2) / 6 : ((r - g) / d + 4) / 6;
  return hsv(h + turn, d / max, max);
}

export const videoEffect: EffectDef = {
  id: 'video', category: 'Video', name: 'Video', description: 'Plays a video on a screen: each light shows the part of the picture it sits in front of.',
  params: [
    { key: 'screen', label: 'Screen', type: 'screen', default: '' },
    { key: 'video', label: 'Video', type: 'video', default: '' },
    { key: 'fit', label: 'Fit', type: 'select', options: ['stretch', 'fill', 'fit'], default: 'fill', labels: { stretch: 'Stretch', fill: 'Fill', fit: 'Fit' } },
    {
      key: 'playback', label: 'Playback', type: 'select', options: ['loop', 'hold', 'black'], default: 'loop',
      labels: { loop: 'Loop', hold: 'Play once, hold last frame', black: 'Play once, then dark' },
    },
    { key: 'speed', label: 'Speed', type: 'number', min: 0.1, max: 4, step: 0.05, default: 1 },
    { key: 'offset', label: 'Start offset (s)', type: 'number', min: 0, max: 600, step: 0.1, default: 0 },
    { key: 'brightness', label: 'Brightness', type: 'number', min: 0, max: 2, step: 0.05, default: 1 },
    { key: 'saturation', label: 'Saturation', type: 'number', min: 0, max: 2, step: 0.05, default: 1 },
    /** Turns every colour round the colour wheel (red → green at +120°); greys, white and black stay as they are. */
    { key: 'hue', label: 'Hue shift (°)', type: 'number', min: -180, max: 180, step: 1, default: 0 },
  ],
  create(p, layout, ctx): RenderFn {
    const screenId = str(p, 'screen'), videoId = str(p, 'video'), fit = str(p, 'fit') || 'fill', playback = str(p, 'playback') || 'loop';
    const speed = num(p, 'speed'), offset = num(p, 'offset'), bright = num(p, 'brightness'), sat = num(p, 'saturation'), hueTurn = num(p, 'hue') / 360;
    const n = layout.count;

    // Found on first use (the video may not be there at create time); per-light sample coordinates are then fixed.
    let video: VideoFrames | undefined;
    let sx: Float32Array | null = null, sy: Float32Array | null = null; // pixel coordinates, NaN = black

    const setup = (): boolean => {
      if (!video) video = videoId ? ctx.media.video(videoId) : undefined;
      if (!video) return false;
      if (!sx) {
        const { width: w, height: h } = video.header;
        const pos = samplePositions(layout, screenId, fit, w / h);
        if (!pos) return false;
        sx = new Float32Array(n); sy = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          sx[i] = Math.min(w - 1, Math.max(0, pos.u[i]! * w - 0.5));
          sy[i] = Math.min(h - 1, Math.max(0, (1 - pos.v[i]!) * h - 0.5));
        }
      }
      return true;
    };

    return (t, out) => {
      out.fill(0);
      if (!setup() || !video || !sx || !sy) return;
      const { width: w, height: h, fps, frames } = video.header;
      let idx = Math.floor(((t - ctx.start()) * speed + offset) * fps);
      if (idx < 0) idx = 0;
      if (playback === 'loop') idx %= frames;
      else if (idx >= frames) { if (playback === 'black') return; idx = frames - 1; }
      let px: Uint8Array | null;
      try { px = video.frame(idx); } catch { return; }
      if (!px) return;

      for (let i = 0; i < n; i++) {
        const x = sx[i]!, y = sy[i]!;
        if (x !== x || y !== y) continue; // NaN: off the screen or in a bar
        const x0 = Math.floor(x), y0 = Math.floor(y);
        const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
        const fx = x - x0, fy = y - y0;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const a = (y0 * w + x0) * 3, b = (y0 * w + x1) * 3, c = (y1 * w + x0) * 3, d = (y1 * w + x1) * 3;
        let r = 0, g = 0, bl = 0;
        for (let k = 0; k < 3; k++) {
          const val = (w00 * px[a + k]! + w10 * px[b + k]! + w01 * px[c + k]! + w11 * px[d + k]!) * (1 / 255);
          if (k === 0) r = val; else if (k === 1) g = val; else bl = val;
        }
        r *= bright; g *= bright; bl *= bright;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        r = clamp01(luma + (r - luma) * sat); g = clamp01(luma + (g - luma) * sat); bl = clamp01(luma + (bl - luma) * sat);
        if (hueTurn !== 0) [r, g, bl] = shiftHue(r, g, bl, hueTurn);
        out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = bl;
      }
    };
  },
};
