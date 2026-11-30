import { useRef, useState } from 'react';
import { api, VideoInUseError, type VideoInfo } from './api';
import type { Ask } from './Dialog';
import { PanelHead } from './PanelHead';
import { uploads } from './video/uploads';
import type { Show } from './useShow';

type Quality = 'standard' | 'high';

const mmss = (frames: number, fps: number) => {
  const s = Math.round(frames / Math.max(1, fps));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

/** Upload videos (converted in this browser) and keep the list: rename, delete. */
export function VideosPanel({ show, ask, onHide }: { show: Show; ask: Ask; onHide?: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [quality, setQuality] = useState<Quality>('standard');
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try { await fn(); await show.refreshVideos(); } catch (e) { show.reportError(e); }
    setBusyId(null);
  };

  const rename = async (v: VideoInfo) => {
    const a = await ask({
      title: 'Rename video', input: { label: 'Name', value: v.name, check: (n) => (n.trim() ? null : 'Give it a name') },
      buttons: [{ id: 'ok', label: 'Rename', kind: 'primary' }, { id: 'cancel', label: 'Cancel', kind: 'ghost' }], cancel: 'cancel',
    });
    if (a.choice !== 'ok' || !a.value || a.value === v.name) return;
    await run(v.id, async () => { await api.renameVideo(v.id, a.value); });
  };

  const remove = async (v: VideoInfo) => {
    const first = await ask({
      title: `Delete “${v.name}”?`, message: 'The video is removed from the server.',
      buttons: [{ id: 'delete', label: 'Delete', kind: 'danger' }, { id: 'cancel', label: 'Keep it', kind: 'ghost' }], cancel: 'cancel',
    });
    if (first.choice !== 'delete') return;
    await run(v.id, async () => {
      try { await api.deleteVideo(v.id); } catch (e) {
        if (!(e instanceof VideoInUseError)) throw e;
        const again = await ask({
          title: `“${v.name}” is in use`, message: `Used in: ${e.scenes.join(', ')}`,
          buttons: [{ id: 'delete', label: 'Delete anyway (those layers go dark)', kind: 'danger' }, { id: 'cancel', label: 'Keep it', kind: 'ghost' }], cancel: 'cancel',
        });
        if (again.choice === 'delete') await api.deleteVideo(v.id, true);
      }
    });
  };

  return (
    <aside className="editor glass house-panel" aria-label="Videos">
      <PanelHead eyebrow="Setup" title="Videos" onHide={onHide} />
      <div className="house-body">
        <p className="hint">{show.videos.length ? 'Videos to play on screens in your scenes.' : 'Upload a video to play it on a screen. It is converted here in your browser first.'}</p>
        <input ref={file} type="file" accept="video/*" multiple hidden
          onChange={(e) => { for (const f of Array.from(e.target.files ?? [])) uploads.add(f, quality); e.target.value = ''; }} />
        <fieldset className="field" style={{ border: 0, margin: 0, padding: '0 16px 8px' }}>
          <legend className="field-label">Quality</legend>
          <label style={{ display: 'block' }}><input type="radio" name="video-quality" checked={quality === 'standard'} onChange={() => setQuality('standard')} /> Standard — smaller file, plenty for the lights</label>
          <label style={{ display: 'block' }}><input type="radio" name="video-quality" checked={quality === 'high'} onChange={() => setQuality('high')} /> High — more detail when you zoom in</label>
        </fieldset>
        <div className="row wrap">
          <button className="btn small" onClick={() => file.current?.click()}>Upload video…</button>
          <span className="muted" style={{ alignSelf: 'center' }}>Videos can be up to 10 minutes long.</span>
        </div>
        {show.videos.length > 0 && (
          <ul className="part-list" aria-label="Videos">
            {show.videos.map((v) => (
              <li key={v.id} className="part-item">
                <button className="part-row" title="Rename" aria-label={`Rename ${v.name}`} disabled={busyId === v.id} onClick={() => void rename(v)}>
                  <span className="part-name">{v.name}</span>
                  {v.missing
                    ? <span className="muted missing-file">File missing — upload it again</span>
                    : <span className="muted">{mmss(v.frames, v.fps)} · {mb(v.bytes)} · {v.quality === 'high' ? 'High' : 'Standard'}</span>}
                </button>
                <button className="btn small ghost danger-quiet" aria-label={`Delete ${v.name}`} disabled={busyId === v.id} onClick={() => void remove(v)}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
