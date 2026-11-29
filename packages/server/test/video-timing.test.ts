import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api.js';
import type { ShowState } from '../src/store.js';

/** Start times of the clips on stage: kept through Live edits, layout saves and restarts; reset by Go and Restart. */
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const solid = (name: string, color: string) => ({ name, layers: [{ id: 'l', effect: 'solid', params: { color } }] });
const layout = (x = 1) => ({
  controllers: [{ id: 'a', name: 'A', host: '127.0.0.1', port: 9, pixelCount: 10 }],
  runs: [{ id: 'r', controller: 'a', start: 0, count: 10, points: [[0, 0, 0], [x, 0, 0]] }],
});
const baseState = (over: Partial<ShowState> = {}): ShowState => ({
  layout: layout(),
  scenes: { Red: solid('Red', '#ff0000'), Blue: solid('Blue', '#0000ff') },
  activeScene: 'Red',
  output: { brightness: 1, gamma: 1, fps: 40, enabled: false, transition: 0 },
  ...over,
});

async function makeApp(over: Partial<ShowState> = {}, wall = Date.parse('2026-12-21T20:00:00Z'), statePath?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'xmas-timing-'));
  const state = baseState(over);
  const app: App = await createApp({ state, statePath: statePath ?? join(dir, 'state.json'), now: () => wall });
  cleanups.push(() => app.server.close());
  return { app, state, statePath: join(dir, 'state.json') };
}
const status = async (app: App) => (await app.server.inject('/api/status')).json();
const clock = async (app: App) => (await app.server.inject('/api/clock')).json().t as number;
const frame = (app: App) => app.server.inject('/api/frame');
const post = (app: App, url: string, payload?: object) => app.server.inject({ method: 'POST', url, ...(payload && { payload }) });
const startL = async (app: App) => (await status(app)).stage.starts.l as number;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('video start times', () => {
  it('Go starts the layer over; Go again moves the start later', async () => {
    const { app } = await makeApp({ activeScene: null });
    await post(app, '/api/scenes/Red/activate');
    await frame(app);
    const t = await clock(app);
    const first = await startL(app);
    expect(Math.abs(first - t)).toBeLessThan(0.2);
    await sleep(60);
    await post(app, '/api/scenes/Red/activate');
    await frame(app);
    expect(await startL(app)).toBeGreaterThan(first);
  });

  it('a Live preview edit of the same scene leaves the start alone', async () => {
    const { app } = await makeApp();
    await frame(app);
    const first = await startL(app);
    await sleep(60);
    expect((await post(app, '/api/stage/preview', solid('Red', '#00ff00'))).statusCode).toBe(200);
    await frame(app);
    expect(await startL(app)).toBe(first);
    expect((await app.server.inject({ method: 'DELETE', url: '/api/stage/preview' })).statusCode).toBe(200);
    expect(await startL(app)).toBe(first);
  });

  it('a Live save keeps it; saving the same layout keeps it', async () => {
    const { app } = await makeApp();
    await frame(app);
    const first = await startL(app);
    await sleep(30);
    await app.server.inject({ method: 'PUT', url: '/api/scenes/Red', payload: solid('Red', '#00ff00') });
    expect(await startL(app)).toBe(first);
    expect((await app.server.inject({ method: 'PUT', url: '/api/layout', payload: layout() })).statusCode).toBe(200);
    expect(await startL(app)).toBe(first);
  });

  it('a layout preview keeps it, saves nothing, and DELETE brings the saved layout back', async () => {
    const { app } = await makeApp();
    await frame(app);
    const first = await startL(app);
    expect((await app.server.inject({ method: 'POST', url: '/api/layout/preview', payload: layout(5) })).statusCode).toBe(200);
    let s = await status(app);
    expect(s.layoutPreview).toBe(true);
    expect(s.stage.starts.l).toBe(first);
    expect((await app.server.inject('/api/layout')).json()).toEqual(layout());
    const rev = s.rev.n;
    expect((await app.server.inject({ method: 'DELETE', url: '/api/layout/preview' })).statusCode).toBe(200);
    s = await status(app);
    expect(s.layoutPreview).toBe(false);
    expect(s.stage.starts.l).toBe(first);
    expect(s.rev.n).toBe(rev);
  });

  it('an invalid layout preview is a 400 and changes nothing', async () => {
    const { app } = await makeApp();
    await frame(app);
    const first = await startL(app);
    const res = await app.server.inject({ method: 'POST', url: '/api/layout/preview', payload: { controllers: [], runs: [{ id: 'r', controller: 'nope', start: 0, count: 3, points: [] }] } });
    expect(res.statusCode).toBe(400);
    const s = await status(app);
    expect(s.layoutPreview).toBe(false);
    expect(s.pixels).toBe(10);
    expect(s.stage.starts.l).toBe(first);
  });

  it('PUT /api/layout ends a layout preview', async () => {
    const { app } = await makeApp();
    await app.server.inject({ method: 'POST', url: '/api/layout/preview', payload: layout(5) });
    await app.server.inject({ method: 'PUT', url: '/api/layout', payload: layout(2) });
    expect((await status(app)).layoutPreview).toBe(false);
  });

  it('Restart moves the start to now; an unknown layer is a 404', async () => {
    const { app } = await makeApp();
    await frame(app);
    const first = await startL(app);
    await sleep(60);
    const res = await post(app, '/api/stage/restart', { layer: 'l' });
    expect(res.statusCode).toBe(200);
    expect(res.json().starts.l).toBeGreaterThan(first);
    await sleep(30);
    expect((await post(app, '/api/stage/restart', {})).json().starts.l).toBeGreaterThan(res.json().starts.l);
    expect((await post(app, '/api/stage/restart', { layer: 'zzz' })).statusCode).toBe(404);
  });

  it('after a restart the clip carries on from where it was', async () => {
    const wall = Date.parse('2026-12-21T20:00:00Z');
    const { app } = await makeApp({ stageStarts: { l: wall - 3000 } }, wall);
    await frame(app);
    const s = await status(app);
    expect(Math.abs(s.stage.starts.l - ((await clock(app)) - 3))).toBeLessThan(0.3);
  });

  it('saves the start as epoch ms', async () => {
    const wall = Date.parse('2026-12-21T20:00:00Z');
    const { app, state } = await makeApp({ activeScene: null }, wall);
    await post(app, '/api/scenes/Red/activate');
    await frame(app);
    await post(app, '/api/stage/restart', {});
    expect(Math.abs(state.stageStarts!.l! - wall)).toBeLessThan(300);
  });
});
