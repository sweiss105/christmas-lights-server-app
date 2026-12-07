# Marker mapping, step 1: the /mapping page and the marker test — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A phone page at `/mapping` where the owner turns the strings dark, sees which steady
marker LEDs the camera finds and in what colour, and saves that colour picture to the server.

**Architecture:** A pure dot finder in the engine (colour frame in, dots out). Two small server
additions: hold the lights dark, and keep colour snapshots. A second web entry (`mapping.html`),
served at `/mapping`, that reuses the existing camera code. Nothing in the existing map screen,
decoder or solver changes.

**Tech Stack:** TypeScript, Fastify, React 19, Vite 8 (multi-page build), Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-07-marker-mapping-design.md` ("Order of work", item 1).
This plan is the first of several; the solver, marker list, filming flow and result step get their
own plans.

## Global Constraints

- Node ≥ 22. No new npm dependencies.
- Tests never talk to a real controller: use the test helpers' dummy host (`192.0.2.1`) as the
  other server tests do.
- iPhone Safari is the target browser. Phone first: one column, dark (`#07090f` background), tap
  targets at least 48 px high, usable one-handed.
- Marker colours are exactly `red`, `green`, `blue`, `yellow`, `white`.
- Owner's note: the red and yellow markers are much dimmer than green, blue and white. The finder
  must not need dots to be equally bright.
- UI copy in plain words, no jargon ("dots", "markers", "picture", not "blobs", "frames").
- Commits: `git -c user.name=sweiss105 -c user.email=sweiss105@proton.me commit`, message ending
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Run tests with `npx vitest run <file>` from the repo root (`~/.local/node/bin` on `PATH`).

## Review Focus

1. **The camera can't be opened** (permission refused, no camera, not HTTPS): the page shows the
   reason in words and a Try again button, never a blank screen. → Task 3.
2. **The lights must never stay dark by accident:** the dark hold ends by itself, ends when the page
   is left, and is refused while a mapping sequence plays. → Task 2.
3. **A picture full of other bright things** (porch lamp, lit window, street lamp, nothing at all):
   big areas are ignored, the list is capped, "no dots" is said plainly. → Tasks 1 and 3.
4. **Phone held upright or sideways:** the finder works on any picture shape and reports positions
   in that picture's own pixels. → Task 1.
5. **Bad uploads:** a file name that tries to leave the folder, a body that isn't a JPEG, or one
   over the limit is refused and writes nothing. → Task 2.

---

### Task 1: Find steady dots in a colour picture (engine)

**Files:**
- Create: `packages/engine/src/mapping/markers.ts`
- Modify: `packages/engine/src/mapping/index.ts` (export the new module)
- Test: `packages/engine/test/mapping-markers.test.ts`

**Interfaces:**
- Produces:

```ts
export type MarkerColour = 'red' | 'green' | 'blue' | 'yellow' | 'white' | 'unknown';
export interface Dot {
  /** Centre in picture pixels (0,0 = top left), brightness-weighted. */
  x: number; y: number;
  /** Picture pixels in the dot. */
  size: number;
  /** Brightest channel value in the dot, 0..255. */
  peak: number;
  /** Mean colour of the dot's pixels that are NOT burnt out (no channel ≥ 250); all pixels if none are left. */
  rgb: [number, number, number];
  colour: MarkerColour;
  /** Share of the dot's pixels that are burnt out, 0..1. */
  burnt: number;
}
export interface FindDotsOptions {
  /** How far above its surroundings a pixel's brightest channel must be (default 40). */
  minRise?: number;
  /** Smallest and largest dot, as picture pixels (defaults 2 and 0.0015 × width × height). */
  minSize?: number; maxSize?: number;
  /** Most dots returned, brightest first (default 60). */
  limit?: number;
}
export function classifyColour(rgb: [number, number, number]): MarkerColour;
export function findDots(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, opts?: FindDotsOptions): Dot[];
/** Running mean of same-sized RGBA pictures. */
export class FrameAverager {
  constructor(width: number, height: number);
  add(rgba: Uint8Array | Uint8ClampedArray): void;
  readonly count: number;
  result(): Uint8ClampedArray;
}
```

- [ ] **Step 1: Write the failing tests** in `packages/engine/test/mapping-markers.test.ts`.
  A helper `picture(w, h, dots: { x, y, rgb, radius, core? }[])` paints each dot as a Gaussian of
  `rgb` on a background of value 12 with ±4 deterministic noise; `core: true` forces pixels within
  `radius/2` to 255,255,255 (a burnt-out centre).

```ts
it('finds each dot at its centre', () => {
  const d = findDots(picture(640, 360, [{ x: 100, y: 80, rgb: [0, 255, 0], radius: 4 }, { x: 500.5, y: 300, rgb: [0, 0, 255], radius: 5 }]), 640, 360);
  expect(d).toHaveLength(2);
  for (const [x, y] of [[100, 80], [500.5, 300]]) expect(d.some((p) => Math.hypot(p.x - x, p.y - y) < 0.7)).toBe(true);
});
it('names the five marker colours, even with a burnt-out centre', () => {
  const cases = [['red', [255, 30, 20]], ['green', [30, 255, 40]], ['blue', [30, 60, 255]], ['yellow', [255, 210, 20]], ['white', [240, 240, 235]]] as const;
  for (const core of [false, true]) cases.forEach(([name, rgb], i) => {
    const [dot] = findDots(picture(320, 240, [{ x: 160, y: 120, rgb: [...rgb], radius: 6, core }]), 320, 240);
    expect(dot.colour, `${name} core=${core}`).toBe(name);
    if (core) expect(dot.burnt).toBeGreaterThan(0.05);
  });
});
it('finds a dim dot next to a bright one', () => {
  const d = findDots(picture(640, 360, [{ x: 200, y: 180, rgb: [255, 255, 255], radius: 6 }, { x: 420, y: 180, rgb: [70, 8, 6], radius: 3 }]), 640, 360);
  expect(d.map((p) => p.colour).sort()).toEqual(['red', 'white']);
});
it('ignores big bright areas and an empty picture', () => {
  expect(findDots(picture(640, 360, []), 640, 360)).toEqual([]);
  const d = findDots(picture(640, 360, [{ x: 320, y: 180, rgb: [255, 240, 200], radius: 60 }, { x: 60, y: 60, rgb: [0, 255, 0], radius: 4 }]), 640, 360);
  expect(d).toHaveLength(1); expect(d[0].colour).toBe('green');
});
it('works on an upright picture and caps the list, brightest first', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ x: 20 + (i % 8) * 40, y: 20 + Math.floor(i / 8) * 60, rgb: [60 + i * 2, 60 + i * 2, 60 + i * 2] as [number, number, number], radius: 3 }));
  const d = findDots(picture(360, 640, many), 360, 640);
  expect(d).toHaveLength(60);
  expect(d[0].peak).toBeGreaterThanOrEqual(d[59].peak);
  expect(Math.max(...d.map((p) => p.y))).toBeGreaterThan(360);
});
it('averages pictures', () => {
  const a = new FrameAverager(2, 1);
  a.add(new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255])); a.add(new Uint8ClampedArray([10, 20, 30, 255, 200, 200, 200, 255]));
  expect(a.count).toBe(2); expect([...a.result()]).toEqual([5, 10, 15, 255, 150, 150, 150, 255]);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/engine/test/mapping-markers.test.ts` — expect FAIL (module not found).

- [ ] **Step 3: Implement `markers.ts`** to the signatures above. "Surroundings" for `minRise` is
  a coarse local background (e.g. the median of the brightest channel over 32×32 cells), so a dim
  dot counts against its own neighbourhood, not the whole picture. Dots are 8-connected groups of
  risen pixels. `classifyColour` works on hue and saturation of `rgb`; low saturation is `white`;
  a hue between the named ones is `unknown`.

- [ ] **Step 4: Export** from `packages/engine/src/mapping/index.ts` (`export * from './markers.js';`).

- [ ] **Step 5: Run** the test file again — expect PASS. Run `npx tsc -b` — expect no errors.

- [ ] **Step 6: Commit** `Mapping: find steady marker dots and their colours in a picture`.

---

### Task 2: Hold the lights dark; keep colour snapshots (server)

**Files:**
- Modify: `packages/server/src/mapping.ts`
- Modify: `packages/web/src/api.ts` (client calls only)
- Test: `packages/server/test/mapping.test.ts`

**Interfaces:**
- Consumes: `Dot` from `@xmas/engine/mapping` (Task 1).
- Produces (HTTP):
  - `POST /api/mapping/dark` body `{ seconds?: number }` (0..60, default 20; 0 ends it) →
    `{ ...status, dark: { until: number } | null }`. While it lasts every light is off, taking over
    the output exactly as `/api/mapping/preview` does. `409` "a mapping sequence is playing" if one
    is. `400` outside 0..60. Starting a sequence or a preview ends the dark hold; `/api/mapping/stop`
    ends it too.
  - `POST /api/mapping/snapshots?label=<text>` body: raw `image/jpeg`, limit 8 MB → `{ file }`.
    Saved in `<dataDir>/mapping-snapshots/` as `<ISO time with : and . replaced by ->_<label>.jpg`;
    the label keeps only letters, digits and `-`, at most 40 characters (`snapshot` if empty). A
    body that doesn't start with the JPEG bytes `FF D8` → `400` "not a JPEG picture". Newest 40
    kept (with their `.json`).
  - `PUT /api/mapping/snapshots/:file/dots` body `{ width: number, height: number, camera?: string, dots: Dot[] }`
    → `{ file }`; written as `<file>.json`. `404` if that picture isn't there.
  - `GET /api/mapping/snapshots` → `{ file: string, bytes: number, createdAt: string, dots: boolean }[]`, newest first.
  - `GET /api/mapping/snapshots/:file` → the JPEG.
  - Any `:file` not matching `/^[\w-]+\.jpg$/` → `400` "bad file name".
- Produces (client, in `api.ts`):

```ts
mappingDark: (seconds: number) => call<{ dark: { until: number } | null }>('POST', '/api/mapping/dark', { seconds }),
saveSnapshot: (jpeg: Blob, label: string) => Promise<{ file: string }>,   // raw body, like saveMappingRecording
saveSnapshotDots: (file: string, body: { width: number; height: number; camera?: string; dots: Dot[] }) => call<{ file: string }>('PUT', `/api/mapping/snapshots/${enc(file)}/dots`, body),
```

- [ ] **Step 1: Write the failing tests**, in the style and with the helpers the file already uses
  for `/api/mapping/preview` and `/api/mapping/recordings`:

  - `dark hold turns every light off and ends by itself`: start a scene, `POST dark {seconds: 20}`
    → the next output frame is all zeros and `dark.until` is about now + 20; advance the test
    clock past `until` → the frame is the scene again.
  - `dark hold is refused during a sequence, and a sequence ends it`: start a sequence → `dark` is
    `409`; with a dark hold on, `POST /api/mapping/start` succeeds and `GET /api/mapping` shows no dark hold.
  - `dark hold: seconds 0 ends it; 61 and -1 are refused` (`400`).
  - `a snapshot is saved, listed and read back`: post bytes `FF D8 FF E0 …` with `label=Front yard!`
    → file matches `/^[\w-]+_Frontyard\.jpg$/`, `GET` list has it with `dots: false`, `GET :file` returns the same bytes.
  - `dots are saved beside the picture`: `PUT …/dots` → list shows `dots: true`; for a missing picture `404`.
  - `bad uploads write nothing`: body `hello` → `400`; `PUT /api/mapping/snapshots/..%2Fshow.json/dots` → `400`;
    the snapshots folder is still empty and `show.json` unchanged.
  - `only the newest 40 snapshots are kept`: post 42 → list has 40 and the two oldest files are gone.

- [ ] **Step 2: Run** `npx vitest run packages/server/test/mapping.test.ts` — expect the new tests to FAIL.

- [ ] **Step 3: Implement** in `packages/server/src/mapping.ts`, following the preview hold for
  `dark` and the recordings routes for raw bodies, the folder, and pruning. Add the three client
  calls to `packages/web/src/api.ts`.

- [ ] **Step 4: Run** the test file — expect PASS. Run `npx tsc -b`.

- [ ] **Step 5: Commit** `Mapping: hold the lights dark, keep colour snapshots`.

---

### Task 3: The /mapping page with the marker test (web + route)

**Files:**
- Create: `packages/web/mapping.html` (copy of `index.html`; title `Map lights`; script `/src/mappingPage/main.tsx`)
- Create: `packages/web/src/mappingPage/main.tsx` (mounts `<MappingPage />` in `ErrorBoundary`)
- Create: `packages/web/src/mappingPage/MappingPage.tsx`
- Create: `packages/web/src/mappingPage/trial.ts` (logic without the DOM)
- Create: `packages/web/src/mappingPage/mapping.css`
- Modify: `packages/web/vite.config.ts` (two inputs: `index.html`, `mapping.html`)
- Modify: `packages/server/src/api.ts` (serve the page at `/mapping`)
- Test: `packages/web/test/mappingPage.test.ts`, `packages/server/test/server.test.ts`

**Interfaces:**
- Consumes: `findDots`, `FrameAverager`, `Dot`, `MarkerColour` (Task 1); `api.mappingDark`,
  `api.saveSnapshot`, `api.saveSnapshotDots` (Task 2); existing `openCamera`, `stopCamera`,
  `PROCESS_SIZE` from `../mapping/capture`, `listBackCameras`, `applyBaseControls`, `DEFAULT_CAMERA`
  from `../mapping/cameraControl`.
- Produces, in `trial.ts`:

```ts
/** "5 dots: 2 blue, 1 green, 1 red, 1 white" (colours A–Z, "unknown" last); "No dots found." for none. */
export function describeDots(dots: Dot[]): string;
/** Words for a camera error: NotAllowedError → "The camera is blocked. Allow it for this site in Safari's settings, then try again."; NotFoundError → "No camera found on this device."; anything else → its message. */
export function cameraProblem(e: unknown): string;
/** Longest side scaled to PROCESS_SIZE (never enlarged), both even. */
export function workingSize(videoWidth: number, videoHeight: number): { width: number; height: number };
export const SETTLE_MS = 1500;   // wait after the lights go dark before taking pictures
export const PICTURES = 30;      // pictures averaged
export const DARK_SECONDS = 20;
```

- Server: `GET /mapping` (and `/mapping/`) sends `mapping.html` from the web root with
  `cache-control: no-cache`, registered only when the web root exists. `/api/...` behaviour unchanged.

**The screen** (one column, in this order):

```
Map lights
Marker test
┌────────────────────────────┐
│ camera picture, dots ringed│   ring colour = the dot's colour; grey for unknown
│ and numbered               │
└────────────────────────────┘
Camera: [ 0.5× wide ▾ ]            (back cameras from listBackCameras; widest by default)
[ Lights off, find markers ]       → "Lights off… hold still" while it works
5 dots: 2 blue, 1 green, 1 red, 1 white
1 blue   bright     2 red   dim   …   (one line per dot: number, colour, "bright" if peak ≥ 200, "dim" if < 90, else "medium"; "burnt out" added when burnt > 0.3)
[ Save this picture ]              → "Saved as <file>"
```

Pressing the first button: `api.mappingDark(DARK_SECONDS)`, wait `SETTLE_MS`, average `PICTURES`
video pictures at `workingSize`, `findDots`, show the averaged picture with rings, then
`api.mappingDark(0)`. Leaving the page (`pagehide`, unmount) also sends `mappingDark(0)`. Save posts
the averaged picture as JPEG (quality 0.92) with label `marker-test`, then its dots with the
camera's label. Any failed call shows its message under the buttons and re-enables them.

- [ ] **Step 1: Write the failing tests.**

`packages/web/test/mappingPage.test.ts`:

```ts
const dot = (colour: MarkerColour): Dot => ({ x: 0, y: 0, size: 9, peak: 200, rgb: [0, 0, 0], colour, burnt: 0 });
it('describes what was found', () => {
  expect(describeDots([])).toBe('No dots found.');
  expect(describeDots([dot('red')])).toBe('1 dot: 1 red');
  expect(describeDots(['white', 'blue', 'unknown', 'blue', 'red', 'green'].map((c) => dot(c as MarkerColour)))).toBe('6 dots: 2 blue, 1 green, 1 red, 1 white, 1 unknown');
});
it('puts camera errors in words', () => {
  expect(cameraProblem(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toMatch(/camera is blocked/i);
  expect(cameraProblem(Object.assign(new Error('x'), { name: 'NotFoundError' }))).toBe('No camera found on this device.');
  expect(cameraProblem(new Error('boom'))).toBe('boom');
});
it('sizes the working picture', () => {
  expect(workingSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
  expect(workingSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
  expect(workingSize(640, 480)).toEqual({ width: 640, height: 480 });
});
```

`packages/server/test/server.test.ts`, with a temporary web root holding `index.html` (`<title>Porch Lights</title>`)
and `mapping.html` (`<title>Map lights</title>`):

```ts
it('serves the mapping page at /mapping', async () => {
  for (const url of ['/mapping', '/mapping/']) {
    const r = await server.inject({ method: 'GET', url });
    expect(r.statusCode).toBe(200); expect(r.body).toContain('Map lights'); expect(r.headers['cache-control']).toBe('no-cache');
  }
  expect((await server.inject({ method: 'GET', url: '/api/nope' })).statusCode).toBe(404);
});
```

- [ ] **Step 2: Run** both test files — expect FAIL.

- [ ] **Step 3: Implement** `trial.ts`, the route, the Vite inputs, then the page and its CSS to
  the screen above. The page shows `cameraProblem(e)` and a `Try again` button when the camera
  can't be opened.

- [ ] **Step 4: Run** `npx vitest run`, `npm run typecheck`, `npm run build:web` — all pass, and
  `packages/web/dist/mapping.html` exists.

- [ ] **Step 5: Add to `scripts/e2e-smoke.mjs`** one check at phone size: open `/mapping`, expect
  the heading `Map lights` and the button `Lights off, find markers`. Run `npm run e2e` if a
  Playwright install is available (see the script's header); otherwise say so in the task report.

- [ ] **Step 6: Commit** `Mapping: its own phone page at /mapping, with a marker test`.

---

## After this plan

Deploy, then the owner sets out a few markers at night, opens `xmas.weiss-audio.com/mapping`,
presses "Lights off, find markers" from two or three spots and saves each picture. The saved
pictures and dots (`data/mapping-snapshots/`) show how well this phone reads the markers' colours
and how dim the red and yellow ones are; that sets the thresholds for the later plans.
