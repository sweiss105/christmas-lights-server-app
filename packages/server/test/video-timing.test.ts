import { mkdtemp, readFile } from 'node:fs/promises';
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

async function makeApp(over: Partial<ShowState> = {}, wall: number | (() => number) = Date.parse('2026-12-21T20:00:00Z'), statePath?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'xmas-timing-'));
  const state = baseState(over);
  const app: App = await createApp({ state, statePath: statePath ?? join(dir, 'state.json'), now: typeof wall === 'number' ? () => wall : wall });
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

  /** The saved file has the clip starting at `at` (epoch ms); a new server 3 s later carries on from there. */
  const resumes = async (statePath: string, at: number) => {
    const saved = JSON.parse(await readFile(statePath, 'utf8')) as ShowState;
    expect(Math.abs(saved.stageStarts!.l! - at)).toBeLessThan(300);
    const later = await makeApp(saved, at + 3000);
    const s = await status(later.app);
    expect(Math.abs(s.stage.starts.l - ((await clock(later.app)) - 3))).toBeLessThan(0.3);
  };

  it('Go saves the start straight away (no frame rendered), so a restarted server carries on', async () => {
    const wall = Date.parse('2026-12-21T20:00:00Z');
    const { app, statePath } = await makeApp({ activeScene: null }, wall);
    await post(app, '/api/scenes/Red/activate');
    // Streaming is off, so nothing has rendered: browsers still get the start.
    expect(Math.abs((await startL(app)) - (await clock(app)))).toBeLessThan(0.2);
    await resumes(statePath, wall);
  });

  it('a playlist step saves its start, so a restarted server carries on', async () => {
    let wall = Date.parse('2026-12-21T20:00:00Z');
    const playlists = { Evening: { name: 'Evening', entries: [{ scene: 'Blue', seconds: 60 }, { scene: 'Red', seconds: 60 }], loop: true } };
    const { app, statePath } = await makeApp({ activeScene: null, playlists }, () => wall);
    await post(app, '/api/playlists/Evening/play');
    wall += 61_000;
    await app.tick(); // on to Red
    expect((await status(app)).scene).toBe('Red');
    await resumes(statePath, wall);
  });

  it('the schedule switching on saves its start, so a restarted server carries on', async () => {
    let wall = Date.parse('2026-12-21T20:59:00Z');
    const { app, statePath } = await makeApp({ activeScene: null }, () => wall);
    const nightly = { enabled: true, timezone: 'UTC', on: { kind: 'time', time: '21:00' }, off: { kind: 'time', time: '23:00' }, run: { kind: 'scene', name: 'Red' } };
    expect((await app.server.inject({ method: 'PUT', url: '/api/schedule', payload: nightly })).statusCode).toBe(200);
    wall += 2 * 60_000;
    await app.tick(); // 21:01: on
    await app.output.stopStreaming(false);
    expect((await status(app)).scene).toBe('Red');
    await resumes(statePath, wall);
  });

  it('Blackout then Go starts the clip over, and saves the new start', async () => {
    let wall = Date.parse('2026-12-21T20:00:00Z');
    const { app, state, statePath } = await makeApp({ activeScene: null }, () => wall);
    await post(app, '/api/scenes/Red/activate');
    const first = await startL(app);
    await post(app, '/api/blackout');
    expect(state.stageStarts).toBeUndefined();
    await sleep(60);
    wall += 60_000;
    await post(app, '/api/scenes/Red/activate');
    expect(await startL(app)).toBeGreaterThan(first);
    await resumes(statePath, wall);
  });

  it('a layout preview whose scene no longer fits falls back instead of failing; DELETE always gets out', async () => {
    const { app, state } = await makeApp();
    const withGroup = { ...layout(), groups: { Only: { runs: ['r'] } } };
    expect((await app.server.inject({ method: 'POST', url: '/api/layout/preview', payload: withGroup })).statusCode).toBe(200);
    // While previewing, a scene may use the preview-only group...
    const grouped = { name: 'Grouped', layers: [{ id: 'l', effect: 'solid', group: 'Only', params: { color: '#00ff00' } }] };
    expect((await app.server.inject({ method: 'PUT', url: '/api/scenes/Grouped', payload: grouped })).statusCode).toBe(200);
    expect((await post(app, '/api/scenes/Grouped/activate')).statusCode).toBe(200);
    // ...and leaving the preview must still work.
    const res = await app.server.inject({ method: 'DELETE', url: '/api/layout/preview' });
    expect(res.statusCode).toBe(200);
    const s = await status(app);
    expect(s.layoutPreview).toBe(false);
    expect(s.scene).toBeNull();
    expect(state.layout).toEqual(layout());
  });

  it('a layout preview the stage scene does not fit shows dark but keeps the stage; DELETE brings the scene back', async () => {
    const { app, state, statePath } = await makeApp({ layout: { ...layout(), groups: { Only: { runs: ['r'] } } }, scenes: { G: { name: 'G', layers: [{ id: 'l', effect: 'solid', group: 'Only' }] } }, activeScene: 'G' });
    await post(app, '/api/scenes/G/activate');
    const first = await startL(app);
    const savedBefore = await readFile(statePath, 'utf8');
    const res = await app.server.inject({ method: 'POST', url: '/api/layout/preview', payload: layout() });
    expect(res.statusCode).toBe(200);
    const s = await status(app);
    expect(s.layoutPreview).toBe(true);
    expect(s.scene).toBe('G');
    expect(s.stage.starts.l).toBe(first); // browsers keep G's clock
    expect((await app.server.inject('/api/stage')).json().layers).toEqual([]); // the porch shows dark meanwhile
    expect(await readFile(statePath, 'utf8')).toBe(savedBefore);
    // Something else saved during the preview keeps G (and its start) as what's on stage.
    expect((await app.server.inject({ method: 'PUT', url: '/api/scenes/Other', payload: solid('Other', '#00ff00') })).statusCode).toBe(200);
    const saved = JSON.parse(await readFile(statePath, 'utf8')) as ShowState;
    expect(saved.activeScene).toBe('G');
    expect(saved.stage?.name).toBe('G');
    expect(saved.stageStarts?.l).toBe(state.stageStarts?.l);
    expect(Number.isFinite(saved.stageStarts?.l)).toBe(true);
    expect((await app.server.inject({ method: 'DELETE', url: '/api/layout/preview' })).statusCode).toBe(200);
    const back = (await app.server.inject('/api/stage')).json();
    expect(back.name).toBe('G');
    expect(back.layers.map((l: { id: string }) => l.id)).toEqual(['l']);
    expect(await startL(app)).toBe(first);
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
