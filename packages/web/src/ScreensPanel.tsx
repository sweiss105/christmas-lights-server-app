import { useMemo, useState } from 'react';
import { buildLayout, MAX_SCREEN_SIZE, MIN_SCREEN_SIZE, type LayoutConfig, type ScreenConfig, type Vec3 } from '@xmas/engine';
import { api } from './api';
import type { Ask } from './Dialog';
import type { History } from './editor';
import { UndoIcon } from './EditorPanel';
import { DuplicateIcon, PencilIcon, TrashIcon } from './icons';
import { PanelHead } from './PanelHead';
import type { CameraView } from './Preview';
import { addLights, addScreen, faceViewpoint, removeLights, removeScreen, scenesAfterScreenRemoved, updateScreen } from './screenOps';
import type { Selection } from './selection';
import type { Show } from './useShow';
import type { GizmoMode } from './screenGizmoMath';

/** How lights are picked for a screen: a box or a lasso drawn over the 3D view. */
export type PickTool = 'box' | 'lasso';

interface Props {
  show: Show;
  /** The layout being edited (shared with Strings): Save and Discard work on all of it. */
  draft: History<LayoutConfig>;
  ask: Ask;
  selectedScreen: string | null;
  onSelectScreen: (id: string | null) => void;
  /** The lights picked in the 3D view. */
  selection: Selection;
  picking: boolean;
  onPickLights: (on: boolean) => void;
  pickTool: PickTool;
  onPickTool: (t: PickTool) => void;
  /** The video shown on the screen in the 3D view while placing it (nothing is saved). */
  previewVideo: string | null;
  onPreviewVideo: (id: string | null) => void;
  /** Where the 3D view's camera is now; null before the view is ready. */
  camera: () => CameraView | null;
  /** What the handles on the screen in the 3D view do. */
  gizmoMode: GizmoMode;
  onGizmoMode: (m: GizmoMode) => void;
  onHide?: () => void;
}

const cm = (v: Vec3): Vec3 => v.map((n) => Math.round(n * 100) / 100) as Vec3;
const tenth = (v: Vec3): Vec3 => v.map((n) => Math.round(n * 10) / 10 + 0) as Vec3;
/** A typed number, or the old value while the field is empty or half-typed. */
const num = (v: string, fallback: number) => (v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

/** Setup › Video screens: the screens videos play on, where they sit, and which lights they cover. */
export function ScreensPanel({ show, draft, ask, selectedScreen, onSelectScreen, selection, picking, onPickLights, pickTool, onPickTool, previewVideo, onPreviewVideo, camera, gizmoMode, onGizmoMode, onHide }: Props) {
  const l = draft.value;
  const built = useMemo(() => {
    try { return { layout: buildLayout(l), error: null }; } catch (e) { return { layout: null, error: (e as Error).message }; }
  }, [l]);
  const dirty = JSON.stringify(l) !== JSON.stringify(show.layout);
  const [busy, setBusy] = useState(false);
  const screens = Object.entries(l.screens ?? {});
  const screen = selectedScreen ? l.screens?.[selectedScreen] ?? null : null;
  const lightCount = (id: string) => built.layout?.groups.get(`screen:${id}`)?.reduce((a, b) => a + b, 0);

  const save = async () => {
    setBusy(true);
    try { await api.saveLayout(l); await show.refresh(); } catch (e) { show.reportError(e); }
    setBusy(false);
  };

  const add = () => {
    const names = new Set(screens.map(([, s]) => s.name));
    let n = screens.length + 1;
    while (names.has(`Screen ${n}`)) n++;
    // In the middle of the view, facing the camera.
    const cam = camera();
    const at = cam ? { position: cm(cam.target), viewpoint: cm(cam.position) } : { position: [0, 1.5, 0] as Vec3, viewpoint: [0, 1.5, 10] as Vec3 };
    const { layout, id } = addScreen(l, `Screen ${n}`, at);
    draft.edit(layout);
    onSelectScreen(id);
  };

  const rename = async (id: string, s: ScreenConfig) => {
    const a = await ask({
      title: 'Rename screen', input: { label: 'Name', value: s.name, check: (v) => (v.trim() ? null : 'Give it a name') },
      buttons: [{ id: 'ok', label: 'Rename', kind: 'primary' }, { id: 'cancel', label: 'Cancel', kind: 'ghost' }], cancel: 'cancel',
    });
    if (a.choice === 'ok' && a.value.trim() && a.value.trim() !== s.name) draft.edit(updateScreen(draft.value, id, { name: a.value.trim() }));
  };

  const duplicate = (id: string, s: ScreenConfig) => {
    const name = `${s.name} copy`;
    const { layout, id: copy } = addScreen(draft.value, name, { position: s.position, viewpoint: s.viewpoint ?? s.position });
    draft.edit({ ...layout, screens: { ...layout.screens, [copy]: { ...structuredClone(s), name } } });
    onSelectScreen(copy);
  };

  /**
   * Delete a screen. A saved one is deleted from the saved layout at once, after the scenes using it
   * are saved without it (their layers switch to all lights), so no scene breaks.
   */
  const remove = async (id: string, s: ScreenConfig) => {
    const savedLayout = show.layout;
    const saved = !!savedLayout?.screens?.[id];
    const scenes = show.scenes;
    const after = saved ? scenesAfterScreenRemoved(scenes, id) : scenes;
    const used = scenes.filter((sc, i) => after[i] !== sc).map((sc) => sc.name);
    const a = await ask({
      title: `Delete “${s.name}”?`,
      message: used.length ? `Used in: ${used.join(', ')}. Those layers switch to all lights.` : saved ? 'The screen is taken out of the saved layout.' : undefined,
      buttons: [{ id: 'delete', label: 'Delete', kind: 'danger' }, { id: 'cancel', label: 'Keep it', kind: 'ghost' }], cancel: 'cancel',
    });
    if (a.choice !== 'delete') return;
    if (selectedScreen === id) { onSelectScreen(null); onPickLights(false); }
    if (!saved || !savedLayout) { draft.edit(removeScreen(draft.value, id)); return; }
    setBusy(true);
    try {
      for (let i = 0; i < scenes.length; i++) if (after[i] !== scenes[i]) await api.saveScene(after[i]!, false);
      await api.saveLayout(removeScreen(savedLayout, id));
      draft.edit(removeScreen(draft.value, id));
      await show.refresh();
    } catch (e) { show.reportError(e); }
    setBusy(false);
  };

  return (
    <aside className="editor glass layout-panel" aria-label="Video screens">
      <PanelHead eyebrow="Setup" title="Video screens" onHide={onHide} actions={
        <div className="history">
          <button className="icon-btn" onClick={() => draft.undo()} disabled={!draft.canUndo} aria-label="Undo" title="Undo (⌘Z)"><UndoIcon /></button>
          <button className="icon-btn" onClick={() => draft.redo()} disabled={!draft.canRedo} aria-label="Redo" title="Redo (⇧⌘Z)"><UndoIcon flip /></button>
        </div>
      }>
        <div className="mode-row">
          {built.error ? <p className="layout-error" role="alert">{built.error}</p>
            : <p className="mode-hint">{dirty ? 'Unsaved changes. In Live the porch already shows them; Save keeps them.' : 'Saved. A screen plays a video on the lights it covers.'}</p>}
          <div className="row">
            <button className="btn small primary" disabled={!dirty || !!built.error || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save layout'}</button>
            <button className="btn small ghost" disabled={!dirty || busy} onClick={() => { if (show.layout) draft.reset(show.layout); }}>Discard</button>
          </div>
        </div>
      </PanelHead>

      <div className="section-head"><h3>Screens</h3></div>
      <ul className="part-list" aria-label="Screens">
        {screens.map(([id, s]) => (
          <li key={id} className="part-item">
            <button className={`part-row ${id === selectedScreen ? 'selected' : ''}`} aria-pressed={id === selectedScreen} onClick={() => onSelectScreen(id === selectedScreen ? null : id)}>
              <span className="part-name">{s.name}</span>
              <span className="muted">{lightCount(id) ?? '–'} lights</span>
            </button>
            <button className="icon-btn small" aria-label={`Rename ${s.name}`} title="Rename" onClick={() => void rename(id, s)}><PencilIcon /></button>
            <button className="icon-btn small" aria-label={`Duplicate ${s.name}`} title="Duplicate" onClick={() => duplicate(id, s)}><DuplicateIcon /></button>
            <button className="icon-btn small" aria-label={`Delete ${s.name}`} title="Delete" disabled={busy} onClick={() => void remove(id, s)}><TrashIcon /></button>
          </li>
        ))}
        {screens.length === 0 && <li className="empty">No screens yet. Turn the view to face the part of the house to play a video on, then add a screen.</li>}
      </ul>
      <div className="layer-actions">
        <button className="btn small" onClick={add} title="A new screen in the middle of the view, facing you">+ Add screen</button>
      </div>

      {screen && selectedScreen && (
        <ScreenSettings key={selectedScreen} show={show} draft={draft} id={selectedScreen} screen={screen} lights={lightCount(selectedScreen)}
          selection={selection} picking={picking} onPickLights={onPickLights} pickTool={pickTool} onPickTool={onPickTool}
          previewVideo={previewVideo} onPreviewVideo={onPreviewVideo} camera={camera} gizmoMode={gizmoMode} onGizmoMode={onGizmoMode} />
      )}
    </aside>
  );
}

function ScreenSettings({ show, draft, id, screen: s, lights, selection, picking, onPickLights, pickTool, onPickTool, previewVideo, onPreviewVideo, camera, gizmoMode, onGizmoMode }: {
  show: Show; draft: History<LayoutConfig>; id: string; screen: ScreenConfig; lights: number | undefined;
  selection: Selection; picking: boolean; onPickLights: (on: boolean) => void; pickTool: PickTool; onPickTool: (t: PickTool) => void;
  previewVideo: string | null; onPreviewVideo: (id: string | null) => void; camera: () => CameraView | null; gizmoMode: GizmoMode; onGizmoMode: (m: GizmoMode) => void;
}) {
  const edit = (patch: Partial<ScreenConfig>, merge?: string) => draft.edit(updateScreen(draft.value, id, patch), merge ? { merge: `${id}.${merge}` } : {});
  const end = () => draft.endGesture();
  /** Line the screen up with the 3D view: projected from where the camera stands, and facing it. */
  const takeCameraView = () => {
    const cam = camera();
    if (!cam) return;
    const viewpoint = cm(cam.position);
    edit({ viewpoint, rotation: tenth(faceViewpoint(s.position, viewpoint)) });
  };
  const setProjection = (projection: ScreenConfig['projection']) => {
    if (projection === s.projection) return;
    const cam = camera();
    // A projector needs somewhere to project from: the camera, unless the screen already has one.
    const viewpoint = s.viewpoint ?? (cam ? cm(cam.position) : cm([s.position[0], s.position[1], s.position[2] + 10]));
    edit(projection === 'projector' ? { projection, viewpoint } : { projection });
  };
  const added = s.lights.add?.length ?? 0;
  const removed = s.lights.remove?.length ?? 0;
  const feather = s.feather ?? 0;
  const xyz = (label: string, value: Vec3, axes: string[], step: number, key: 'position' | 'rotation') => (
    <div className="point-row screen-xyz">
      <span className="point-idx">{label}</span>
      {[0, 1, 2].map((a) => (
        <input key={a} className="num" type="number" step={step} value={value[a]} aria-label={`${label} ${axes[a]}`} title={axes[a]}
          onChange={(e) => { const v = [...value] as Vec3; v[a] = num(e.target.value, value[a]!); edit(key === 'position' ? { position: v } : { rotation: v }, `${key}${a}`); }} onBlur={end} />
      ))}
    </div>
  );

  return (
    <div className="inspector">
      <div className="section-head"><h3>{s.name}</h3><span className="hint-inline">{lights ?? '–'} lights</span></div>

      <div className="field">
        <span className="field-label">Picture</span>
        <div className="segmented" role="radiogroup" aria-label="How the picture lands on the lights">
          <button role="radio" aria-checked={s.projection === 'projector'} className={s.projection === 'projector' ? 'active' : ''} onClick={() => setProjection('projector')}
            title="Each light shows what a projector at the viewpoint would put on it: the picture looks right from there">Projector</button>
          <button role="radio" aria-checked={s.projection === 'straight'} className={s.projection === 'straight' ? 'active' : ''} onClick={() => setProjection('straight')}
            title="Each light shows the spot straight in front of it on the screen">Straight through</button>
        </div>
      </div>
      <p className="hint panel-pad">{s.projection === 'projector'
        ? 'The picture looks right from the viewpoint. Turn the view to where you watch from, then use this camera view.'
        : 'Each light takes the spot of the picture straight in front of it.'}</p>
      <div className="layer-actions">
        <button className="btn small ghost" onClick={takeCameraView} title="Watch from where the 3D view's camera stands, and turn the screen to face it">Use this camera view</button>
      </div>

      <div className="field">
        <span className="field-label">Handles in the 3D view</span>
        <div className="segmented" role="radiogroup" aria-label="What the handles do">
          {([['move', 'Move'], ['rotate', 'Rotate'], ['resize', 'Resize']] as const).map(([m, label]) => (
            <button key={m} role="radio" aria-checked={gizmoMode === m} className={gizmoMode === m ? 'active' : ''} onClick={() => onGizmoMode(m)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="section-head"><h3>Place</h3><span className="hint-inline">metres and degrees</span></div>
      <div className="points">
        {xyz('Centre', s.position, ['across', 'up', 'towards street'], 0.05, 'position')}
        {xyz('Turn', s.rotation, ['tilt', 'turn', 'spin'], 1, 'rotation')}
        <div className="point-row screen-xyz">
          <span className="point-idx">Size</span>
          {[0, 1].map((a) => (
            <input key={a} className="num" type="number" min={MIN_SCREEN_SIZE} max={MAX_SCREEN_SIZE} step={0.1} value={s.size[a]} aria-label={`Size ${a ? 'height' : 'width'}`} title={a ? 'height' : 'width'}
              onChange={(e) => { const v = [...s.size] as [number, number]; v[a] = num(e.target.value, s.size[a]!); edit({ size: v }, `size${a}`); }} onBlur={end} />
          ))}
        </div>
      </div>

      <div className="section-head"><h3>Lights</h3></div>
      <div className="field">
        <div className="segmented" role="radiogroup" aria-label="Which lights the screen plays on">
          <button role="radio" aria-checked={s.lights.mode === 'covered'} className={s.lights.mode === 'covered' ? 'active' : ''}
            onClick={() => edit({ lights: { ...s.lights, mode: 'covered' } })} title="The lights inside the screen, plus or minus the ones you pick">Lights it covers</button>
          <button role="radio" aria-checked={s.lights.mode === 'manual'} className={s.lights.mode === 'manual' ? 'active' : ''}
            onClick={() => edit({ lights: { ...s.lights, mode: 'manual' } })} title="Only the lights you add">Only lights I pick</button>
        </div>
      </div>
      <p className="hint panel-pad">Dim white lights are on the screen; green ones you added, red ones you took off.</p>
      <div className="layer-actions">
        <button className={`btn small ${picking ? 'drawing' : ''}`} aria-pressed={picking} onClick={() => onPickLights(!picking)}>{picking ? 'Picking: drag over the lights…' : 'Pick lights'}</button>
        {picking && (
          <div className="segmented" role="radiogroup" aria-label="Pick with">
            {(['box', 'lasso'] as const).map((t) => (
              <button key={t} role="radio" aria-checked={pickTool === t} className={pickTool === t ? 'active' : ''} onClick={() => onPickTool(t)}>{t === 'box' ? 'Box' : 'Lasso'}</button>
            ))}
          </div>
        )}
      </div>
      <div className="layer-actions">
        <button className="btn small ghost" disabled={!selection.size} onClick={() => draft.edit(addLights(draft.value, id, selection))}>Add {selection.size} selected</button>
        <button className="btn small ghost" disabled={!selection.size} onClick={() => draft.edit(removeLights(draft.value, id, selection))}>Remove {selection.size} selected</button>
      </div>
      <div className="rule-row">
        <span>{added} added · {removed} taken off by hand</span>
        <button className="btn small ghost" disabled={!added && !removed} title="Forget the lights added and taken off by hand"
          onClick={() => edit({ lights: { mode: s.lights.mode } })}>Clear</button>
      </div>

      <label className="field slider">
        <span className="field-label" aria-hidden>Soft edge<span className="field-value">{feather.toFixed(2)} m</span></span>
        <input type="range" min={0} max={3} step={0.05} value={feather} aria-label="Soft edge in metres" style={{ ['--fill' as string]: `${(feather / 3) * 100}%` }}
          onChange={(e) => edit({ feather: Number(e.target.value) || undefined }, 'feather')} onPointerUp={end} onKeyUp={end} />
      </label>

      <label className="field">
        <span className="field-label">Preview with</span>
        <select value={previewVideo && show.videos.some((v) => v.id === previewVideo) ? previewVideo : ''} onChange={(e) => onPreviewVideo(e.target.value || null)}>
          <option value="">No video</option>
          {show.videos.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </label>
    </div>
  );
}
