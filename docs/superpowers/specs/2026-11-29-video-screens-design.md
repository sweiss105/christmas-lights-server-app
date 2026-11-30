# Video screens — design

Date: 2026-11-29. Status: draft for the owner's review (owner's answers to the review questions included).

## Intent

The owner wants to play video files on the house lights. A video shouldn't just be smeared flat
across the front of the house. It should be placed in 3D on a **video screen** that can be moved,
rotated, scaled and stretched, and that can **wrap around objects**: a cylinder around the big tree
trunk, a tube along the stair handrail, a rounded box over each bush and the mailbox. Several screens
can play at once, each on its own set of lights.

Lights for the bushes, tree trunk, mailbox and stair handrail are coming. The porch (railings, roof
edge and four X-wrapped posts, 1,500 lights on one controller) is lit now.

## Goals

- Upload a video from the browser and see a **status display** while it converts and uploads.
  The tab is busy for a minute or two on long clips, so the owner must be able to see that it's
  working, how far along it is, and when it's done or failed.
- **Screens are named, reusable objects saved with the layout** (like groups): line one up once and
  use it in any scene. Moving a screen moves it in every scene that uses it.
- Screen **shapes**: flat, cylinder, tube along a path, rounded box (see Shapes).
- Each screen has **its own list of lights**. It starts from "the lights this screen covers"
  (worked out from the shape) and the owner can **add or remove lights by hand**. Owner requirement:
  manual control must always be possible, not only the automatic list.
- A **Video** layer effect: pick a screen and a video. It works with the layer features that exist
  today (Lights, blend, opacity, brush paint, scenes, playlists, schedule, Blind/Live/Go).
- The 3D preview and the real lights show **the same frame at the same time**.

## Non-goals (for now)

- Sound, or syncing to music.
- Animating a screen's position over time (keyframes).
- Showing recognisable pictures. With ~1,500 lights on lines and coils it can't; colour, motion and
  big simple shapes read well. The owner understands this, including that a thin coiled rail shows
  mostly the "round" direction of the video.
- Live video sources (camera, screen capture, streams).

## Anti-goals (would make it a failure even if it "works")

- The preview and the house drifting out of step, so Blind/Go shows something different from the porch.
- Uploads that silently hang or fail with no feedback.
- Making the live show stutter. The server renders 1,500 lights at 40 fps today and must keep doing so.
- A screen setup that has to be redone per scene.

## How things work today (what this builds on)

- **Layout** (`packages/engine/src/layout.ts`): controllers, runs (polylines in metres, optional coil
  with `skip`/`cross` segments) and named **groups** (runs and/or explicit global pixel indices, with
  optional soft `feather`). World axes: x across the house (left → right), y up, z towards the street.
- **Scenes** (`packages/engine/src/scene.ts`): a stack of layers. Each layer has an effect, params,
  `group` (the Lights dropdown), opacity, blend (normal/add/multiply/screen/max/mask/mask-invert) and
  optional brush `paint` (per-light weights, global pixel index, base64).
- **Effects** (`effects.ts`): `create(params, layout) → render(t, out)`, a synchronous function of time.
  2D effects place lights on a fixed front-view square (`fx/mapping.ts`, `Map2D`: x across, y up).
- **The engine runs in two places**: on the server (it streams DDP to the WLED controllers) and in the
  browser (`Preview.tsx` makes its own `Engine` for the 3D view and swatches). Both must give the
  same result.
- **House model**: GLB parts uploaded to `/data` (up to 150 MB, `house-<id>.glb`). The model the owner
  uses has named parts: `tree_trunk`, `bushes`, `mailbox`, `mailbox_post`, `handrail`, `porch_posts`, ...
- **Select tool**: box, lasso, brush, string and rule selection of lights, saved as groups.
- **Backups**: daily copies of `show.json` (layout, scenes, ...). Uploaded model files are not in them.
- **Access**: xmas.weiss-audio.com goes through a Cloudflare tunnel with Access. Cloudflare's Free and Pro
  plans reject request bodies over 100 MB.

## Approaches considered

1. **The browser converts the video at upload (chosen).** The browser decodes the file and makes a
   small, low-resolution **frame pack**, then uploads only that. The server and the preview both play
   the same pack, so they stay in step. It gets round Cloudflare's 100 MB limit, because only the
   small pack is uploaded. The cost is that the tab is busy while converting, hence the status display.
2. **Upload the original and convert on the server with ffmpeg.** The result and playback are the same,
   with no browser work. But phone videos often exceed the 100 MB limit, and ffmpeg makes the Docker
   image much bigger.
3. **Play the original file live.** The server decodes it in real time and the preview plays its own
   `<video>`. Any length or quality works, but the preview and the lights drift apart, seeking is hard,
   and the server does decode work for the whole show.

The owner picked 1.

## Design

### 1. Videos: upload, conversion, storage

- **Where:** a Videos list (in Setup, next to the house model) with upload, rename and delete. Each
  entry shows its name, length, size and a small preview.
- **Conversion in the browser:** decode the file, scale each frame down, and write a frame pack.
  - **Size, chosen at upload (owner decided):** **Standard**, 128 px on the longest side (the
    default), or **High**, 256 px, for zooming in on part of a video or a large screen with dense
    lights. The aspect is kept. 512 was considered and left out: it costs 16 times Standard's size
    and no visible gain at this light density, and unpacking it would load the live show.
  - Frame rate: the source's, capped at 30 fps (my call).
  - Approximate sizes per minute at 16:9 and 30 fps:

    | Size | Uncompressed | Compressed (estimate) |
    |---|---|---|
    | Standard 128 × 72 | ~50 MB | ~6–10 MB |
    | High 256 × 144 | ~200 MB | ~20–30 MB |

  - So the pack must be compressed. The method is left to the builder. The requirement is that the
    server and the browser can both read any frame by its number quickly, without decoding the whole
    file, and that the server keeps 40 fps with several High videos playing at once (it may need to
    unpack frames as it plays rather than hold whole videos in memory).
- **Status display (owner requirement):** a visible progress panel or toast for each upload.
  - It shows the stages ("Reading video", "Converting n%", "Uploading n%", "Done", or a clear error),
    and Cancel.
  - It stays visible if the owner switches panels.
  - Navigating away mid-conversion should warn first.
- **Upload size:** Standard packs stay under 100 MB for about 10 minutes of video; High passes it
  after about 3–5 minutes.
  If a pack would be bigger than about 90 MB, upload it in pieces so Cloudflare never refuses it.
  Set an overall cap (my call: 10 minutes per video) and say so in the UI.
- **Storage:** files in `/data/videos/`, with their list (id, name, frames, fps, size, aspect, upload
  time) in `show.json`. Like the house model, the video files are **not** in the daily backups (they're
  large), but the list and every screen and layer setting are. A restored backup that names a missing
  video plays black on those layers and says so.
- **Deleting a video in use:** warn and list the scenes that use it, as group deletion does today.

### 2. Screens (saved with the layout)

A new `screens` list in the layout config, beside `groups`. Each screen has:

- `id`, `name`.
- `shape` and its settings (see Shapes).
- **Placement:** position, rotation and size in metres.
- **Lights:**
  - `mode`: `covered` (automatic) or `manual`.
  - `add`: global pixel indices added by hand.
  - `remove`: global pixel indices removed by hand.
  - In `covered` mode, the screen's lights are the covered lights, plus `add`, minus `remove`.
    Hand edits are kept when the screen moves.
  - In `manual` mode, only `add` counts.
  - "Covered" means within a distance of the shape's surface (a per-screen setting, default 15 cm).
    For a flat screen it means inside the frame when seen along its projection.
- An optional soft edge in metres, like group `feather`.

A screen's lights behave like a group: they appear in a layer's Lights dropdown as
"Screen: Front porch". In the Select tool, the selection can be added to or removed from a screen's
lights.

### 3. Shapes and how each light finds its spot in the video

Every shape turns a light's 3D position into a spot (u, v) on the video, both 0..1. Lights that land
outside 0..1 are dark, apart from the soft edge.

| Shape | For | Mapping |
|---|---|---|
| **Flat** | house front, porch, roof edge | A rectangle. **Projector** mode (default): a viewpoint, by default "this camera view", and each light takes the spot a projector there would put on it. **Straight-through** mode: the spot straight along the rectangle's facing direction. |
| **Cylinder** | tree trunk, mailbox post | u = angle round the axis, v = height along it. |
| **Tube along a path** | stair handrail, garlands | A path of points, like a run's. u = angle round the path, v = distance along it. It follows bends and slopes. |
| **Rounded box** | bushes, mailbox | A box with a **roundness** setting: 0 gives sharp corners (mailbox), more gives a soft blocky bush, full gives an oval column or dome. The sides wrap like a label, with u spread **by distance round the outline** so the picture doesn't bunch at the corners. The top is included: v runs up the sides and on over the top, and the video's top edge closes in to the centre of the top, like a dome's lines of latitude (owner agreed). This is what lets a fully rounded box stand in for a dome. |

Settings for the round shapes: the **seam angle** (where the video's left and right edges meet, turned
to face away from the street), the **wrap amount** (all the way round or only the street-facing part),
and offset and scale along each direction.

A separate dome shape was discussed. I dropped it as my call: a fully rounded box covers it. It can
be added later if bushes need it.

### 4. The Video layer effect

A new effect in a new "Video" category. Its settings:

- screen and video
- fit: stretch / fill / fit
- loop / play once (then hold the last frame or go dark)
- speed
- start offset
- brightness and saturation trims

A new layer's Lights defaults to the chosen screen's lights. Overlapping screens combine through layer
order and blend, as layers do today. Two screens can show the same or different videos.

**Timing (owner decided).** Every other effect is a pure function of the one shared server clock
(`/api/clock`, see `fx/sim.ts`). Video is the first thing with a real start point, so the **server
keeps a start time for each video layer** and publishes it, and the preview uses it.

- **Starts the clip over:** Go, a new playlist step, the schedule switching the show on, and a new
  **Restart video** button (on the layer, and as a quick action while the scene is on the porch).
- **Keeps it playing** (same start time):
  - Live edits to the layer: sliders, opacity, Lights, paint. Today `Engine.setScene` rebuilds a
    layer when its params change; video layers must keep their start time across that.
  - Saving the layout, e.g. after nudging a screen. `PUT /api/layout` builds a new engine today;
    start times carry over to it.
  - A server restart. Start times are kept in terms of the shared clock and saved, so a restart
    resumes at the right frame.
  - Opening the app on another device. The browser's engine joins at the frame the porch is on.
- **Blind:** the video starts when the scene is opened in the editor and keeps playing through edits.
  The same Restart button starts it over. Nothing on the porch changes.

The engine needs a way to have a video's frames available to the synchronous render function, on both
the server and in the browser. How frames are loaded and cached is left to the builder. Until a
video's frames are ready, its layer shows black, not an error.

### 5. In the 3D view and Setup

- A **Screens** list in Setup: add, rename, duplicate, delete (warn if layers use the screen), pick a
  shape.
- **Lining up on the real house (owner decided):** screen placement follows the existing **Live**
  switch. With Live on, the porch updates as a screen is dragged, so a video can be lined up on the
  real house; with it off, only the 3D view changes until Save. Today layout edits reach the porch only
  on Save, so this needs a live layout-preview path (like `/api/stage/preview` for scenes). It must not
  restart videos (see Timing), so it should update screen placement without rebuilding the whole engine.
- The selected screen shows in the 3D view as a see-through shape with the video playing on it, plus
  handles to move, rotate and scale it (three.js `TransformControls`). Exact numbers can be typed, as
  path points are today. Other screens show faintly.
- **Fit to lights:** select lights, then "Fit screen to selection". This finds the best cylinder, tube,
  rounded box or flat frame through them.
- **Fit to a model part:** snap to a named part of the house model (e.g. `tree_trunk`).
- The screen's covered lights are highlighted. Added lights get one marker and removed lights another.
- It must work on a tablet as well as a desktop, as the rest of the app does.

### 6. Build order

Each step is deployed and usable on the house before the next:

1. Videos (upload with status, frame packs, list) + flat screens + the Video effect + screen lights.
2. Cylinder and tube along a path (tree trunk, mailbox post, handrail).
3. Rounded box (bushes, mailbox).
4. Fit to lights and fit to a model part.

## Constraints

- About 1,500 lights now, more when the second controller is added. The live render at 40 fps must
  not slow down; screen mapping is worked out once per layout or screen change, not per frame.
- The home server runs the app in Docker (`node:22-alpine`); keep the image lean (no ffmpeg needed).
- The owner uses Safari on a Mac and tablets. Conversion must work in current Safari, Chrome and Firefox.
- License EUPL-1.2. Any new library must be compatible.

## Calls made in this document (not asked of the owner)

- Frame rate capped at 30 fps, a 10-minute cap per video, uploads split into pieces when over
  about 90 MB.
- Video files are kept out of the daily backups. Their list and all screen and layer settings are in them.
- The "covered" distance defaults to 15 cm.
- No separate dome shape: a fully rounded box covers it.
- Flat screens default to projector mode, set from the current camera view.

## Left to the builder

- The frame pack's format and compression, and how frames are cached in memory.
- How the browser decodes video (WebCodecs with a demuxer, or a `<video>` element stepped frame by
  frame), as long as it works in Safari.
- Data shapes and API routes, following existing patterns.
- The exact maths for the rounded box's outline distance, and the shape fitting.
