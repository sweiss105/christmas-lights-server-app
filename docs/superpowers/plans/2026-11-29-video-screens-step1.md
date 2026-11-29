# Video Screens, Step 1 (videos, flat screens, Video effect) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upload videos from the browser, place named flat video screens in 3D, and play videos on the lights with a Video layer that the porch and the 3D preview show in step.

**Architecture:**
- **Engine:** gains screens in the layout, which map every light to a spot (u, v) on the screen and become a `screen:<id>` group. It also gains a shared frame-pack format and reader, a `Video` effect, and per-layer start times. All of this runs identically on the server and in the browser.
- **Server:** stores packs uploaded in chunks, reads frames from disk, tracks and saves start times across stage changes, and adds a live layout preview.
- **Browser:** converts videos to packs with a status tray, gets Videos and Screens panels in Setup, and gets a screen gizmo in the 3D view.

**Tech Stack:** TypeScript monorepo (`packages/engine`, `packages/server` with Fastify, `packages/web` with React 19, three.js, @react-three/fiber/drei), Vitest. New dependency: `jpeg-js` (BSD-3-Clause; confirm the licence in its package.json before adding — the project is EUPL-1.2).

**Spec:** `docs/superpowers/specs/2026-11-29-video-screens-design.md` (sections 1, 2, 3 (flat only), 4, 5 and build-order step 1).

## Global Constraints

- The live render stays at 40 fps with ~1,500 lights (more later). Screen mapping is computed once per layout or screen change, never per frame.
- The Docker image stays lean: `node:22-alpine`, no ffmpeg.
- Conversion works in current Safari, Chrome and Firefox (owner uses Safari on Mac and tablets).
- Video sizes: **Standard** = 128 px on the longest side (default), **High** = 256 px; aspect kept; 30 fps; 10-minute cap per video.
- Uploads go in chunks of at most 8 MiB, so no request nears Cloudflare's 100 MB limit (one code path for every size).
- Video files live in `/data/videos/` and are **not** in backups. The video list, screens and layers are in `show.json`, so they are backed up.
- World axes: x across the house (left → right), y up, z towards the street; metres.
- Timing rules:
  - **Starts the clip over:** Go, a playlist step, the schedule switching on, Restart.
  - **Keeps playing:** Live edits, layout saves and previews, server restarts, other devices.
  - **Blind:** the clip starts when the scene is opened and keeps playing through edits.
- UI copy is plain English for a non-programmer owner, matching the existing app's tone.

## Review Focus

1. **A layer names a video whose file is gone** (deleted, or a restored backup on a fresh server). The layer shows black, the server keeps streaming, and the Video editor says "Video missing". → Task 4 and Task 5 tests.
2. **An upload dies halfway** (tab closed, network drop). No half video appears in the list, and leftover chunks are cleaned up. → Task 5 test.
3. **A screen is deleted, or the layout loses lights, while scenes use it.** Its manual light lists ignore indices past the light count. A deleted screen's layers move to all lights, as a deleted group does. → Task 1 and Task 9 tests.
4. **A portrait (9:16) phone video on a landscape screen.** Stretch, fill and fit each do the right thing, and nothing is mirrored or upside-down. → Task 4 test.
5. **The server restarts mid-video.** The porch resumes at the right frame, not at the start. → Task 6 test.

---

## File Structure

**Engine (`packages/engine/src/`)**
- `screens.ts` (new): `ScreenConfig` types, validation, flat-screen (u, v) mapping and coverage.
- `layout.ts` (modify): `LayoutConfig.screens`, `Layout.screens`, the `screen:<id>` groups, reserved group names.
- `video/pack.ts` (new): the frame-pack container (build and parse).
- `video/media.ts` (new): the `MediaLibrary` and `ByteSource` interfaces, and `PackedVideo` (decode a frame, LRU cache).
- `video/effect.ts` (new): the `video` effect (fit, bilinear sampling, loop and once modes, trims).
- `effects.ts` (modify): `EffectContext`, the `screen` and `video` param types, register `video` in a new `'Video'` category.
- `scene.ts` (modify): per-layer start times, `Engine` options `{ media }`.
- `index.ts` (modify): exports.

**Server (`packages/server/src/`)**
- `videos.ts` (new): video routes, chunked upload, and the file-backed `MediaLibrary`.
- `api.ts` (modify): engine factory with media, start-time handling on every stage change, the restart route, layout preview routes, start times in status.
- `store.ts` (modify): `ShowState.videos`, `ShowState.stageStarts`.

**Web (`packages/web/src/`)**
- `video/convert.ts` (new): browser decoding to a pack.
- `video/uploads.ts` (new): the upload queue (stages, progress, cancel, chunked upload).
- `UploadTray.tsx` (new): the status display.
- `VideosPanel.tsx` (new): Setup → Videos.
- `video/browserMedia.ts` (new): `MediaLibrary` that fetches packs.
- `screenOps.ts` (new): pure layout edits for screens.
- `ScreensPanel.tsx` (new): Setup → Screens.
- `ScreenGizmo.tsx` (new): the screen in the 3D view and its handles.
- `videoStarts.ts` (new): Blind-mode local start times.
- `EditorPanel.tsx`, `SelectPanel.tsx`, `Preview.tsx`, `App.tsx`, `routes.ts`, `api.ts`, `useShow.ts` (modify).

---

### Task 1: Screens in the layout (engine)

**Files:**
- Create: `packages/engine/src/screens.ts`
- Modify: `packages/engine/src/layout.ts`, `packages/engine/src/index.ts`
- Test: `packages/engine/test/screens.test.ts`

**Interfaces:**
- Produces:
```ts
export interface ScreenLights { mode: 'covered' | 'manual'; add?: number[]; remove?: number[] }
export interface ScreenConfig {
  name: string;
  shape: 'flat';
  position: Vec3;          // centre, metres
  rotation: Vec3;          // degrees, applied as three.js Euler 'XYZ' (matches TransformControls)
  size: [number, number];  // width, height in metres, each 0.05..50
  projection: 'projector' | 'straight';
  viewpoint?: Vec3;        // projector eye; required when projection === 'projector'
  lights: ScreenLights;
  feather?: number;        // metres, 0..MAX_FEATHER
}
export interface ScreenMap { u: Float32Array; v: Float32Array; covered: Uint8Array; aspect: number } // u,v NaN where unmapped
export function mapScreen(s: ScreenConfig, positions: Float32Array, mapped: Uint8Array): ScreenMap;
export function screenMembers(s: ScreenConfig, map: ScreenMap, count: number): Uint8Array;
// layout.ts
LayoutConfig.screens?: Record<string, ScreenConfig>;   // key = screen id
Layout.screens: Map<string, ScreenMap>;
// group "screen:<id>" added for each screen; feathered like groups when feather > 0
```

- [ ] **Step 1: Write the failing tests** in `screens.test.ts`. Build a one-run layout whose lights sit at the test positions (`positions` given explicitly on the run), with one screen `s`:

```ts
it('straight: maps a light by its offset in the screen plane', () => {
  // screen centre [0,1,0], size [2,1], no rotation; light at (0.5, 1.25, 0.3)
  expect(map.u[0]).toBeCloseTo(0.75); expect(map.v[0]).toBeCloseTo(0.75); expect(map.covered[0]).toBe(1);
});
it('straight: honours rotation (Euler XYZ degrees)', () => {
  // rotation [0,90,0]; light at (0, 1, -0.5) → u 0.75
});
it('projector: maps along the ray from the viewpoint', () => {
  // viewpoint [0,1,10]; light at (1,1,-10) → u 0.75, v 0.5; light at (0,1,20) (behind the eye) → covered 0, u NaN
});
it('a light outside the frame is not covered', () => { /* u = 1.2 → covered 0 */ });
it('members: covered plus add minus remove; manual uses add only; out-of-range indices ignored', () => {});
it('adds a "screen:<id>" group; rejects saved groups named "screen:…"', () => {});
it('rejects bad screens', () => { /* size ≤ 0, projector without viewpoint, unknown shape, unknown projection */ });
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/engine/test/screens.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `screens.ts`.**
  - Rotation matrix: Euler XYZ, the same as `THREE.Matrix4.makeRotationFromEuler`. Local x = width, local y = height, local +z = facing.
  - **Straight:** `local = Rᵀ(p − position)`; `u = local.x / w + 0.5`; `v = local.y / h + 0.5`.
  - **Projector:** with `n = R·(0,0,1)` and eye `E`: `t = n·(position − E) / n·(p − E)`. If `n·(p − E) = 0` or `t ≤ 0`, the light is unmapped. Otherwise use the hit point `E + t(p − E)`, then do as in straight.
  - Covered means `0 ≤ u ≤ 1` and `0 ≤ v ≤ 1`.
  - Validation throws `LayoutError` with messages like `screen "s" size must be 0.05..50 m`.

- [ ] **Step 4: Wire it into `buildLayout`.**
  - After the runs are built, add `screens` and the `screen:<id>` groups. Reuse `featherWeights` when `feather > 0`.
  - Extend the reserved-name check (`all`, `run:`) with `screen:`.
  - Export from `index.ts`.

- [ ] **Step 5: Run the tests, plus the whole engine suite.** Run: `npx vitest run packages/engine`. Expected: PASS.

- [ ] **Step 6: Commit.** Message: `Engine: flat video screens in the layout, mapped to every light and usable as a group`.

### Task 2: Frame packs and decoding (engine)

**Files:**
- Create: `packages/engine/src/video/pack.ts`, `packages/engine/src/video/media.ts`
- Modify: `packages/engine/package.json` (add `jpeg-js`), `packages/engine/src/index.ts`
- Test: `packages/engine/test/video-pack.test.ts`

**Interfaces:**
- Produces:
```ts
// pack.ts — container: "XVF1" | u32le headerLen | JSON header | (frames+1) × u32le offsets (relative to data start) | concatenated JPEGs
export interface PackHeader { width: number; height: number; fps: number; frames: number }
export const PACK_LIMITS = { maxSide: 256, maxFrames: 10 * 60 * 30, fps: 30 };
export function buildPack(header: PackHeader, jpegs: Uint8Array[]): Uint8Array;
export function readPackIndex(head: Uint8Array): { header: PackHeader; offsets: Uint32Array; dataStart: number }; // throws PackError
export class PackError extends Error {}
// media.ts
export interface ByteSource { readonly size: number; read(offset: number, length: number): Uint8Array }
export interface VideoFrames { readonly header: PackHeader; frame(index: number): Uint8Array | null } // RGB, width*height*3
export interface MediaLibrary { video(id: string): VideoFrames | undefined }
export class PackedVideo implements VideoFrames { constructor(src: ByteSource, cacheFrames?: number /* default 8 */) }
```

- [ ] **Step 1: Write the failing tests.**
  - Build a 2-frame 4×2 pack with JPEGs from `jpeg-js` `encode` (quality 90): frame 0 red, frame 1 blue.
  - `readPackIndex` returns the header and 3 offsets.
  - `PackedVideo.frame(0)` decodes to red within ±12 per channel; `frame(1)` to blue.
  - `frame(2)` and `frame(-1)` return `null`.
  - A truncated pack, a wrong magic, `frames > maxFrames` and `width > 256` each throw `PackError`.
  - Two calls to `frame(0)` read the source only once (count calls with a spy `ByteSource`).

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/engine/test/video-pack.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Add `jpeg-js`. Decode with `decode(bytes, { useTArray: true, formatAsRGBA: false })`.
  - `PackedVideo` reads the index once at construction: header bytes first, then the offsets.
  - A frame is read from `src.read(dataStart + offsets[i], offsets[i+1] - offsets[i])`.
  - The LRU cache holds `cacheFrames` decoded frames.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Engine: video frame packs (JPEG frames with an index) and a frame reader`.

### Task 3: Effect context and per-layer start times (engine)

**Files:**
- Modify: `packages/engine/src/effects.ts`, `packages/engine/src/scene.ts`
- Test: `packages/engine/test/starts.test.ts`

**Interfaces:**
- Consumes: `MediaLibrary` (Task 2).
- Produces:
```ts
// effects.ts
export interface EffectContext { media: MediaLibrary; layerId: string; start(): number } // start: engine time (s) the layer started
EffectDef.create(params: Params, layout: Layout, ctx: EffectContext): RenderFn  // existing effects ignore ctx
export type EffectCategory = … | 'Video';
ParamSpec gains: { key; label; type: 'screen'; default: '' } | { key; label; type: 'video'; default: '' }  // resolveParams: must be a string
// scene.ts
new Engine(layout: Layout, opts?: { media?: MediaLibrary })  // default: a library with no videos
engine.setScene(scene, opts?: { fade?: number; starts?: 'fresh' | 'keep' | Record<string, number> }) // default 'fresh'
engine.layerStarts(): Record<string, number>        // current layers' start times; layers not yet rendered omitted
engine.restartLayers(ids: string[] | undefined, t: number): void // undefined = every layer
```

- [ ] **Step 1: Write the failing tests** with a test effect that renders `t - ctx.start()` as its red channel:
  - `'fresh'`: start = the t of the first `render` after `setScene`.
  - `'keep'`: a layer whose id was on stage keeps its start, and a new id starts at its first render.
  - Record: `setScene(s, { starts: { a: 5 } })`, then `render(7)`: the effect saw `t - start` = 2 (have the test effect record it), and `layerStarts().a === 5`.
  - `restartLayers(['a'], 9)` sets `a` to 9 and leaves `b` alone.
  - During a crossfade, fading-out layers keep their own starts.
  - Changing a layer's params with `'keep'` rebuilds its render function but keeps its start.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/engine/test/starts.test.ts`.

- [ ] **Step 3: Implement.**
  - Each `CompiledLayer` holds `startRef: { t: number | null }`, which `composite` fills on first render.
  - `ctx.start()` reads the ref.
  - Instances are created with `EFFECTS[id].create(params, layout, ctx)`.
  - Update every existing `create` call site and type, then run the full suite.

- [ ] **Step 4: Run all tests and typecheck.** Run: `npx vitest run && npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Engine: layers remember when they started; effects get a context with media and start time`.

### Task 4: The Video effect (engine)

**Files:**
- Create: `packages/engine/src/video/effect.ts`
- Modify: `packages/engine/src/effects.ts` (register it)
- Test: `packages/engine/test/video-effect.test.ts`

**Interfaces:**
- Consumes: `Layout.screens` (Task 1), `MediaLibrary`/`PackedVideo` (Task 2), `EffectContext` (Task 3).
- Produces: effect id `video`, category `'Video'`, with these params:
  - `screen` (`'screen'`, default `''`)
  - `video` (`'video'`, default `''`)
  - `fit`: select `stretch | fill | fit`, default `fill`, labels Stretch / Fill / Fit
  - `playback`: select `loop | hold | black`, default `loop`, labels Loop / Play once, hold last frame / Play once, then dark
  - `speed`: number 0.1..4, step 0.05, default 1
  - `offset`: number 0..600 s, step 0.1, default 0
  - `brightness`: number 0..2, default 1
  - `saturation`: number 0..2, default 1

- [ ] **Step 1: Write the failing tests.** Use a screen `[0,1,0]`, size `[2,1]`, straight, with lights at u = 0.25 and u = 0.75 (v = 0.5). The pack is 2×1 at fps 2: frame 0 has a left red and a right blue pixel; frame 1 is all green. Tolerance is ±0.06 in linear 0..1.
  - At t = start: light u=.25 is red, u=.75 is blue.
  - At t = start + 0.5: green.
  - `loop`: at start + 1.0, red again.
  - `hold`: green.
  - `black`: (0,0,0).
  - `speed` 2: at start + 0.25, green.
  - `offset` 0.5: at start, green.
  - `fit` on a 2:1 video and a 1:1 screen: a light at v = 0.9 is black. `fill`: a light at u = 0.1 samples x = 0.3 of the frame (the sides are cropped: the visible part is x 0.25..0.75).
  - Portrait 1:2 video on a 2:1 screen with `fit`: lights at u = 0.1 are black and nothing is mirrored (the top of the video at v=1 is the top of the screen).
  - **Missing video** (`media.video` returns undefined), unknown screen, and a frame not ready (`null`): all black, no throw.
  - Lights not on the screen (NaN u): black.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/engine/test/video-effect.test.ts`.

- [ ] **Step 3: Implement.**
  - The frame index is `floor(((t - start) * speed + offset) * fps)`.
  - Sample bilinearly at pixel centres: `x = u'·W − 0.5`, `y = (1 − v')·H − 0.5`, clamped to the edges, where u' and v' come after fit.
  - Convert sRGB bytes to linear with the same conversion other colour effects use (check `color.ts`).
  - Apply brightness, then saturation (luma-preserving mix with Rec. 709 luma), then clamp.
  - Precompute per-light u' and v' at `create`.

- [ ] **Step 4: Run the tests and the full engine suite.** Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Engine: Video effect plays a video pack on a screen (fit, loop, speed, offset, trims)`.

### Task 5: Video storage and chunked upload (server)

**Files:**
- Create: `packages/server/src/videos.ts`
- Modify: `packages/server/src/store.ts`, `packages/server/src/api.ts` (register)
- Test: `packages/server/test/videos.test.ts`

**Interfaces:**
- Consumes: `readPackIndex`, `PackedVideo`, `MediaLibrary`, `ByteSource` (Task 2).
- Produces:
```ts
// store.ts
export interface VideoInfo { id: string; name: string; file: string; bytes: number; width: number; height: number; fps: number; frames: number; quality: 'standard' | 'high'; uploadedAt: string }
ShowState.videos?: Record<string, VideoInfo>;
// videos.ts
export function registerVideos(server: FastifyInstance, deps: { state: ShowState; dataDir: string; persist(): Promise<void>; sceneUses(id: string): string[] }): { media: MediaLibrary; sweep(): Promise<void> };
```
- Routes:
  - `GET /api/videos` → `VideoInfo[]`, sorted by name.
  - `POST /api/videos` `{ name, quality, bytes }` → `{ id, chunkBytes: 8388608 }` (400 if `bytes` > 400 MB).
  - `PUT /api/videos/:id/chunks/:n` → raw body ≤ 8 MiB (content type `application/octet-stream`) → `{ received }`.
  - `POST /api/videos/:id/finish` → `VideoInfo` (400 and partial files removed if the assembled pack fails `readPackIndex` or its size ≠ `bytes`).
  - `DELETE /api/videos/:id/upload` → cancel.
  - `PATCH /api/videos/:id` `{ name }`.
  - `DELETE /api/videos/:id` → 409 `{ error, scenes }` when scenes use it, unless `?confirm=1`.
  - `GET /api/videos/:id/pack?v=…` → the pack (immutable cache when `v` is given, like house parts).
- Files:
  - Chunks go to `/data/videos/upload-<id>/<n>`.
  - The final file is `/data/videos/video-<id>.xvf`, written via a `.tmp` file and a rename.
  - `sweep()` deletes upload folders older than 1 hour. Run it at startup and from the existing 1-second `tick`, at most once a minute.
- **Media:** `media.video(id)` opens the file with a `ByteSource` using `fs.openSync`/`readSync`. Cache one `PackedVideo` per id. Return `undefined` if the file is missing.

- [ ] **Step 1: Write the failing tests** with `createApp` and `inject`, using the `makeApp` pattern in `stage-preview.test.ts`. Packs come from `buildPack` + `jpeg-js`.
  - Create, two chunks, finish → listed with correct `frames`/`width`, and the pack downloads byte-identical.
  - Finish with a corrupted chunk → 400, nothing listed, the upload folder is gone.
  - Cancel removes the upload folder.
  - **Abandoned upload:** an upload folder with its time set 2 h back is removed by `sweep()`; a fresh one is kept.
  - Delete in use → 409 listing the scene; with `?confirm=1` → deleted, and the scene still validates and renders black.
  - **Missing file:** delete the `.xvf` on disk, then `media.video(id)` → `undefined`, and `GET /api/frame` still responds.
  - A chunk over 8 MiB → 413.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/server/test/videos.test.ts`.

- [ ] **Step 3: Implement `videos.ts` and register it in `createApp`.**
  - Make one engine factory, `makeEngine(layout) = new Engine(layout, { media })`, and use it for **every** `new Engine(...)` in `api.ts` (lines 64, 190, 249, 330, 531 today).
  - Exclude `/api/videos/*/chunks/*` from the `rev` counter, as `/api/stage/preview` is excluded.

- [ ] **Step 4: Run the tests and the full server suite.** Run: `npx vitest run packages/server`. Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Server: store videos uploaded in chunks; serve and read their frames`.

### Task 6: Start times across stage changes, Restart, and a live layout preview (server)

**Files:**
- Modify: `packages/server/src/api.ts`, `packages/server/src/store.ts`
- Test: `packages/server/test/video-timing.test.ts`

**Interfaces:**
- Consumes: `engine.setScene(…, { starts })`, `layerStarts()`, `restartLayers()` (Task 3).
- Produces:
  - `ShowState.stageStarts?: Record<string, number>`: epoch ms per layer id, saved by `persist()`.
  - `GET /api/status` gains `stage.starts: Record<string, number>` (server effect time, seconds, same units as `/api/clock`) and `layoutPreview: boolean`.
  - `POST /api/stage/restart` `{ layer?: string }` → `{ starts }`.
  - `POST /api/layout/preview` (body `LayoutConfig`) → `{ pixels }`: swaps in an engine for that layout with starts kept; nothing is saved; excluded from `rev`.
  - `DELETE /api/layout/preview` → back to the saved layout, starts kept.
- Start-time behaviour for each existing call site:
  - **Fresh (`'fresh'`):** `go`, `advancePlaylist`, the schedule's scene start (around line 486), `restoreFrom`, `blackout`.
  - **Kept (`'keep'`):** `/api/stage/preview` (both branches), `DELETE /api/stage/preview`, the `PUT /api/scenes/:name?apply=true` Live edit.
  - **Carried to the new engine (record from the old engine's `layerStarts()`):** `PUT /api/layout`, both layout-preview routes, startup (from `stageStarts`, converted epoch → effect time with `t = output.now() + (epoch − Date.now()) / 1000`).
  - `PUT /api/layout` and `POST /api/restore` end any layout preview.

- [ ] **Step 1: Write the failing tests.**
  - After Go, `stage.starts.l` is within 0.2 s of `/api/clock` t once a frame has rendered (call `GET /api/frame` to force a render).
  - A Live preview edit of the same scene leaves `starts.l` unchanged.
  - Go again → `starts.l` increases.
  - `PUT /api/layout` with the same layout → unchanged.
  - Layout preview (move a screen) → unchanged, `layoutPreview` true, `GET /api/layout` still the saved one.
  - `DELETE` the layout preview → saved layout back, starts unchanged.
  - Restart → increases.
  - **Restart resume:** save a state, build a second `createApp` from the saved file 3 s "later" (write `stageStarts` 3 s in the past). Its `stage.starts.l` ≈ its clock t − 3 (±0.3).
  - An invalid layout preview → 400 and the engine is unchanged.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/server/test/video-timing.test.ts`.

- [ ] **Step 3: Implement.**
  - Add one helper inside `createApp`: `stage(scene, opts: { fade?: number; starts: 'fresh' | 'keep' | Record<string, number> })`, wrapping `engine.setScene`.
  - Replace each call site listed above.
  - Keep `layoutPreview: LayoutConfig | null` in memory only.

- [ ] **Step 4: Run all server tests.** Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Server: videos keep playing through Live edits, layout saves and restarts; Restart and live layout preview`.

### Task 7: Converting and uploading in the browser, with the status tray (web)

**Files:**
- Create: `packages/web/src/video/convert.ts`, `packages/web/src/video/uploads.ts`, `packages/web/src/UploadTray.tsx`
- Modify: `packages/web/src/api.ts`, `packages/web/src/App.tsx` (mount the tray), `packages/web/src/styles.css`
- Test: `packages/web/test/uploads.test.ts`

**Interfaces:**
- Consumes: `buildPack`, `PACK_LIMITS` (Task 2); the video routes (Task 5).
- Produces:
```ts
// convert.ts
export function packSize(videoW: number, videoH: number, quality: 'standard' | 'high'): { width: number; height: number } // longest side 128|256, ≥1, rounded
export function frameTimes(durationS: number, fps: number): number[]   // i/fps + 0.5/fps, capped at PACK_LIMITS.maxFrames
export async function convertVideo(file: File, o: { quality: 'standard' | 'high'; signal: AbortSignal; onProgress(f: number): void }): Promise<Uint8Array>
// uploads.ts
export type UploadStage = 'reading' | 'converting' | 'uploading' | 'done' | 'failed' | 'cancelled';
export interface UploadItem { key: string; name: string; stage: UploadStage; progress: number; error?: string }
export class UploadQueue {
  constructor(deps: { convert: typeof convertVideo; api: Pick<typeof api, 'startVideo' | 'putVideoChunk' | 'finishVideo' | 'cancelVideo'> });
  add(file: File, quality: 'standard' | 'high'): string; cancel(key: string): void; dismiss(key: string): void;
  get items(): UploadItem[]; subscribe(fn: () => void): () => void; get busy(): boolean;
}
export const uploads: UploadQueue; // app singleton
```
- **`convertVideo`:**
  - Load the file into a muted `<video playsInline preload="auto">`; read `videoWidth`, `videoHeight` and `duration`.
  - Then, for each time in `frameTimes(duration, 30)`: set `currentTime`, await `seeked`, `drawImage` onto a canvas of `packSize`, and `canvas.toBlob('image/jpeg', 0.85)`.
  - On failure, throw an `Error` with a plain message:
    - "This browser can't play this video file. Try saving it as MP4 (H.264)." when the video fails to load.
    - "Videos can be up to 10 minutes long." when duration > 600 s.
  - Browsers don't report the source frame rate, so 30 fps is used for every video (the decision in Global Constraints).

- [ ] **Step 1: Write the failing tests** for `packSize` and `frameTimes`, and for `UploadQueue` with a fake converter and a fake api:
  - `packSize(1920,1080,'standard')` → `{128, 72}`; `packSize(1080,1920,'high')` → `{144, 256}`.
  - `frameTimes(1, 30).length` → 30; `frameTimes(700, 30).length` → 18000.
  - The stages go reading → converting (progress rises) → uploading (progress by chunk) → done.
  - A 20 MiB pack is sent as 3 chunks.
  - A failure in convert → `failed` with its message.
  - A chunk failure is retried twice, then `failed`, and `cancelVideo` is called.
  - `cancel` during convert aborts the signal → `cancelled`.
  - `busy` is true while any item is reading, converting or uploading.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx vitest run packages/web/test/uploads.test.ts`.

- [ ] **Step 3: Implement.**
  - **`UploadTray`:** fixed to the bottom-right of the app, above the status bar, shown on every page while items exist. One row per upload: name, stage text ("Reading video", "Converting 42%", "Uploading 80%", "Done", or the error), a progress bar, Cancel while running, and a close button when finished.
  - **Leaving the page:** add a `beforeunload` warning while `uploads.busy`.
  - **API client:** add `startVideo`, `putVideoChunk`, `finishVideo`, `cancelVideo`, `listVideos`, `renameVideo`, `deleteVideo(id, confirm)`.

- [ ] **Step 4: Run the tests and typecheck.** Expected: PASS.

- [ ] **Step 5: Commit.** Message: `Web: convert videos in the browser and upload them in chunks, with a status tray`.

### Task 8: Setup → Videos panel (web)

**Files:**
- Create: `packages/web/src/VideosPanel.tsx`
- Modify: `packages/web/src/App.tsx` (rail entry `{ id: 'videos', label: 'Videos', short: 'Videos', icon: 'video' }` + panel), `packages/web/src/routes.ts` (`SetupTool` gains `'videos' | 'screens'`), `packages/web/src/icons.tsx`, `packages/web/src/useShow.ts` (load `videos`)
- Test: `packages/web/test/routes.test.ts` (extend)

**Interfaces:**
- Consumes: `uploads` (Task 7), the video api calls.
- Produces: `show.videos: VideoInfo[]`, refreshed after an upload finishes (subscribe to `uploads`) and on `rev` changes.

- [ ] **Step 1: Extend the routes test** so `#/setup/videos` and `#/setup/screens` parse and round-trip. Run it and see it fail.
- [ ] **Step 2: Build the panel.**
  - An Upload button with a file picker (accept `video/*`) and a Standard/High choice ("Standard — smaller file, plenty for the lights" / "High — more detail when you zoom in").
  - The list: name (click to rename), length m:ss, size MB, Standard/High, and a delete button.
  - Delete asks first. On 409, it shows "Used in: …" and offers "Delete anyway (those layers go dark)".
- [ ] **Step 3: Check.** Run `npx vitest run packages/web && npm run typecheck` → PASS. Commit: `Web: Setup → Videos (upload, rename, delete)`.

### Task 9: Screen editing operations (web, pure)

**Files:**
- Create: `packages/web/src/screenOps.ts`
- Test: `packages/web/test/screenOps.test.ts`

**Interfaces:**
- Consumes: `ScreenConfig`, `LayoutConfig` (Task 1); `SceneConfig`.
- Produces:
```ts
export function addScreen(l: LayoutConfig, name: string, at: { position: Vec3; viewpoint: Vec3 }): { layout: LayoutConfig; id: string } // flat 2×1 m, projector, facing the viewpoint, lights covered
export function updateScreen(l: LayoutConfig, id: string, patch: Partial<ScreenConfig>): LayoutConfig
export function removeScreen(l: LayoutConfig, id: string): LayoutConfig
export function scenesAfterScreenRemoved(scenes: SceneConfig[], id: string): SceneConfig[] // layers on "screen:<id>" → "all"; video layers' screen param → ''
export function addLights(l: LayoutConfig, id: string, pixels: Iterable<number>): LayoutConfig   // into add, out of remove
export function removeLights(l: LayoutConfig, id: string, pixels: Iterable<number>): LayoutConfig // into remove, out of add
export function faceViewpoint(position: Vec3, viewpoint: Vec3): Vec3 // Euler XYZ degrees so the screen's +z points at the viewpoint
```

- [ ] **Step 1: Write the failing tests.**
  - `addScreen` makes a unique id (`screen1`, `screen2`), and `buildLayout` accepts the result.
  - `addLights` then `removeLights` of the same light → it's in `remove` only.
  - `removeScreen` + `scenesAfterScreenRemoved` → layers on `screen:s` become `all`.
  - `faceViewpoint([0,0,0],[0,0,10])` → `[0,0,0]`; `faceViewpoint([0,0,0],[10,0,0])` → `[0,90,0]` (±0.01).
  - **Out-of-range lights:** a layout shrunk below an `add` index still builds (Task 1 ignores it).
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests; they pass.**
- [ ] **Step 5: Commit.** Message: `Web: screen editing operations`.

### Task 10: Setup → Screens panel, live drag, and picking lights (web)

**Files:**
- Create: `packages/web/src/ScreensPanel.tsx`
- Modify: `packages/web/src/App.tsx`, `packages/web/src/api.ts` (`previewLayout`, `endLayoutPreview`, `restartVideo`), `packages/web/src/Preview.tsx` (screen light colours)
- Test: `packages/web/test/screenOps.test.ts` (add `screenLightColors`)

**Interfaces:**
- Consumes: `screenOps` (Task 9), the layout preview routes (Task 6), the App's `selection` state and `SelectionOverlay`.
- Produces:
  - `screenLightColors(layout: Layout, id: string): Float32Array`, an RGB per light: covered = dim white `0.35`, in `add` = green `(0.2,1,0.3)`, in `remove` = red `(1,0.25,0.2)`, others = `0`.
  - Panel props: `{ show, draft, selectedScreen, onSelectScreen, selection, onPickLights(on: boolean), camera: () => { position: Vec3 } }`.

- [ ] **Step 1: Write the failing test for `screenLightColors`.** Run it and see it fail; implement it; it passes.
- [ ] **Step 2: Build the panel.**
  - **List:** add, rename, duplicate, delete. Delete warns with the scenes that use the screen, then saves the layout and the scenes from `scenesAfterScreenRemoved`, as `SelectPanel.deleteGroup` does.
  - **Settings for the selected screen:** Projection (Projector / Straight through), "Use this camera view" (sets `viewpoint` from the camera, and rotation via `faceViewpoint`), position / rotation / size number fields, Lights (Lights it covers / Only lights I pick), soft edge, and a "Preview with" video picker (UI state only, used by Task 12).
  - **Picking lights:** "Pick lights" turns on the box/lasso `SelectionOverlay` in Setup. "Add N selected" and "Remove N selected" call `addLights`/`removeLights`, and the panel shows the counts of added and removed lights with "Clear".
  - **In the Select tool too** (spec §2): `SelectTools` gets a "Screen lights" row (pick a screen, then "Add selected" / "Remove selected"), using the same `addLights`/`removeLights` and saving the layout.
  - All edits go through the existing layout `draft`, with Save/Discard as in the Strings panel.
- [ ] **Step 3: Add live drag.**
  - Show the existing Blind/Live control in Setup's top bar while the Screens tool is open, bound to the same `mode` state as Create.
  - In Live, send the draft with `latestWins(api.previewLayout)` whenever it changes. Call `api.endLayoutPreview()` on leaving Live, leaving the tool, or Discard. Save uses `saveLayout`, which ends the preview on the server.
- [ ] **Step 4: Highlight the lights.** While a screen is selected, Preview colours lights with `screenLightColors` (as its `diagnostic` mode does).
- [ ] **Step 5: Check.** Run `npx vitest run packages/web && npm run typecheck` → PASS. Commit: `Web: Setup → Screens (place, settings, pick lights, Live while dragging)`.

### Task 11: Video layers in the editor and preview (web)

**Files:**
- Create: `packages/web/src/video/browserMedia.ts`, `packages/web/src/videoStarts.ts`
- Modify: `packages/web/src/EditorPanel.tsx`, `packages/web/src/Preview.tsx`, `packages/web/src/App.tsx`, `packages/web/src/sceneColors.ts` (engines get `media`)
- Test: `packages/web/test/videoStarts.test.ts`

**Interfaces:**
- Consumes: `MediaLibrary`, `PackedVideo` (Task 2); `stage.starts` from status, `restartVideo` (Task 6); `show.videos` (Task 8).
- Produces:
```ts
// browserMedia.ts
export const browserMedia: MediaLibrary & { load(info: VideoInfo): void; loaded(id: string): boolean } // fetches /api/videos/:id/pack?v=uploadedAt once, wraps the bytes in PackedVideo
// videoStarts.ts
export function nextStarts(prev: Record<string, number>, layerIds: string[], now: number, reset: boolean): Record<string, number> // reset → all now; else keep known ids, new ids → now, drop gone ids
export function useVideoStarts(sceneName: string | null, layerIds: string[], now: () => number): { starts: Record<string, number>; restart(id?: string): void }
```

- [ ] **Step 1: Write the failing tests for `nextStarts`.**
  - A new scene (reset) → every id is `now`.
  - Same scene + a new layer → the old ids are kept and the new one is `now`.
  - A removed id is dropped.
  - Run them, see them fail, implement, and they pass.
- [ ] **Step 2: Media and engine wiring.** Every web `new Engine(layout)` becomes `new Engine(layout, { media: browserMedia })`. `browserMedia.load` is called for the videos used by the scene on show, and for the gizmo's "Preview with" video.
- [ ] **Step 3: Preview starts.**
  - Preview gets a `starts` prop and calls `engine.setScene(scene, { starts })`.
  - **Live, or Control showing the stage:** `status.stage.starts`.
  - **Blind:** `useVideoStarts(selected, layerIds, clock.now)`.
- [ ] **Step 4: The editor.**
  - **New param types:** `screen` → a dropdown of the layout's screens ("Choose a screen…"); `video` → a dropdown of `show.videos` ("Choose a video…"), with "Video missing" shown in red if the id isn't listed.
  - **Default Lights:** when a screen is chosen and the layer's Lights is `all`, set Lights to `screen:<id>`.
  - **Lights dropdown:** include screens as "Screen: <name>".
  - **Restart video button** on video layers: in Live, or on the stage scene in Control, it calls `api.restartVideo(layerId)`; in Blind it calls the hook's `restart(layerId)`.
- [ ] **Step 5: Check.** Run `npx vitest run && npm run typecheck` → PASS. Commit: `Web: Video layers in the editor; the preview plays videos in step with the porch`.

### Task 12: The screen in the 3D view (web)

**Files:**
- Create: `packages/web/src/ScreenGizmo.tsx`
- Modify: `packages/web/src/Preview.tsx`

**Interfaces:**
- Consumes: the selected screen, the "Preview with" video (`browserMedia`, Task 11), `updateScreen`.
- Produces: `<ScreenGizmo screen={ScreenConfig} frame={VideoFrames | undefined} t={number} onChange={(patch) => void} />`.

- [ ] **Step 1: Implement.**
  - **The screen:** a `planeGeometry(1,1)` scaled to `size`, placed at `position`/`rotation`, using `MeshBasicMaterial` with opacity 0.45, double-sided, `depthWrite` false.
  - **The video on it:** a `DataTexture` updated each frame from `frame.frame(i)` (RGB → RGBA), or a grid outline when no video is chosen.
  - **Handles:** drei `TransformControls` with three modes (move / rotate / resize) from small buttons in the panel. Resize maps the scale to `size` and resets the scale to 1.
  - **Saving a drag:** `onChange` is called on `objectChange`, merged into one undo step per drag (`draft.edit(..., { merge: 'screen-drag' })`, `endGesture` on mouse up).
  - **Projector mode:** draw a small camera marker at `viewpoint`.
  - **Other screens** (spec §5): draw every other screen as an outline at opacity 0.15, with no handles.
- [ ] **Step 2: Check.** Run `npm run typecheck` and the e2e smoke (`npm run e2e`, see `shared-checkout-and-tooling` for the Chromium libs) → PASS. Commit: `Web: video screens in the 3D view with move/rotate/resize handles`.

### Task 13: End-to-end check on the real app

- [ ] **Step 1:** Run `npx vitest run && npm run typecheck && npm run e2e` → all PASS.
- [ ] **Step 2: Deploy** per `deploy-authorization` (check it's idle first).
- [ ] **Step 3: Check on the live site, with output off (no streaming):**
  - Upload a short MP4 (Standard) and watch the tray go through each stage.
  - Make a flat screen over the porch with "Use this camera view".
  - Add a Video layer, then confirm the 3D view plays it and that Restart works.
  - Time a 1-minute conversion in Chrome (Safari is the owner's to check).
- [ ] **Step 4:** Ask the owner before streaming to the porch: Live drag and Go are visible changes to the house.
