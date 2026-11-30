import { useEffect, useSyncExternalStore } from 'react';
import { uploads, type UploadItem } from './video/uploads';

const stageText = (i: UploadItem) => {
  const pct = `${Math.round(i.progress * 100)}%`;
  switch (i.stage) {
    case 'reading': return 'Reading video';
    case 'converting': return `Converting ${pct}`;
    case 'uploading': return `Uploading ${pct}`;
    case 'done': return 'Done';
    case 'cancelled': return 'Cancelled';
    case 'failed': return i.error ?? 'Something went wrong';
  }
};

/** Videos being converted and sent to the server, on every page until dismissed. */
export function UploadTray() {
  const items = useSyncExternalStore((fn) => uploads.subscribe(fn), () => uploads.items);
  const busy = items.some((i) => i.stage === 'reading' || i.stage === 'converting' || i.stage === 'uploading');
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  if (!items.length) return null;
  return (
    <div className="upload-tray glass" role="status" aria-label="Video uploads">
      {items.map((i) => {
        const running = i.stage === 'reading' || i.stage === 'converting' || i.stage === 'uploading';
        return (
          <div key={i.key} className={`upload-row ${i.stage}`}>
            <div className="upload-head">
              <span className="upload-name">{i.name}</span>
              {running
                ? <button className="btn ghost small" onClick={() => uploads.cancel(i.key)}>Cancel</button>
                : <button className="btn ghost small" aria-label={`Close ${i.name}`} onClick={() => uploads.dismiss(i.key)}>×</button>}
            </div>
            <div className="upload-text">{stageText(i)}</div>
            {(i.stage === 'reading' || i.stage === 'converting') && <div className="upload-text muted">Keep this tab open until it's done.</div>}
            <div className="upload-bar"><div style={{ width: `${(i.stage === 'done' ? 1 : i.progress) * 100}%` }} /></div>
          </div>
        );
      })}
    </div>
  );
}
