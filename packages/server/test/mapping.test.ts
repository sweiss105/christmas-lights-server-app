import { gzipSync } from 'node:zlib';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildLayout, type LayoutConfig } from '@xmas/engine';
import { codeWord, planMapping, slotMasks, type MappingPlan } from '@xmas/engine/mapping';
import { createApp, type App } from '../src/api.js';
import type { ShowState } from '../src/store.js';
import { fakeDdpReceiver } from './helpers.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const layout = (port = 9): LayoutConfig => ({
  controllers: [{ id: 'a', name: 'A', host: '127.0.0.1', port, pixelCount: 60 }],
  runs: [
    { id: 'r1', controller: 'a', start: 0, count: 30, points: [[0, 1, 0], [3, 1, 0]] },
    { id: 'r2', controller: 'a', start: 35, count: 25, points: [[0, 0, 0], [3, 0, 0]] },
  ],
});

async function makeApp(over: Partial<ShowState> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'xmas-map-'));
  const state: ShowState = {
    layout: layout(),
    scenes: { Red: { name: 'Red', layers: [{ id: 'l', effect: 'solid', params: { color: '#ff0000' } }] } },
    activeScene: 'Red',
    output: { brightness: 0.5, gamma: 1, fps: 40, enabled: false, transition: 0 },
    ...over,
  };
  const app: App = await createApp({ state, statePath: join(dir, 'state.json') });
  cleanups.push(() => app.server.close());
  return { app, dir };
}

/** Pixels lit in a frame (any channel above 0) and the level they're lit at. */
const lit = (frame: Uint8Array) => {
  const on: number[] = [];
  for (let i = 0; i < frame.length / 3; i++) if (frame[i * 3]! > 0) on.push(i);
  return { on, level: on.length ? frame[on[0]! * 3]! : 0 };
};

describe('mapping sequence plan', () => {
  it('lights every k-th pixel of each run per pass and gives each a unique code', () => {
    const l = buildLayout(layout());
    const plan = planMapping(l, { k: 5, passes: 2 });
    expect(plan.passes.map((p) => p.offset)).toEqual([0, 2]);
    expect(plan.passes[0]!.pixels).toEqual([0, 5, 10, 15, 20, 25, 35, 40, 45, 50, 55]);
    expect(plan.passes[1]!.pixels).toEqual([2, 7, 12, 17, 22, 27, 37, 42, 47, 52, 57]);
    expect(plan.bits).toBe(4); // codes 1..11
    const words = plan.passes[0]!.pixels.map((_, i) => codeWord(i + 1, plan.bits));
    expect(new Set(words).size).toBe(words.length);
    // preamble 7 + per pass (2 refs + 2 × (4 bits + parity)) + end
    expect(plan.slots.length).toBe(7 + 2 * (2 + 10) + 1);
    expect(plan.durationMs).toBe(plan.slots.length * 250);
  });

  it('shows each bit as itself and inverted, so every pass pixel is on in exactly one of each pair', () => {
    const l = buildLayout(layout());
    const plan = planMapping(l, { k: 5, passes: 1 });
    const masks = slotMasks(l, plan);
    plan.slots.forEach((s, i) => {
      if (s.kind !== 'bit') return;
      const inv = plan.slots.findIndex((o) => o.kind === 'bit-inv' && o.pass === s.pass && o.bit === s.bit);
      for (const px of plan.passes[s.pass!]!.pixels) expect(masks[i]![px]! + masks[inv]![px]!).toBe(1);
      for (let px = 0; px < l.count; px++) if (!plan.passes[s.pass!]!.pixels.includes(px)) expect(masks[i]![px]! + masks[inv]![px]!).toBe(0);
    });
    // Preamble lights every placed pixel and none of the gap (30..34) between the runs.
    const first = masks[0]!;
    expect(first[0]).toBe(1); expect(first[32]).toBe(0); expect(first[59]).toBe(1);
  });
});

describe('mapping mode on the server', () => {
  it('takes over the output while the sequence plays, then gives the show back', async () => {
    const { app } = await makeApp();
    const res = await app.server.inject({ method: 'POST', url: '/api/mapping/start', payload: { k: 5, passes: 1, holdMs: 200, level: 1, leadMs: 1000 } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { startsAt: number; endsAt: number; plan: MappingPlan; streaming: boolean; active: boolean };
    expect(body.active).toBe(true);
    expect(body.streaming).toBe(false); // the UI warns: nothing reaches the porch until streaming is on
    const l = buildLayout(layout());
    const plan = planMapping(l, { k: 5, passes: 1, holdMs: 200, level: 1 });
    expect(body.plan).toEqual(JSON.parse(JSON.stringify(plan)));

    // During the lead-in the frame is dark (GET /api/frame shows what the porch would be sent).
    expect(lit((await app.server.inject('/api/frame')).rawPayload).on).toEqual([]);

    // Each slot shows its mask, at white × master brightness (0.5 → 128 with gamma 1).
    const masks = slotMasks(l, plan);
    const frame = new Uint8Array(60 * 3);
    for (let s = 0; s < plan.slots.length; s++) {
      frame.fill(9);
      app.output.overlay!(frame, body.startsAt + (s + 0.5) * 0.2);
      const want = [...masks[s]!.keys()].filter((i) => masks[s]![i]);
      const got = lit(frame);
      expect(got.on).toEqual(want);
      if (want.length) expect(got.level).toBe(128);
    }
    // After the end the scene (solid red) shows again.
    frame.fill(0);
    app.output.overlay!(frame, body.endsAt + 0.01);
    expect(frame[0]).toBe(0); // the overlay leaves the frame alone...
    const after = (await app.server.inject('/api/frame')).rawPayload;
    expect([...after.subarray(0, 3)]).toEqual([128, 0, 0]); // ...and the porch is red again
    expect((await app.server.inject('/api/mapping')).json().active).toBe(false);
  });

  it('can be stopped, and rejects bad settings', async () => {
    const { app } = await makeApp();
    await app.server.inject({ method: 'POST', url: '/api/mapping/start', payload: { leadMs: 5000 } });
    expect((await app.server.inject('/api/mapping')).json().active).toBe(true);
    expect((await app.server.inject({ method: 'POST', url: '/api/mapping/stop' })).json().active).toBe(false);
    expect([...(await app.server.inject('/api/frame')).rawPayload.subarray(0, 3)]).toEqual([128, 0, 0]);
    expect((await app.server.inject({ method: 'POST', url: '/api/mapping/start', payload: { leadMs: -1 } })).statusCode).toBe(400);
    expect((await app.server.inject({ method: 'POST', url: '/api/mapping/start', payload: { k: 2, passes: 2, holdMs: 1000, leadMs: 0 } })).statusCode).toBe(200);
  });

  it('streams the slots in order over DDP', async () => {
    const rx = await fakeDdpReceiver(60);
    cleanups.push(rx.close);
    const { app } = await makeApp({ layout: layout(rx.port) });
    app.output.startStreaming();
    const res = (await app.server.inject({ method: 'POST', url: '/api/mapping/start', payload: { k: 5, passes: 1, holdMs: 100, leadMs: 100 } })).json() as { plan: MappingPlan; endsAt: number };
    await new Promise((r) => setTimeout(r, 100 + res.plan.durationMs + 200));
    await app.output.stopStreaming(false);
    await new Promise((r) => setTimeout(r, 50));
    // Collapse the received frames into the run of distinct patterns, ignoring the red show before and after.
    const l = buildLayout(layout(rx.port));
    const masks = slotMasks(l, res.plan);
    const key = (m: ArrayLike<number>) => Array.from(m, (v) => (v ? 1 : 0)).join('');
    const seen: string[] = [];
    for (const f of rx.frames) {
      const d = f.data;
      if (d[0]! > 0 && d[1] === 0) continue; // the red show, before and after
      const k = key(Array.from({ length: 60 }, (_, i) => d[i * 3]!));
      if (seen.at(-1) !== k) seen.push(k);
    }
    const expected: string[] = [];
    for (const m of [new Uint8Array(60), ...masks]) { const k = key(m); if (expected.at(-1) !== k) expected.push(k); }
    expect(seen).toEqual(expected);
  });

  it('keeps the views the phone sends, for solving again later', async () => {
    const { app } = await makeApp();
    const view = { width: 1280, height: 720, params: { k: 10 }, detections: [{ pixel: 3, x: 100.5, y: 200.25, margin: 0.8 }], stats: { blobs: 4 } };
    const saved = (await app.server.inject({ method: 'POST', url: '/api/mapping/views', payload: view })).json();
    expect(saved.id).toMatch(/^v/);
    expect(saved.layoutPixels).toBe(60);
    expect(saved.params.k).toBe(10);
    const list = (await app.server.inject('/api/mapping/views')).json();
    expect(list).toHaveLength(1);
    expect(list[0].detections[0]).toEqual({ pixel: 3, x: 100.5, y: 200.25, margin: 0.8 });
    const withCam = (await app.server.inject({ method: 'POST', url: '/api/mapping/views', payload: { ...view, camera: 'Back Ultra Wide Camera@1' } })).json();
    expect(withCam.camera).toBe('Back Ultra Wide Camera@1');
    await app.server.inject({ method: 'DELETE', url: `/api/mapping/views/${withCam.id}` });
    expect((await app.server.inject({ method: 'POST', url: '/api/mapping/views', payload: { ...view, detections: [{ pixel: 999, x: 1, y: 1 }] } })).statusCode).toBe(400);
    expect((await app.server.inject({ method: 'DELETE', url: `/api/mapping/views/${saved.id}` })).statusCode).toBe(200);
    expect((await app.server.inject('/api/mapping/views')).json()).toEqual([]);
  });

  it('brightness test: holds every k-th light at the chosen level, then gives the show back', async () => {
    const { app } = await makeApp();
    const res = await app.server.inject({ method: 'POST', url: '/api/mapping/preview', payload: { k: 10, level: 0.5, seconds: 5 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().preview.lights).toBeGreaterThan(0);
    const frame = (await app.server.inject('/api/frame')).rawPayload;
    const lit = [...Array(frame.length / 3).keys()].filter((i) => frame[i * 3]! > 0);
    expect(lit.length).toBe(res.json().preview.lights);
    expect(new Set(lit.map((i) => frame[i * 3])).size).toBe(1); // all at one level
    await app.server.inject({ method: 'POST', url: '/api/mapping/stop' });
    expect((await app.server.inject({ method: 'POST', url: '/api/mapping/preview', payload: { seconds: 99 } })).statusCode).toBe(400);
  });

  it('keeps uploaded footage recordings (gzip), the newest few, with safe file names', async () => {
    const { app, dir } = await makeApp();
    const gz = gzipSync(Buffer.from('frames'));
    const post = (label: string, body: Buffer) => app.server.inject({ method: 'POST', url: `/api/mapping/recordings?label=${encodeURIComponent(label)}&view=v1`, headers: { 'content-type': 'application/octet-stream' }, payload: body });
    const res = await post('Spot 1/../x', gz);
    expect(res.statusCode).toBe(200);
    expect(res.json().saved).toMatch(/^[\w-]+_Spot-1-x_v1\.bin\.gz$/);
    expect(await readdir(join(dir, 'mapping-recordings'))).toContain(res.json().saved);
    expect((await post('x', Buffer.from('not gzip at all'))).statusCode).toBe(400);
    for (let i = 0; i < 7; i++) expect((await post(`s${i}`, gz)).statusCode).toBe(200);
    expect((await app.server.inject('/api/mapping/recordings')).json()).toHaveLength(6);
  });

  it('saves a backup on request (before accepting mapped positions)', async () => {
    const { app, dir } = await makeApp();
    const res = await app.server.inject({ method: 'POST', url: '/api/backups', payload: { reason: 'before-mapping' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().file).toMatch(/^before-mapping-.*\.json$/);
    expect(await readdir(join(dir, 'backups'))).toContain(res.json().file);
    expect((await app.server.inject({ method: 'POST', url: '/api/backups', payload: { reason: '../x' } })).statusCode).toBe(400);
  });

  // ---- marker test: dark hold and colour snapshots --------------------------------------------
  const post = (app: App, url: string, payload?: unknown) => app.server.inject({ method: 'POST', url, ...(payload !== undefined && { payload: payload as object }) });
  const firstPixel = async (app: App) => [...(await app.server.inject('/api/frame')).rawPayload.subarray(0, 3)];

  it('dark hold turns every light off and ends by itself', async () => {
    const { app } = await makeApp();
    expect(await firstPixel(app)).toEqual([128, 0, 0]);
    const t0 = app.output.now();
    const res = await post(app, '/api/mapping/dark', { seconds: 20 });
    expect(res.statusCode).toBe(200);
    expect(res.json().dark.until).toBeGreaterThan(t0 + 19.5);
    expect(res.json().dark.until).toBeLessThan(t0 + 21);
    expect(lit((await app.server.inject('/api/frame')).rawPayload).on).toEqual([]);
    // Past its time the hold lets go without anyone asking.
    const frame = new Uint8Array(60 * 3).fill(9);
    app.output.overlay!(frame, res.json().dark.until + 0.01);
    expect(frame[0]).toBe(9);
    expect(await firstPixel(app)).toEqual([128, 0, 0]);
    expect((await post(app, '/api/mapping/dark')).json().dark.until).toBeGreaterThan(app.output.now() + 19); // 20 s by default
  });

  it('dark hold is refused during a sequence, and a sequence or stop ends it', async () => {
    const { app } = await makeApp();
    await post(app, '/api/mapping/start', { leadMs: 5000 });
    const refused = await post(app, '/api/mapping/dark', { seconds: 5 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('a mapping sequence is playing');
    await post(app, '/api/mapping/stop');
    await post(app, '/api/mapping/dark', { seconds: 60 });
    expect((await app.server.inject('/api/mapping')).json().dark).toBeTruthy();
    expect((await post(app, '/api/mapping/start', { k: 5, passes: 1, holdMs: 200, leadMs: 0 })).statusCode).toBe(200);
    expect((await app.server.inject('/api/mapping')).json().dark).toBeFalsy();
    await post(app, '/api/mapping/stop');
    await post(app, '/api/mapping/dark', { seconds: 60 });
    await post(app, '/api/mapping/stop');
    expect(await firstPixel(app)).toEqual([128, 0, 0]);
  });

  it('dark hold: seconds 0 ends it; 61 and -1 are refused', async () => {
    const { app } = await makeApp();
    await post(app, '/api/mapping/dark', { seconds: 30 });
    const off = await post(app, '/api/mapping/dark', { seconds: 0 });
    expect(off.json().dark).toBeNull();
    expect(await firstPixel(app)).toEqual([128, 0, 0]);
    for (const seconds of [61, -1, 'x']) expect((await post(app, '/api/mapping/dark', { seconds })).statusCode).toBe(400);
  });

  it('the brightness test and the dark hold end each other', async () => {
    const { app } = await makeApp();
    await post(app, '/api/mapping/dark', { seconds: 60 });
    await post(app, '/api/mapping/preview', { k: 10, level: 0.5, seconds: 20 });
    expect((await app.server.inject('/api/mapping')).json().dark).toBeNull();
    expect(lit((await app.server.inject('/api/frame')).rawPayload).on.length).toBeGreaterThan(0); // the test lights, not darkness
    await post(app, '/api/mapping/dark', { seconds: 60 });
    expect(lit((await app.server.inject('/api/frame')).rawPayload).on).toEqual([]);
    await post(app, '/api/mapping/dark', { seconds: 0 });
    expect(await firstPixel(app)).toEqual([128, 0, 0]); // the scene, not the brightness test coming back
  });

  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const snap = (app: App, label: string, body: Buffer, type = 'image/jpeg') => app.server.inject({ method: 'POST', url: `/api/mapping/snapshots?label=${encodeURIComponent(label)}`, headers: { 'content-type': type }, payload: body });

  it('a snapshot is saved, listed and read back', async () => {
    const { app, dir } = await makeApp();
    const res = await snap(app, 'Front yard!', JPEG);
    expect(res.statusCode).toBe(200);
    const file = res.json().file as string;
    expect(file).toMatch(/^[\w-]+_Frontyard\.jpg$/);
    expect(await readdir(join(dir, 'mapping-snapshots'))).toEqual([file]);
    const list = (await app.server.inject('/api/mapping/snapshots')).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ file, bytes: JPEG.length, dots: false });
    expect(Number.isNaN(Date.parse(list[0].createdAt))).toBe(false);
    const back = await app.server.inject(`/api/mapping/snapshots/${file}`);
    expect(back.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.compare(back.rawPayload, JPEG)).toBe(0);
    expect((await snap(app, '', JPEG)).json().file).toMatch(/_snapshot\.jpg$/);
  });

  it('dots are saved beside the picture', async () => {
    const { app, dir } = await makeApp();
    const file = (await snap(app, 'a', JPEG)).json().file as string;
    const body = { width: 1280, height: 720, camera: 'Back Triple Camera@0.5', dots: [{ x: 10.5, y: 20, size: 9, peak: 200, rgb: [255, 0, 0], colour: 'red', burnt: 0.2 }] };
    const res = await app.server.inject({ method: 'PUT', url: `/api/mapping/snapshots/${file}/dots`, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ file });
    expect(JSON.parse(await readFile(join(dir, 'mapping-snapshots', `${file}.json`), 'utf8'))).toEqual(body);
    expect((await app.server.inject('/api/mapping/snapshots')).json()[0].dots).toBe(true);
    expect((await app.server.inject({ method: 'PUT', url: '/api/mapping/snapshots/2026-nothing_x.jpg/dots', payload: body })).statusCode).toBe(404);
    expect((await app.server.inject({ method: 'PUT', url: `/api/mapping/snapshots/${file}/dots`, payload: { width: 1280, height: 720, dots: 'no' } })).statusCode).toBe(400);
  });

  it('bad uploads write nothing', async () => {
    const { app, dir } = await makeApp();
    const before = await readFile(join(dir, 'state.json'), 'utf8').catch(() => null);
    expect((await snap(app, 'x', Buffer.from('hello'))).statusCode).toBe(400);
    expect((await snap(app, 'x', Buffer.from('hello'))).json().error).toBe('not a JPEG picture');
    expect((await snap(app, 'x', Buffer.concat([JPEG, Buffer.alloc(8 * 1024 * 1024)]))).statusCode).toBe(413);
    for (const bad of ['..%2Fstate.json', 'state.json', 'a.jpg.json', '.jpg']) {
      expect((await app.server.inject({ method: 'PUT', url: `/api/mapping/snapshots/${bad}/dots`, payload: { width: 1, height: 1, dots: [] } })).statusCode, bad).toBe(400);
      expect((await app.server.inject(`/api/mapping/snapshots/${bad}`)).statusCode, bad).toBe(400);
    }
    expect(await readdir(join(dir, 'mapping-snapshots')).catch(() => [])).toEqual([]);
    expect(await readFile(join(dir, 'state.json'), 'utf8').catch(() => null)).toBe(before);
  });

  it('only the newest 40 snapshots are kept, with their dots', async () => {
    const { app, dir } = await makeApp();
    const files: string[] = [];
    for (let i = 0; i < 42; i++) {
      files.push((await snap(app, `s${String(i).padStart(2, '0')}`, JPEG)).json().file);
      if (i < 2) await app.server.inject({ method: 'PUT', url: `/api/mapping/snapshots/${files[i]}/dots`, payload: { width: 1, height: 1, dots: [] } });
      await new Promise((r) => setTimeout(r, 2)); // file names carry the time to the millisecond
    }
    const list = (await app.server.inject('/api/mapping/snapshots')).json() as { file: string }[];
    expect(list.map((f) => f.file)).toEqual(files.slice(2).reverse());
    expect((await readdir(join(dir, 'mapping-snapshots'))).sort()).toEqual(files.slice(2).sort());
  });
});
